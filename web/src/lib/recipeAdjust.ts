import { getSql } from '@/lib/db';
import { shortTitle } from '@/lib/format';
import {
  FAST_FALLBACK_MODEL,
  extractJsonObject,
  getChatModel,
  getFastModel,
  openRouterComplete,
} from '@/lib/openrouter';
import type {
  AdjustedIngredient,
  InstructionSection,
  ProjectRecipeAdjustment,
  RecipeDetail,
  StepTimerAnnotation,
} from '@/lib/types';

const VALID_AISLES = new Set([
  'Produce',
  'Meat & Seafood',
  'Dairy & Eggs',
  'Bakery',
  'Pantry',
  'Spices',
  'Frozen',
  'Other',
]);

interface RawLLMIngredient {
  rawText?: unknown;
  quantity?: unknown;
  unit?: unknown;
  prep?: unknown;
  optional?: unknown;
  canonicalName?: unknown;
  aisle?: unknown;
  sourcePosition?: unknown;
}

interface RawLLMAdjustment {
  summary?: unknown;
  changeNote?: unknown;
  yieldText?: unknown;
  totalMinutes?: unknown;
  ingredients?: unknown;
  instructions?: unknown;
  stepTimers?: unknown;
}

async function lookupCanonicalIngredients(
  names: string[],
): Promise<
  Map<
    string,
    { id: number; name: string; aisle: string | null; isStaple: boolean; preferredBrand: string | null }
  >
> {
  const clean = Array.from(
    new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean)),
  );
  const map = new Map<
    string,
    { id: number; name: string; aisle: string | null; isStaple: boolean; preferredBrand: string | null }
  >();
  if (clean.length === 0) return map;

  try {
    const sql = getSql();
    const rows = (await sql`
      SELECT id, name, aisle, COALESCE(is_staple, FALSE) AS is_staple, preferred_brand
      FROM ingredients
      WHERE LOWER(name) = ANY(${clean}::text[])
    `) as Record<string, unknown>[];

    for (const r of rows) {
      const name = String(r.name || '').trim();
      if (!name) continue;
      map.set(name.toLowerCase(), {
        id: Number(r.id),
        name,
        aisle: r.aisle ? String(r.aisle) : null,
        isStaple: Boolean(r.is_staple),
        preferredBrand: r.preferred_brand ? String(r.preferred_brand) : null,
      });
    }
  } catch (err) {
    console.warn('lookupCanonicalIngredients failed:', err);
  }
  return map;
}

export async function generateRecipeAdjustment(params: {
  baseRecipe: RecipeDetail;
  currentAdjustment: ProjectRecipeAdjustment | null;
  prompt: string;
}): Promise<ProjectRecipeAdjustment> {
  const { baseRecipe, currentAdjustment } = params;
  const userPrompt = params.prompt.trim().slice(0, 600);
  if (!userPrompt) {
    throw new Error('Adjustment request cannot be empty');
  }

  const rShort = shortTitle(baseRecipe.title);

  const originalPayload = {
    title: baseRecipe.title,
    yieldText: baseRecipe.yieldText,
    totalMinutes: baseRecipe.totalMinutes,
    ingredients: baseRecipe.ingredients.map((ing, idx) => ({
      position: idx,
      rawText: ing.rawText,
      quantity: ing.quantity,
      unit: ing.unit,
      canonicalName: ing.canonicalName,
      aisle: ing.aisle,
      optional: ing.optional,
    })),
    instructions: baseRecipe.instructions,
    sourceNotes: baseRecipe.sourceNotes.slice(0, 6),
  };

  const currentPayload = currentAdjustment
    ? {
        summary: currentAdjustment.summary,
        yieldText: currentAdjustment.yieldText,
        totalMinutes: currentAdjustment.totalMinutes,
        ingredients: currentAdjustment.ingredients.map((ing) => ({
          rawText: ing.rawText,
          quantity: ing.quantity,
          unit: ing.unit,
          canonicalName: ing.canonicalName,
          aisle: ing.aisle,
          optional: ing.optional,
        })),
        instructions: currentAdjustment.instructions,
        previousRequests: currentAdjustment.history.map((h) => h.prompt),
      }
    : null;

  const systemPrompt = `You are a skilled recipe editor and chef adapting a single project instance of a recipe according to the cook's request.
The cook may ask to scale ratios to match an ingredient amount they have (e.g. "adapt this for 3 lb of chicken"), scale servings, swap/remove/add ingredients, adapt for dietary needs, change equipment/method, convert units, or tweak seasoning/spice.

Return ONLY valid JSON with this exact shape:
{
  "summary": "Short label of ALL active adaptations (max 85 chars), e.g. 'Scaled to 3 lb chicken (1.5×)' or 'Scaled to 3 lb chicken · dairy-free'",
  "changeNote": "Brief 1-sentence note of what changed in this adjustment",
  "yieldText": "Updated yield string, e.g. 'Serves 6' (or null if unknown)",
  "totalMinutes": 55,
  "ingredients": [
    {
      "rawText": "3 lb bone-in, skin-on chicken thighs, patted dry",
      "quantity": 3,
      "unit": "lb",
      "prep": "patted dry",
      "optional": false,
      "canonicalName": "chicken thigh",
      "aisle": "Meat & Seafood",
      "sourcePosition": 0
    }
  ],
  "instructions": [
    {
      "heading": null,
      "steps": [
        "Full updated step text..."
      ]
    }
  ],
  "stepTimers": [
    {
      "stepIdx": 0,
      "match": "45 to 50 minutes",
      "sec": 2700,
      "label": "${rShort} · Roast"
    }
  ]
}

Rules:
1. Scaling math: When scaling to a target ingredient amount (e.g. "3 lb chicken"), calculate the exact ratio from the ORIGINAL recipe and scale all other ingredients proportionally, rounding to clean, practical kitchen amounts (e.g. 1/4, 1/3, 1/2, 2/3, 3/4, whole numbers; round eggs sensibly; keep searing oil, pan sizes, spices/salt/leaveners culinarily sensible rather than mechanically absurd).
2. Consistency between ingredients and method: Update EVERY mention of quantities, pan sizes, batching, cooking/roasting/simmering times, and substituted/removed ingredients inside "instructions" so the method matches the adjusted ingredient list cleanly.
3. Preserve headings, technique, and voice of the original recipe — only change what is needed for the cook's request.
4. Iterative edits: If "currentAdjusted" is provided, keep its prior adaptations UNLESS the new request revises or replaces one of them (e.g. if changing a previous scale factor, compute cleanly from "original" to avoid rounding drift).
5. Ingredient fields:
   - "rawText": Complete readable ingredient line as shown while cooking.
   - "quantity": Numeric decimal (e.g. 1.5, 0.25, 3) or null if unquantified ("to taste").
   - "unit": Standard short unit ("lb", "oz", "g", "kg", "cup", "tbsp", "tsp", "clove", "can", "sprig", "bunch", "stalk", "head", "slice", "pinch") or null for countable items like eggs/onions.
   - "canonicalName": Simple lowercase singular grocery name (e.g. "chicken thigh", "olive oil", "yellow onion").
   - "aisle": One of "Produce", "Meat & Seafood", "Dairy & Eggs", "Bakery", "Pantry", "Spices", "Frozen", "Other".
   - "sourcePosition": Integer index into original.ingredients ONLY when this line is the same underlying ingredient (even if scaled/prepped differently). Set null for newly substituted or newly added ingredients.
6. "stepTimers": Extract actionable cooking/baking/simmering/roasting/resting/chilling timer durations from the NEW adjusted instructions. "stepIdx" is the 0-based flattened index across all instruction sections. "match" MUST be an exact, verbatim, case-sensitive substring of that step's text. For ranges like "45 to 50 minutes", set "sec" to the lower bound (2700). "label" is 2–4 words like "${rShort} · Roast".
7. "totalMinutes": Updated integer total minutes (or original totalMinutes if unchanged).`;

  const userContent = JSON.stringify({
    request: userPrompt,
    original: originalPayload,
    ...(currentPayload ? { currentAdjusted: currentPayload } : {}),
  });

  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'user' as const, content: userContent },
  ];

  const primaryModel = getChatModel();
  const fallbackModel = getFastModel() !== primaryModel ? getFastModel() : FAST_FALLBACK_MODEL;

  let res;
  try {
    res = await openRouterComplete({
      model: primaryModel,
      temperature: 0.2,
      responseFormat: { type: 'json_object' },
      reasoning: { effort: 'low' },
      timeoutMs: 42_000,
      messages,
    });
  } catch (err) {
    if (fallbackModel === primaryModel) throw err;
    console.warn(
      `recipeAdjust primary model (${primaryModel}) failed for recipe ${baseRecipe.id}, falling back to ${fallbackModel}:`,
      err instanceof Error ? err.message : err,
    );
    res = await openRouterComplete({
      model: fallbackModel,
      temperature: 0.2,
      responseFormat: { type: 'json_object' },
      reasoning: { effort: 'low' },
      timeoutMs: 32_000,
      messages,
    });
  }

  const rawText = res?.choices?.[0]?.message?.content;
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Model returned an empty adjustment response');
  }

  const parsed = extractJsonObject<RawLLMAdjustment>(rawText);

  // Parse and enrich ingredients
  const rawIngs = Array.isArray(parsed.ingredients)
    ? (parsed.ingredients as RawLLMIngredient[])
    : [];

  // Collect canonical names for new/substituted ingredients to look up pantry metadata
  const lookupNames: string[] = [];
  for (const item of rawIngs) {
    if (!item || typeof item !== 'object') continue;
    const srcPos =
      item.sourcePosition != null && item.sourcePosition !== ''
        ? Number(item.sourcePosition)
        : null;
    const hasValidSrc =
      srcPos != null &&
      Number.isInteger(srcPos) &&
      srcPos >= 0 &&
      srcPos < baseRecipe.ingredients.length;
    if (!hasValidSrc && typeof item.canonicalName === 'string' && item.canonicalName.trim()) {
      lookupNames.push(item.canonicalName.trim());
    }
  }
  const canonicalLookup = await lookupCanonicalIngredients(lookupNames);

  const cleanIngredients: AdjustedIngredient[] = [];
  for (let i = 0; i < rawIngs.length; i++) {
    const item = rawIngs[i];
    if (!item || typeof item !== 'object') continue;
    const lineText = typeof item.rawText === 'string' ? item.rawText.trim() : '';
    if (!lineText) continue;

    const srcPos =
      item.sourcePosition != null && item.sourcePosition !== ''
        ? Number(item.sourcePosition)
        : null;
    const matchedOrig =
      srcPos != null &&
      Number.isInteger(srcPos) &&
      srcPos >= 0 &&
      srcPos < baseRecipe.ingredients.length
        ? baseRecipe.ingredients[srcPos]
        : null;

    const rawCanonical =
      typeof item.canonicalName === 'string' && item.canonicalName.trim()
        ? item.canonicalName.trim().toLowerCase()
        : null;
    const dbMatch = !matchedOrig && rawCanonical ? canonicalLookup.get(rawCanonical) ?? null : null;

    const qtyVal =
      item.quantity != null && item.quantity !== '' ? Number(item.quantity) : null;
    const rawAisle = typeof item.aisle === 'string' ? item.aisle.trim() : '';
    const aisle =
      matchedOrig?.aisle ||
      dbMatch?.aisle ||
      (VALID_AISLES.has(rawAisle) ? rawAisle : 'Pantry');

    cleanIngredients.push({
      position: cleanIngredients.length,
      rawText: lineText,
      quantity: qtyVal != null && Number.isFinite(qtyVal) && qtyVal > 0 ? qtyVal : null,
      unit: typeof item.unit === 'string' && item.unit.trim() ? item.unit.trim() : null,
      prep: typeof item.prep === 'string' && item.prep.trim() ? item.prep.trim() : null,
      optional: Boolean(item.optional),
      ingredientId: matchedOrig?.ingredientId ?? dbMatch?.id ?? null,
      canonicalName: matchedOrig?.canonicalName ?? dbMatch?.name ?? rawCanonical,
      aisle,
      isStaple: matchedOrig?.isStaple ?? dbMatch?.isStaple ?? false,
      preferredBrand: matchedOrig?.preferredBrand ?? dbMatch?.preferredBrand ?? null,
    });
  }

  // Parse instructions
  const rawSecs = Array.isArray(parsed.instructions) ? parsed.instructions : [];
  const cleanInstructions: InstructionSection[] = [];
  for (const s of rawSecs) {
    if (!s || typeof s !== 'object') continue;
    const obj = s as Record<string, unknown>;
    const steps = Array.isArray(obj.steps)
      ? obj.steps.map((st) => String(st || '').trim()).filter(Boolean)
      : [];
    if (steps.length === 0) continue;
    cleanInstructions.push({
      heading:
        typeof obj.heading === 'string' && obj.heading.trim() ? obj.heading.trim() : null,
      steps,
    });
  }

  if (cleanIngredients.length === 0 || cleanInstructions.length === 0) {
    throw new Error('Adjustment output was incomplete — please try rephrasing');
  }

  // Validate inline stepTimers against the adjusted steps
  const flatSteps: string[] = [];
  for (const sec of cleanInstructions) {
    for (const st of sec.steps) flatSteps.push(st);
  }

  const rawTimers = Array.isArray(parsed.stepTimers) ? parsed.stepTimers : [];
  const verifiedTimers: StepTimerAnnotation[] = [];
  for (const t of rawTimers) {
    if (!t || typeof t !== 'object') continue;
    const obj = t as Record<string, unknown>;
    const stepIdx = Number(obj.stepIdx);
    const match = typeof obj.match === 'string' ? obj.match : '';
    const sec = Math.round(Number(obj.sec));
    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 60)
        : `${rShort} · Timer`;

    if (!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= flatSteps.length) continue;
    if (!match || !flatSteps[stepIdx].includes(match)) continue;
    if (!Number.isFinite(sec) || sec < 10 || sec > 86400 * 3) continue;
    if (verifiedTimers.some((v) => v.stepIdx === stepIdx && v.match === match)) continue;
    verifiedTimers.push({ stepIdx, match, sec, label });
  }

  const summary =
    typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim().slice(0, 120)
      : userPrompt.slice(0, 120);
  const changeNote =
    typeof parsed.changeNote === 'string' && parsed.changeNote.trim()
      ? parsed.changeNote.trim().slice(0, 220)
      : summary;

  const totalMin =
    parsed.totalMinutes != null && parsed.totalMinutes !== ''
      ? Math.round(Number(parsed.totalMinutes))
      : baseRecipe.totalMinutes;
  const yieldText =
    typeof parsed.yieldText === 'string' && parsed.yieldText.trim()
      ? parsed.yieldText.trim().slice(0, 80)
      : currentAdjustment?.yieldText ?? baseRecipe.yieldText;

  const nowIso = new Date().toISOString();
  const prevHistory = currentAdjustment?.history || [];
  const nextHistory = [
    ...prevHistory.slice(-9),
    {
      prompt: userPrompt,
      summary: changeNote,
      createdAt: nowIso,
    },
  ];

  return {
    summary,
    yieldText,
    totalMinutes:
      totalMin != null && Number.isFinite(totalMin) && totalMin > 0
        ? totalMin
        : baseRecipe.totalMinutes,
    ingredients: cleanIngredients,
    instructions: cleanInstructions,
    stepTimers: verifiedTimers,
    history: nextHistory,
    updatedAt: nowIso,
  };
}

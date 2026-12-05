import { getSql } from '@/lib/db';
import { shortTitle } from '@/lib/format';
import {
  FAST_FALLBACK_MODEL,
  extractJsonObject,
  getFastModel,
  openRouterComplete,
} from '@/lib/openrouter';
import { getRecipeDetailsByIds } from '@/lib/queries';
import type { RecipeDetail, StepTimerAnnotation } from '@/lib/types';

const inFlightTimerExtractions = new Map<number, Promise<StepTimerAnnotation[]>>();

async function runExtractionAndSave(recipe: RecipeDetail): Promise<StepTimerAnnotation[]> {
  const flatSteps: { stepIdx: number; text: string }[] = [];
  for (const sec of recipe.instructions) {
    for (const st of sec.steps) {
      flatSteps.push({ stepIdx: flatSteps.length, text: st });
    }
  }

  const sql = getSql();
  if (flatSteps.length === 0) {
    await sql`UPDATE recipes SET step_timers = '[]'::jsonb WHERE id = ${recipe.id}`;
    return [];
  }

  const rShort = shortTitle(recipe.title);
  const stepsPayload = flatSteps.map((s) => `[${s.stepIdx}] ${s.text}`).join('\n');

  const messages = [
    {
      role: 'system' as const,
      content: `You extract actionable kitchen timer durations from recipe steps.
Return ONLY JSON: {"timers": [{"stepIdx": number, "match": string, "sec": number, "label": string}]}

Rules:
- Only include active cooking, baking, simmering, roasting, resting, chilling, steeping, marinating, rising, or boiling durations that a cook would actually set a timer for.
- EXCLUDE storage/shelf-life durations ("keeps 3 days in the fridge"), advance-notice references ("at least 2 hours before serving" unless it's an active marinate/chill), or vague non-numeric phrases.
- "match" MUST be an exact, verbatim, case-sensitive substring of that step's text (e.g. "10 to 12 minutes", "1½ hours", "45 minutes").
- For ranges like "10 to 12 minutes", set "sec" to the lower bound (600) so the cook checks early before burning.
- "label" should be concise (2–4 words), e.g. "${rShort} · Simmer", "${rShort} · Bake", "${rShort} · Rest".
- If a step has no actionable timer, omit it. If none exist in the whole recipe, return {"timers": []}.`,
    },
    {
      role: 'user' as const,
      content: `Recipe: ${recipe.title}\n\nSteps:\n${stepsPayload}`,
    },
  ];

  const primaryModel = getFastModel();
  let res;
  try {
    res = await openRouterComplete({
      model: primaryModel,
      temperature: 0,
      responseFormat: { type: 'json_object' },
      reasoning: { effort: 'low' },
      timeoutMs: 20_000,
      messages,
    });
  } catch (err) {
    if (primaryModel === FAST_FALLBACK_MODEL) throw err;
    console.warn(
      `recipeTimers primary model (${primaryModel}) failed for recipe ${recipe.id}, falling back to ${FAST_FALLBACK_MODEL}:`,
      err instanceof Error ? err.message : err,
    );
    res = await openRouterComplete({
      model: FAST_FALLBACK_MODEL,
      temperature: 0,
      responseFormat: { type: 'json_object' },
      reasoning: { effort: 'low' },
      timeoutMs: 20_000,
      messages,
    });
  }

  const content = res?.choices?.[0]?.message?.content || '{"timers":[]}';
  const parsed = extractJsonObject<{ timers?: unknown[] }>(content);
  const rawTimers = Array.isArray(parsed?.timers) ? parsed.timers : [];

  const verified: StepTimerAnnotation[] = [];
  for (const item of rawTimers) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const stepIdx = Number(obj.stepIdx);
    const match = typeof obj.match === 'string' ? obj.match : '';
    const sec = Math.round(Number(obj.sec));
    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 60)
        : `${rShort} · Timer`;

    if (!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= flatSteps.length) continue;
    if (!match || !flatSteps[stepIdx].text.includes(match)) continue;
    if (!Number.isFinite(sec) || sec < 10 || sec > 86400 * 3) continue;

    if (verified.some((v) => v.stepIdx === stepIdx && v.match === match)) continue;
    verified.push({ stepIdx, match, sec, label });
  }

  await sql`
    UPDATE recipes
    SET step_timers = ${JSON.stringify(verified)}::jsonb
    WHERE id = ${recipe.id}
  `;

  return verified;
}

/**
 * Ensures inline step timers are extracted and persisted in Postgres for a recipe.
 * Deduplicates concurrent extractions for the same recipe ID.
 */
export async function ensureRecipeStepTimers(
  recipe: RecipeDetail,
): Promise<{ stepTimers: StepTimerAnnotation[]; cached: boolean }> {
  if (recipe.stepTimers !== null) {
    return { stepTimers: recipe.stepTimers, cached: true };
  }

  const existing = inFlightTimerExtractions.get(recipe.id);
  if (existing) {
    const stepTimers = await existing;
    return { stepTimers, cached: false };
  }

  const promise = runExtractionAndSave(recipe).finally(() => {
    if (inFlightTimerExtractions.get(recipe.id) === promise) {
      inFlightTimerExtractions.delete(recipe.id);
    }
  });
  inFlightTimerExtractions.set(recipe.id, promise);
  const stepTimers = await promise;
  return { stepTimers, cached: false };
}

/**
 * Pre-warms step_timers in Postgres for any recipes in the list that haven't been extracted yet.
 * Safe for background execution (e.g. via Next.js `after()`): logs and swallows errors.
 */
export async function warmRecipeStepTimers(recipeIds: number[]): Promise<void> {
  const uniqueIds = Array.from(
    new Set(recipeIds.filter((n) => Number.isInteger(n) && n > 0)),
  );
  if (uniqueIds.length === 0) return;

  try {
    const details = await getRecipeDetailsByIds(uniqueIds, { stripPrivate: true });
    const pending = details.filter((d) => d.stepTimers === null);
    if (pending.length === 0) return;

    await Promise.allSettled(
      pending.map((rec) =>
        ensureRecipeStepTimers(rec).catch((err) => {
          console.error(`warmRecipeStepTimers failed for recipe ${rec.id}:`, err);
        }),
      ),
    );
  } catch (err) {
    console.error('warmRecipeStepTimers failed:', err);
  }
}

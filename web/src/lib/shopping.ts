import { getSql } from '@/lib/db';
import { fmtQtyNumber, shortTitle } from '@/lib/format';
import { getProjectRecipeAdjustments } from '@/lib/projectAdjustments';
import type { ProjectItem, ShoppingLineItem, ShoppingPayload } from '@/lib/types';

// Unit normalization & compatible conversion to base units
const VOL_TO_TSP: Record<string, number> = {
  tsp: 1,
  teaspoon: 1,
  teaspoons: 1,
  tbsp: 3,
  tablespoon: 3,
  tablespoons: 3,
  cup: 48,
  cups: 48,
  fl_oz: 6,
  'fl oz': 6,
  pint: 96,
  pints: 96,
  quart: 192,
  quarts: 192,
};

const WT_TO_OZ: Record<string, number> = {
  oz: 1,
  ounce: 1,
  ounces: 1,
  lb: 16,
  lbs: 16,
  pound: 16,
  pounds: 16,
  g: 1 / 28.3495,
  gram: 1 / 28.3495,
  grams: 1 / 28.3495,
  kg: 35.274,
};

const GENERIC_CANONICAL_NAMES = new Set([
  'ground meat',
  'meat',
  'fish',
  'smoked fish',
  'white fish',
  'seafood',
  'shellfish',
  'cheese',
  'grated cheese',
  'shredded cheese',
  'soft cheese',
  'hard cheese',
  'pasta',
  'dried pasta',
  'fresh pasta',
  'noodle',
  'noodles',
  'greens',
  'salad greens',
  'leafy greens',
  'mixed greens',
  'herb',
  'herbs',
  'fresh herb',
  'fresh herbs',
  'mixed herbs',
  'sausage',
  'bread',
  'broth',
  'stock',
  'oil',
  'vinegar',
  'wine',
  'sweet wine',
  'chile',
  'chili',
  'chili pepper',
  'chile pepper',
  'beans',
  'bean',
  'dried beans',
  'rice',
  'squash',
  'winter squash',
  'cabbage',
  'mushroom',
  'lettuce',
  'fruit',
  'dried fruit',
  'nut',
  'nuts',
  'spice',
  'spices',
  'hot sauce',
  'olive',
  'pork',
  'beef',
  'lamb',
  'chicken',
  'duck',
  'cooking apple',
]);

const CONTAINER_UNITS = new Set([
  'can',
  'tin',
  'jar',
  'bottle',
  'package',
  'packet',
  'pack',
  'box',
  'bag',
  'carton',
  'tub',
]);

const NOISE_PAREN_RE =
  /^(?:optional|divided|to taste|for serving|for garnish|for dusting|for frying|for greasing|at room temperature|room temperature|plus more|or more|about\s+[\d\s./¼½¾⅓⅔⅛-]+(?:oz|g|gm|grams?|lb|lbs?|kg|ml|l|cups?|tbsp|tsp)|[\d\s./¼½¾⅓⅔⅛–—-]+(?:oz|g|gm|grams?|lb|lbs?|kg|ml|l|fl\s*oz|cups?|tbsp|tsp)\b.*|see\s+(?:note|notes|above|below|step|headnote|page|recipe).*|note\s*\d+.*|\d+\s*p\b.*|fresh\s+or\s+tinned|fresh\s+or\s+frozen)$/i;

const WEIGHT_PAREN_RE =
  /^((?:about\s+)?\d+(?:\s+\d+\/\d+|\.\d+)?(?:\s*(?:to|[-–—])\s*\d+(?:\s+\d+\/\d+|\.\d+)?)?\s*(?:lb|lbs|oz|kg))$/i;

const PKG_SIZE_RE =
  /\b(\d+(?:\.\d+)?(?:\s*-\s*|\s+)(?:oz|ounce|lb|g|ml|fl\s*oz))\s+(?:can|cans|tin|tins|jar|jars|box|boxes|package|packages|pkg|bag|bags|bottle|bottles|carton|cartons|tub|tubs)\b/i;

function cleanSuggestionText(raw: string): string {
  let s = raw.trim().replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '');
  if (!s) return '';
  // If there is a colon explanation like "three or four varieties...: rock cod, halibut, red snapper"
  const colonIdx = s.indexOf(':');
  if (colonIdx > 12 && colonIdx < s.length - 4) {
    s = s.slice(colonIdx + 1).trim();
  }
  s = s
    .replace(
      /^(?:i\s+use(?:d)?|we\s+use(?:d)?|anna\s+uses|e\.g\.?,?|i\.e\.?,?|eg,?|ie,?|for\s+example,?|such\s+as|preferably|like|say)\s+/i,
      '',
    )
    .replace(/^(?:a|an)\s+(?=mix|blend|combination)/i, '')
    .replace(
      /,?\s*(?:etc\.?|say|for\s+example|or\s+a\s+combination|or\s+similar|or\s+the\s+like)\s*$/i,
      '',
    )
    .replace(/\s*\(?\s*note\s*\d+\s*\)?\s*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!s || s.length < 3) return '';
  if (NOISE_PAREN_RE.test(s)) return '';
  if (
    /^(?:see\s+|note\s*\d|for\s+(?:serving|garnish|dusting|frying|oiling|greasing|thinning|brine)|changed\s+from|if\s+using|if\s+available|optional)/i.test(
      s,
    )
  ) {
    return '';
  }
  return s;
}

function extractClarificationsFromRaw(rawText: string, canonicalName: string): string[] {
  const hints: string[] = [];

  // 1. Parenthetical suggestions (e.g. "(I use a mix of beef and pork)", "(bucatini or perciatelli)")
  for (const m of rawText.matchAll(/\(([^()]{3,140})\)/g)) {
    const inner = m[1].trim();
    if (NOISE_PAREN_RE.test(inner)) continue;
    const cleaned = cleanSuggestionText(inner);
    if (cleaned && cleaned.toLowerCase() !== canonicalName.toLowerCase()) {
      hints.push(cleaned);
    }
  }

  // 2. Inline "such as ...", "preferably ...", "e.g. ...", or dash examples outside parens
  const noParen = rawText.replace(/\([^()]*\)/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const inlineMatch = noParen.match(
    /(?:,\s*|\s+)(?:such\s+as|preferably|e\.g\.?,?|eg\b)\s+([^;,.]+(?:,\s*(?:or\s+)?[^;,.]+){0,3})/i,
  );
  if (inlineMatch) {
    const cleaned = cleanSuggestionText(inlineMatch[1]);
    if (cleaned && cleaned.toLowerCase() !== canonicalName.toLowerCase()) {
      hints.push(cleaned);
    }
  } else {
    const dashMatch = noParen.match(/\s+[–—]\s+(?:e\.g\.?\s+|eg\s+)?([^,;()]{3,70})/);
    if (dashMatch) {
      const cleaned = cleanSuggestionText(dashMatch[1]);
      if (cleaned && !/^(?:cut|sliced|chopped|diced|peeled|trimmed|washed)/i.test(cleaned)) {
        hints.push(cleaned);
      }
    }
  }

  return hints;
}

function buildItemDetail(
  canonicalName: string,
  qtys: { qty: number | null; unit: string }[],
  sources: { rawText: string }[],
): { detail?: string; isGeneric: boolean } {
  const lower = canonicalName.toLowerCase().trim();
  const isGeneric = GENERIC_CANONICAL_NAMES.has(lower);
  const parts: string[] = [];
  const seen = new Set<string>();

  const addPart = (val: string) => {
    const clean = val.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(clean);
  };

  // Preserve container size (e.g. "28-oz") when unit is a container like "can"
  const hasContainerUnit = qtys.some((q) => q.unit && CONTAINER_UNITS.has(q.unit));
  if (hasContainerUnit) {
    for (const s of sources) {
      const m = s.rawText.match(PKG_SIZE_RE);
      if (m) {
        addPart(m[1].replace(/\s+/g, '-'));
      }
    }
  }

  // Preserve weight parenthetical for unitless count items like "1 (3 to 3 1/2 lb) beef chuck roast"
  const hasUnitlessCount = qtys.some((q) => q.qty != null && !q.unit);
  if (hasUnitlessCount) {
    for (const s of sources) {
      for (const m of s.rawText.matchAll(/\(([^()]{3,32})\)/g)) {
        const wm = m[1].trim().match(WEIGHT_PAREN_RE);
        if (wm) {
          addPart(wm[1].trim());
        }
      }
    }
  }

  // Extract recipe suggestions for generic/non-descript canonical names
  if (isGeneric) {
    for (const s of sources) {
      for (const hint of extractClarificationsFromRaw(s.rawText, lower)) {
        addPart(hint);
      }
    }
  }

  if (parts.length === 0) {
    return { isGeneric };
  }

  let joined = parts.join('; ');
  if (joined.length > 88) {
    joined = `${joined.slice(0, 85).replace(/[,;\s]+$/, '')}…`;
  }
  return { detail: joined, isGeneric };
}

function normUnit(u: string | null): string {
  if (!u) return '';
  const low = u.trim().toLowerCase().replace(/\.$/, '');
  const map: Record<string, string> = {
    teaspoons: 'tsp',
    teaspoon: 'tsp',
    tablespoons: 'tbsp',
    tablespoon: 'tbsp',
    cups: 'cup',
    ounces: 'oz',
    ounce: 'oz',
    pounds: 'lb',
    pound: 'lb',
    lbs: 'lb',
    grams: 'g',
    gram: 'g',
    cloves: 'clove',
    stalks: 'stalk',
    sprigs: 'sprig',
    bunches: 'bunch',
    cans: 'can',
    heads: 'head',
    slices: 'slice',
    pieces: 'piece',
    pinches: 'pinch',
    leaves: 'leaf',
  };
  return map[low] || low;
}

function formatAggQty(entries: { qty: number | null; unit: string }[]): string {
  const valid = entries.filter((e) => e.qty != null && e.qty > 0);
  if (valid.length === 0) return '';

  // Check if all convertible to volume
  if (valid.every((e) => e.unit && e.unit in VOL_TO_TSP)) {
    const totalTsp = valid.reduce((acc, e) => acc + e.qty! * VOL_TO_TSP[e.unit], 0);
    if (totalTsp >= 48) return `${fmtQtyNumber(totalTsp / 48)} cup${totalTsp > 48 ? 's' : ''}`;
    if (totalTsp >= 3) return `${fmtQtyNumber(totalTsp / 3)} tbsp`;
    return `${fmtQtyNumber(totalTsp)} tsp`;
  }

  // Check if all convertible to weight
  if (valid.every((e) => e.unit && e.unit in WT_TO_OZ)) {
    const totalOz = valid.reduce((acc, e) => acc + e.qty! * WT_TO_OZ[e.unit], 0);
    if (totalOz >= 16) return `${fmtQtyNumber(totalOz / 16)} lb`;
    return `${fmtQtyNumber(totalOz)} oz`;
  }

  // Group by exact unit
  const byUnit = new Map<string, number>();
  for (const e of valid) {
    byUnit.set(e.unit, (byUnit.get(e.unit) || 0) + e.qty!);
  }

  const parts: string[] = [];
  for (const [u, sum] of byUnit.entries()) {
    const n = fmtQtyNumber(sum);
    if (!u) {
      parts.push(n);
    } else {
      const plural = sum > 1 && !['oz', 'lb', 'g', 'kg', 'ml', 'l', 'tsp', 'tbsp'].includes(u);
      const uLabel = plural
        ? u === 'bunch'
          ? 'bunches'
          : u === 'leaf'
          ? 'leaves'
          : u === 'pinch'
          ? 'pinches'
          : `${u}s`
        : u;
      parts.push(`${n} ${uLabel}`);
    }
  }
  return parts.join(' + ');
}

export async function buildShoppingPayload(proj: ProjectItem): Promise<ShoppingPayload> {
  const sql = getSql();
  const [ingRows, checkRows, customRows, adjMap] = await Promise.all([
    proj.recipeIds.length > 0
      ? sql`
          SELECT
            ri.recipe_id, ri.position, ri.raw_text, ri.quantity, ri.unit, ri.prep,
            ri.ingredient_id,
            i.name AS canonical_name,
            COALESCE(i.aisle, 'Pantry') AS aisle,
            COALESCE(i.is_staple, FALSE) AS is_staple,
            i.preferred_brand,
            r.title AS recipe_title
          FROM recipe_ingredients ri
          JOIN recipes r ON r.id = ri.recipe_id
          LEFT JOIN ingredients i ON i.id = ri.ingredient_id
          WHERE ri.recipe_id = ANY(${proj.recipeIds}::bigint[])
          ORDER BY ri.recipe_id, ri.position ASC, ri.id ASC
        `
      : Promise.resolve([]),
    sql`
      SELECT item_key, checked
      FROM shopping_checks
      WHERE project_id = ${proj.id}
    `,
    sql`
      SELECT id, name, aisle, checked
      FROM shopping_custom_items
      WHERE project_id = ${proj.id}
      ORDER BY created_at ASC
    `,
    proj.recipeIds.length > 0
      ? getProjectRecipeAdjustments(proj.id, proj.recipeIds)
      : Promise.resolve(new Map()),
  ]);

  const checkedMap = new Map<string, boolean>();
  for (const r of checkRows as Record<string, unknown>[]) {
    checkedMap.set(String(r.item_key), Boolean(r.checked));
  }

  type Bucket = {
    key: string;
    name: string;
    aisle: string;
    isStaple: boolean;
    preferredBrand: string | null;
    qtys: { qty: number | null; unit: string }[];
    sources: { recipeId: number; recipeTitle?: string; recipeShort: string; rawText: string }[];
  };

  const buckets = new Map<string, Bucket>();
  const addRowToBuckets = (entry: {
    recipeId: number;
    recipeTitle?: string;
    recipeShort: string;
    rawText: string;
    quantity: number | null;
    unit: string | null;
    ingredientId: number | null;
    canonicalName: string | null;
    aisle: string;
    isStaple: boolean;
    preferredBrand: string | null;
  }) => {
    const canonical = entry.canonicalName ? entry.canonicalName.trim() : '';
    const rawText = entry.rawText.trim();
    if (!rawText) return;
    const key = entry.ingredientId
      ? `ing:${entry.ingredientId}`
      : canonical
      ? `name:${canonical.toLowerCase()}`
      : `raw:${rawText.toLowerCase()}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        name: canonical || rawText,
        aisle: entry.aisle || 'Pantry',
        isStaple: entry.isStaple,
        preferredBrand: entry.preferredBrand,
        qtys: [],
        sources: [],
      };
      buckets.set(key, bucket);
    }

    bucket.qtys.push({
      qty: entry.quantity != null ? Number(entry.quantity) : null,
      unit: normUnit(entry.unit),
    });
    bucket.sources.push({
      recipeId: entry.recipeId,
      recipeTitle: entry.recipeTitle,
      recipeShort: entry.recipeShort,
      rawText,
    });
  };

  // Base ingredients for unadjusted recipes
  for (const row of ingRows as Record<string, unknown>[]) {
    const recipeId = Number(row.recipe_id);
    if (adjMap.has(recipeId)) continue;
    const recipeTitle = String(row.recipe_title || '').trim();
    addRowToBuckets({
      recipeId,
      recipeTitle,
      recipeShort: shortTitle(recipeTitle),
      rawText: String(row.raw_text || ''),
      quantity: row.quantity != null ? Number(row.quantity) : null,
      unit: row.unit ? String(row.unit) : null,
      ingredientId: row.ingredient_id != null ? Number(row.ingredient_id) : null,
      canonicalName: row.canonical_name ? String(row.canonical_name) : null,
      aisle: String(row.aisle || 'Pantry'),
      isStaple: Boolean(row.is_staple),
      preferredBrand: row.preferred_brand ? String(row.preferred_brand) : null,
    });
  }

  // Adjusted ingredients for project-adjusted recipes
  const recipeSummaryMap = new Map(proj.recipes.map((r) => [r.id, r]));
  for (const [recipeId, adj] of adjMap.entries()) {
    const summary = recipeSummaryMap.get(recipeId);
    const rTitle = summary?.title || `Recipe ${recipeId}`;
    const rShort = summary?.shortTitle || rTitle;
    for (const ing of adj.ingredients) {
      addRowToBuckets({
        recipeId,
        recipeTitle: rTitle,
        recipeShort: rShort,
        rawText: ing.rawText,
        quantity: ing.quantity,
        unit: ing.unit,
        ingredientId: ing.ingredientId,
        canonicalName: ing.canonicalName,
        aisle: ing.aisle || 'Pantry',
        isStaple: ing.isStaple,
        preferredBrand: ing.preferredBrand,
      });
    }
  }

  const items: ShoppingLineItem[] = Array.from(buckets.values()).map((b) => {
    const aggQty = formatAggQty(b.qtys);
    const isSingleUnparsed = b.sources.length === 1 && !aggQty;
    const { detail, isGeneric } = isSingleUnparsed
      ? { detail: undefined, isGeneric: GENERIC_CANONICAL_NAMES.has(b.name.toLowerCase()) }
      : buildItemDetail(b.name, b.qtys, b.sources);
    return {
      key: b.key,
      displayQty: aggQty,
      name: isSingleUnparsed ? b.sources[0].rawText : b.name,
      ...(detail ? { detail } : {}),
      ...(isGeneric ? { isGeneric: true } : {}),
      aisle: b.aisle,
      isStaple: b.isStaple,
      preferredBrand: b.preferredBrand,
      checked: Boolean(checkedMap.get(b.key)),
      sources: b.sources,
    };
  });

  for (const c of customRows as Record<string, unknown>[]) {
    const cid = String(c.id);
    items.push({
      key: `custom:${cid}`,
      customId: cid,
      displayQty: '',
      name: String(c.name || ''),
      aisle: String(c.aisle || 'Extras'),
      isStaple: false,
      preferredBrand: null,
      checked: Boolean(c.checked),
      sources: [],
    });
  }

  return {
    projectId: proj.id,
    projectTitle: proj.title,
    items,
    recipeOrder: proj.recipes.map((r) => ({
      id: r.id,
      title: r.title,
      shortTitle: r.shortTitle,
    })),
  };
}

export async function applyShoppingAction(
  scopedProjectId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const sql = getSql();
  const action = typeof body.action === 'string' ? body.action : '';

  if (action === 'toggle') {
    const itemKey = typeof body.itemKey === 'string' ? body.itemKey : '';
    if (!scopedProjectId || !itemKey) {
      return { status: 400, json: { error: 'Missing fields' } };
    }
    await sql`
      INSERT INTO shopping_checks (project_id, item_key, checked, updated_at)
      VALUES (${scopedProjectId}, ${itemKey}, ${Boolean(body.checked)}, NOW())
      ON CONFLICT (project_id, item_key)
      DO UPDATE SET checked = EXCLUDED.checked, updated_at = NOW()
    `;
    return { status: 200, json: { ok: true } };
  }

  if (action === 'add_custom') {
    const clean = typeof body.name === 'string' ? body.name.trim().slice(0, 160) : '';
    if (!scopedProjectId || !clean) {
      return { status: 400, json: { error: 'Missing fields' } };
    }
    const id = `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await sql`
      INSERT INTO shopping_custom_items (id, project_id, name, aisle, checked)
      VALUES (${id}, ${scopedProjectId}, ${clean}, 'Extras', FALSE)
    `;
    return { status: 201, json: { ok: true, id } };
  }

  if (action === 'toggle_custom') {
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) return { status: 400, json: { error: 'Missing id' } };
    await sql`
      UPDATE shopping_custom_items
      SET checked = ${Boolean(body.checked)}
      WHERE id = ${id} AND project_id = ${scopedProjectId}
    `;
    return { status: 200, json: { ok: true } };
  }

  if (action === 'delete_custom') {
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) return { status: 400, json: { error: 'Missing id' } };
    await sql`
      DELETE FROM shopping_custom_items
      WHERE id = ${id} AND project_id = ${scopedProjectId}
    `;
    return { status: 200, json: { ok: true } };
  }

  return { status: 400, json: { error: 'Unknown action' } };
}

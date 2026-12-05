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
    sources: { recipeId: number; recipeShort: string; rawText: string }[];
  };

  const buckets = new Map<string, Bucket>();
  const addRowToBuckets = (entry: {
    recipeId: number;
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
      recipeShort: entry.recipeShort,
      rawText,
    });
  };

  // Base ingredients for unadjusted recipes
  for (const row of ingRows as Record<string, unknown>[]) {
    const recipeId = Number(row.recipe_id);
    if (adjMap.has(recipeId)) continue;
    addRowToBuckets({
      recipeId,
      recipeShort: shortTitle(String(row.recipe_title || '')),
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
    const rShort = summary?.shortTitle || `Recipe ${recipeId}`;
    for (const ing of adj.ingredients) {
      addRowToBuckets({
        recipeId,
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
    return {
      key: b.key,
      displayQty: aggQty,
      name: isSingleUnparsed ? b.sources[0].rawText : b.name,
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

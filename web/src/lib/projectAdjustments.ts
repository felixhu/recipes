import { getSql } from '@/lib/db';
import type {
  AdjustedIngredient,
  InstructionSection,
  ProjectRecipeAdjustment,
  ProjectRecipeAdjustmentHistoryItem,
  RecipeDetail,
  RecipeIngredientRow,
  StepTimerAnnotation,
} from '@/lib/types';

let _adjustmentColumnsPromise: Promise<void> | null = null;

/**
 * Ensures `project_recipes.adjustment` and `adjusted_at` columns exist.
 * Memoized per process so it runs at most once per cold start.
 */
export function ensureProjectRecipeAdjustmentColumns(): Promise<void> {
  if (!_adjustmentColumnsPromise) {
    _adjustmentColumnsPromise = (async () => {
      const sql = getSql();
      await sql`ALTER TABLE project_recipes ADD COLUMN IF NOT EXISTS adjustment JSONB`;
      await sql`ALTER TABLE project_recipes ADD COLUMN IF NOT EXISTS adjusted_at TIMESTAMPTZ`;
    })().catch((err) => {
      _adjustmentColumnsPromise = null;
      throw err;
    });
  }
  return _adjustmentColumnsPromise;
}

export function parseProjectRecipeAdjustment(raw: unknown): ProjectRecipeAdjustment | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summary) return null;

  const rawIngs = Array.isArray(obj.ingredients) ? obj.ingredients : [];
  const ingredients: AdjustedIngredient[] = [];
  for (let i = 0; i < rawIngs.length; i++) {
    const it = rawIngs[i] as Record<string, unknown>;
    if (!it || typeof it !== 'object') continue;
    const rawText = typeof it.rawText === 'string' ? it.rawText.trim() : '';
    if (!rawText) continue;
    const qtyNum = it.quantity != null && it.quantity !== '' ? Number(it.quantity) : null;
    const ingIdNum = it.ingredientId != null && it.ingredientId !== '' ? Number(it.ingredientId) : null;
    ingredients.push({
      position: Number.isInteger(Number(it.position)) ? Number(it.position) : i,
      rawText,
      quantity: qtyNum != null && Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : null,
      unit: typeof it.unit === 'string' && it.unit.trim() ? it.unit.trim() : null,
      prep: typeof it.prep === 'string' && it.prep.trim() ? it.prep.trim() : null,
      optional: Boolean(it.optional),
      ingredientId:
        ingIdNum != null && Number.isInteger(ingIdNum) && ingIdNum > 0 ? ingIdNum : null,
      canonicalName:
        typeof it.canonicalName === 'string' && it.canonicalName.trim()
          ? it.canonicalName.trim()
          : null,
      aisle: typeof it.aisle === 'string' && it.aisle.trim() ? it.aisle.trim() : null,
      isStaple: Boolean(it.isStaple),
      preferredBrand:
        typeof it.preferredBrand === 'string' && it.preferredBrand.trim()
          ? it.preferredBrand.trim()
          : null,
    });
  }

  const rawSecs = Array.isArray(obj.instructions) ? obj.instructions : [];
  const instructions: InstructionSection[] = [];
  for (const s of rawSecs) {
    if (!s || typeof s !== 'object') continue;
    const sec = s as Record<string, unknown>;
    const steps = Array.isArray(sec.steps)
      ? sec.steps.map((st) => String(st || '').trim()).filter(Boolean)
      : [];
    if (steps.length === 0) continue;
    instructions.push({
      heading: typeof sec.heading === 'string' && sec.heading.trim() ? sec.heading.trim() : null,
      steps,
    });
  }

  if (ingredients.length === 0 && instructions.length === 0) return null;

  const rawTimers = Array.isArray(obj.stepTimers) ? obj.stepTimers : [];
  const stepTimers: StepTimerAnnotation[] = [];
  for (const t of rawTimers) {
    if (!t || typeof t !== 'object') continue;
    const tm = t as Record<string, unknown>;
    const stepIdx = Number(tm.stepIdx);
    const match = typeof tm.match === 'string' ? tm.match : '';
    const sec = Math.round(Number(tm.sec));
    const label = typeof tm.label === 'string' ? tm.label.trim() : '';
    if (Number.isInteger(stepIdx) && stepIdx >= 0 && match && Number.isFinite(sec) && sec >= 10 && label) {
      stepTimers.push({ stepIdx, match, sec, label });
    }
  }

  const rawHistory = Array.isArray(obj.history) ? obj.history : [];
  const history: ProjectRecipeAdjustmentHistoryItem[] = [];
  for (const h of rawHistory) {
    if (!h || typeof h !== 'object') continue;
    const hi = h as Record<string, unknown>;
    const prompt = typeof hi.prompt === 'string' ? hi.prompt.trim() : '';
    const hSummary = typeof hi.summary === 'string' ? hi.summary.trim() : '';
    if (!prompt) continue;
    history.push({
      prompt,
      summary: hSummary || summary,
      createdAt: typeof hi.createdAt === 'string' && hi.createdAt ? hi.createdAt : new Date().toISOString(),
    });
  }

  const totalMin =
    obj.totalMinutes != null && obj.totalMinutes !== '' ? Math.round(Number(obj.totalMinutes)) : null;

  return {
    summary,
    yieldText: typeof obj.yieldText === 'string' && obj.yieldText.trim() ? obj.yieldText.trim() : null,
    totalMinutes: totalMin != null && Number.isFinite(totalMin) && totalMin > 0 ? totalMin : null,
    ingredients,
    instructions,
    stepTimers,
    history,
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt
        ? obj.updatedAt
        : new Date().toISOString(),
  };
}

export async function getProjectRecipeAdjustments(
  projectId: string,
  recipeIds?: number[],
): Promise<Map<number, ProjectRecipeAdjustment>> {
  const map = new Map<number, ProjectRecipeAdjustment>();
  if (!projectId) return map;

  await ensureProjectRecipeAdjustmentColumns();
  const sql = getSql();

  const rows =
    recipeIds && recipeIds.length > 0
      ? ((await sql`
          SELECT recipe_id, adjustment
          FROM project_recipes
          WHERE project_id = ${projectId}
            AND recipe_id = ANY(${recipeIds}::bigint[])
            AND adjustment IS NOT NULL
        `) as Record<string, unknown>[])
      : ((await sql`
          SELECT recipe_id, adjustment
          FROM project_recipes
          WHERE project_id = ${projectId}
            AND adjustment IS NOT NULL
        `) as Record<string, unknown>[]);

  for (const r of rows) {
    const parsed = parseProjectRecipeAdjustment(r.adjustment);
    if (parsed) {
      map.set(Number(r.recipe_id), parsed);
    }
  }
  return map;
}

export function applyAdjustmentToRecipeDetail(
  base: RecipeDetail,
  adjustment: ProjectRecipeAdjustment | null,
): RecipeDetail {
  if (!adjustment) {
    return {
      ...base,
      adjustedSummary: null,
      adjustment: null,
      originalSnapshot: null,
    };
  }

  const adjustedIngredients: RecipeIngredientRow[] =
    adjustment.ingredients.length > 0
      ? adjustment.ingredients.map((ing, idx) => ({
          id: -(idx + 1),
          position: idx,
          rawText: ing.rawText,
          quantity: ing.quantity,
          unit: ing.unit,
          prep: ing.prep,
          optional: ing.optional,
          ingredientId: ing.ingredientId,
          canonicalName: ing.canonicalName,
          aisle: ing.aisle,
          isStaple: ing.isStaple,
          preferredBrand: ing.preferredBrand,
        }))
      : base.ingredients;

  return {
    ...base,
    yieldText: adjustment.yieldText ?? base.yieldText,
    totalMinutes: adjustment.totalMinutes ?? base.totalMinutes,
    adjustedSummary: adjustment.summary,
    ingredients: adjustedIngredients,
    instructions: adjustment.instructions.length > 0 ? adjustment.instructions : base.instructions,
    stepTimers: adjustment.stepTimers,
    adjustment,
    originalSnapshot: {
      yieldText: base.yieldText,
      totalMinutes: base.totalMinutes,
      ingredients: base.ingredients,
      instructions: base.instructions,
      stepTimers: base.stepTimers,
    },
  };
}

export async function saveProjectRecipeAdjustment(
  projectId: string,
  recipeId: number,
  adjustment: ProjectRecipeAdjustment,
): Promise<boolean> {
  await ensureProjectRecipeAdjustmentColumns();
  const sql = getSql();
  const rows = (await sql`
    UPDATE project_recipes
    SET adjustment = ${JSON.stringify(adjustment)}::jsonb,
        adjusted_at = NOW()
    WHERE project_id = ${projectId} AND recipe_id = ${recipeId}
    RETURNING recipe_id
  `) as Record<string, unknown>[];
  if (rows.length > 0) {
    await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
    return true;
  }
  return false;
}

export async function clearProjectRecipeAdjustment(
  projectId: string,
  recipeId: number,
): Promise<boolean> {
  await ensureProjectRecipeAdjustmentColumns();
  const sql = getSql();
  const rows = (await sql`
    UPDATE project_recipes
    SET adjustment = NULL,
        adjusted_at = NULL
    WHERE project_id = ${projectId} AND recipe_id = ${recipeId}
    RETURNING recipe_id
  `) as Record<string, unknown>[];
  if (rows.length > 0) {
    await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
    return true;
  }
  return false;
}

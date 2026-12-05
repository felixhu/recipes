import { getSql } from '@/lib/db';
import { shortTitle } from '@/lib/format';
import { embedText } from '@/lib/openrouter';
import {
  applyAdjustmentToRecipeDetail,
  ensureProjectRecipeAdjustmentColumns,
  getProjectRecipeAdjustments,
} from '@/lib/projectAdjustments';
import { ensureShareTokenColumn } from '@/lib/share';
import type {
  InstructionSection,
  ProjectItem,
  ProjectMessage,
  RecipeDetail,
  RecipeFeedbackItem,
  RecipeIngredientRow,
  RecipeLinkItem,
  RecipeSummary,
  StepTimerAnnotation,
} from '@/lib/types';

function mapRecipeSummary(r: Record<string, unknown>): RecipeSummary {
  const title = String(r.title || '');
  const adjustedMinutes =
    r.adjusted_total_minutes != null && Number.isFinite(Number(r.adjusted_total_minutes))
      ? Number(r.adjusted_total_minutes)
      : null;
  const total =
    adjustedMinutes != null
      ? adjustedMinutes
      : r.total_minutes != null
      ? Number(r.total_minutes)
      : r.estimated_minutes != null
      ? Number(r.estimated_minutes)
      : null;
  const adjustedYield =
    typeof r.adjusted_yield_text === 'string' && r.adjusted_yield_text.trim()
      ? r.adjusted_yield_text.trim()
      : null;
  const adjustedSummary =
    typeof r.adjusted_summary === 'string' && r.adjusted_summary.trim()
      ? r.adjusted_summary.trim()
      : null;
  return {
    id: Number(r.id),
    title,
    shortTitle: shortTitle(title),
    author: r.author ? String(r.author) : null,
    sourceSite: r.source_site ? String(r.source_site) : null,
    kind: String(r.kind || 'web'),
    totalMinutes: total,
    yieldText: adjustedYield ?? (r.yield_text ? String(r.yield_text) : null),
    effort: r.effort ? String(r.effort) : null,
    rating: r.rating != null ? Number(r.rating) : null,
    timesCooked: Number(r.times_cooked || 0),
    role: String(r.role || 'dish'),
    feedbackCount: Number(r.feedback_count || 0),
    adjustedSummary,
  };
}

export async function getRecipeSummariesByIds(ids: number[]): Promise<RecipeSummary[]> {
  if (!ids.length) return [];
  const sql = getSql();
  const rows = await sql`
    SELECT
      r.id, r.title, r.author, r.source_site, r.kind,
      r.total_minutes, r.estimated_minutes, r.yield_text,
      r.effort, r.rating, r.times_cooked, r.role,
      (SELECT COUNT(*)::int FROM recipe_feedback rf WHERE rf.recipe_id = r.id) AS feedback_count
    FROM recipes r
    WHERE r.id = ANY(${ids}::bigint[])
  `;
  const byId = new Map<number, RecipeSummary>();
  for (const row of rows as Record<string, unknown>[]) {
    const s = mapRecipeSummary(row);
    byId.set(s.id, s);
  }
  return ids.map((id) => byId.get(id)).filter((x): x is RecipeSummary => Boolean(x));
}

export async function getRecipeDetailsByIds(
  ids: number[],
  opts?: { stripPrivate?: boolean; projectId?: string | null },
): Promise<RecipeDetail[]> {
  const uniqueIds = Array.from(
    new Set(ids.filter((n) => Number.isInteger(n) && n > 0)),
  );
  if (uniqueIds.length === 0) return [];

  const stripPrivate = Boolean(opts?.stripPrivate);
  const projectId = opts?.projectId ? String(opts.projectId) : null;
  const sql = getSql();

  const [recipeRows, ingRows, fbRows, linkRows, adjMap] = await Promise.all([
    sql`
      SELECT
        r.id, r.title, r.author, r.source_site, r.kind,
        r.total_minutes, r.estimated_minutes, r.yield_text,
        r.effort, r.rating, r.times_cooked, r.last_cooked_at, r.role,
        r.description, r.cuisine, r.category, r.source_url,
        r.chapter, r.pages, r.instructions, r.source_notes, r.step_timers,
        (SELECT COUNT(*)::int FROM recipe_feedback rf WHERE rf.recipe_id = r.id) AS feedback_count
      FROM recipes r
      WHERE r.id = ANY(${uniqueIds}::bigint[])
    ` as Promise<Record<string, unknown>[]>,
    sql`
      SELECT
        ri.recipe_id, ri.id, ri.position, ri.raw_text, ri.quantity, ri.unit, ri.prep, ri.optional,
        ri.ingredient_id, i.name AS canonical_name, i.aisle,
        COALESCE(i.is_staple, false) AS is_staple, i.preferred_brand
      FROM recipe_ingredients ri
      LEFT JOIN ingredients i ON i.id = ri.ingredient_id
      WHERE ri.recipe_id = ANY(${uniqueIds}::bigint[])
      ORDER BY ri.recipe_id ASC, ri.position ASC, ri.id ASC
    ` as Promise<Record<string, unknown>[]>,
    stripPrivate
      ? Promise.resolve([] as Record<string, unknown>[])
      : (sql`
          SELECT recipe_id, id, kind, comment, created_at
          FROM recipe_feedback
          WHERE recipe_id = ANY(${uniqueIds}::bigint[])
          ORDER BY created_at DESC, id DESC
        ` as Promise<Record<string, unknown>[]>),
    sql`
      SELECT
        rl.parent_recipe_id, rl.child_recipe_id AS recipe_id, rl.relation, rl.reference_text,
        c.title, c.author, COALESCE(c.total_minutes, c.estimated_minutes) AS total_minutes
      FROM recipe_links rl
      JOIN recipes c ON c.id = rl.child_recipe_id
      WHERE rl.parent_recipe_id = ANY(${uniqueIds}::bigint[])
      ORDER BY
        CASE rl.relation WHEN 'component' THEN 0 WHEN 'accompaniment' THEN 1 ELSE 2 END,
        c.title ASC
    ` as Promise<Record<string, unknown>[]>,
    projectId
      ? getProjectRecipeAdjustments(projectId, uniqueIds)
      : Promise.resolve(new Map()),
  ]);

  const ingsByRecipe = new Map<number, RecipeIngredientRow[]>();
  for (const r of ingRows) {
    const rid = Number(r.recipe_id);
    const list = ingsByRecipe.get(rid) || [];
    list.push({
      id: Number(r.id),
      position: Number(r.position),
      rawText: String(r.raw_text || ''),
      quantity: r.quantity != null ? Number(r.quantity) : null,
      unit: r.unit ? String(r.unit) : null,
      prep: r.prep ? String(r.prep) : null,
      optional: Boolean(r.optional),
      ingredientId: r.ingredient_id != null ? Number(r.ingredient_id) : null,
      canonicalName: r.canonical_name ? String(r.canonical_name) : null,
      aisle: r.aisle ? String(r.aisle) : null,
      isStaple: Boolean(r.is_staple),
      preferredBrand: r.preferred_brand ? String(r.preferred_brand) : null,
    });
    ingsByRecipe.set(rid, list);
  }

  const fbByRecipe = new Map<number, RecipeFeedbackItem[]>();
  for (const r of fbRows) {
    const rid = Number(r.recipe_id);
    const list = fbByRecipe.get(rid) || [];
    list.push({
      id: Number(r.id),
      kind: (r.kind as RecipeFeedbackItem['kind']) || 'note',
      comment: String(r.comment || ''),
      createdAt: String(r.created_at),
    });
    fbByRecipe.set(rid, list);
  }

  const linksByRecipe = new Map<number, RecipeLinkItem[]>();
  for (const r of linkRows) {
    const pid = Number(r.parent_recipe_id);
    const list = linksByRecipe.get(pid) || [];
    list.push({
      recipeId: Number(r.recipe_id),
      title: String(r.title || ''),
      author: r.author ? String(r.author) : null,
      relation: (r.relation as RecipeLinkItem['relation']) || 'component',
      referenceText: r.reference_text ? String(r.reference_text) : null,
      totalMinutes: r.total_minutes != null ? Number(r.total_minutes) : null,
    });
    linksByRecipe.set(pid, list);
  }

  const byId = new Map<number, RecipeDetail>();
  for (const row of recipeRows) {
    const rid = Number(row.id);
    const rawInstructions = Array.isArray(row.instructions) ? row.instructions : [];
    const instructions: InstructionSection[] = rawInstructions.map((sec: unknown) => {
      const obj = (sec && typeof sec === 'object' ? sec : {}) as Record<string, unknown>;
      return {
        heading: obj.heading ? String(obj.heading) : null,
        steps: Array.isArray(obj.steps) ? obj.steps.map((s) => String(s)) : [],
      };
    });

    const sourceNotes = Array.isArray(row.source_notes)
      ? row.source_notes.map((n) => String(n))
      : [];

    const stepTimers = Array.isArray(row.step_timers)
      ? (row.step_timers as StepTimerAnnotation[])
      : null;

    const summary = mapRecipeSummary(row);
    const baseDetail: RecipeDetail = {
      ...summary,
      ...(stripPrivate
        ? {
            rating: null,
            timesCooked: 0,
            feedbackCount: 0,
          }
        : {}),
      description: row.description ? String(row.description) : null,
      cuisine: row.cuisine ? String(row.cuisine) : null,
      category: row.category ? String(row.category) : null,
      sourceUrl: row.source_url ? String(row.source_url) : null,
      chapter: row.chapter ? String(row.chapter) : null,
      pages: Array.isArray(row.pages) ? row.pages.map(Number) : null,
      lastCookedAt: stripPrivate
        ? null
        : row.last_cooked_at
        ? String(row.last_cooked_at)
        : null,
      ingredients: ingsByRecipe.get(rid) || [],
      instructions,
      sourceNotes,
      stepTimers,
      feedback: stripPrivate ? [] : fbByRecipe.get(rid) || [],
      links: linksByRecipe.get(rid) || [],
    };
    byId.set(rid, applyAdjustmentToRecipeDetail(baseDetail, adjMap.get(rid) ?? null));
  }

  return ids
    .map((id) => byId.get(id))
    .filter((x): x is RecipeDetail => Boolean(x));
}

export async function getRecipeDetail(
  id: number,
  opts?: { stripPrivate?: boolean; projectId?: string | null },
): Promise<RecipeDetail | null> {
  const details = await getRecipeDetailsByIds([id], opts);
  return details[0] ?? null;
}

export async function listProjects(): Promise<ProjectItem[]> {
  await Promise.all([ensureShareTokenColumn(), ensureProjectRecipeAdjustmentColumns()]);
  const sql = getSql();
  let projRows = (await sql`
    SELECT id, title, is_active, start_hour, start_min, share_token, created_at, updated_at
    FROM projects
    ORDER BY is_active DESC, updated_at DESC
  `) as Record<string, unknown>[];

  if (projRows.length === 0) {
    const id = `p-${Date.now()}`;
    await sql`
      INSERT INTO projects (id, title, is_active, start_hour, start_min)
      VALUES (${id}, 'Weekend Cook', TRUE, 17, 0)
    `;
    projRows = (await sql`
      SELECT id, title, is_active, start_hour, start_min, share_token, created_at, updated_at
      FROM projects
      ORDER BY is_active DESC, updated_at DESC
    `) as Record<string, unknown>[];
  }

  const prRows = (await sql`
    SELECT
      pr.project_id, pr.recipe_id, pr.position,
      pr.adjustment->>'summary' AS adjusted_summary,
      pr.adjustment->>'yieldText' AS adjusted_yield_text,
      CASE
        WHEN pr.adjustment->>'totalMinutes' ~ '^[0-9]+$'
        THEN (pr.adjustment->>'totalMinutes')::int
        ELSE NULL
      END AS adjusted_total_minutes,
      r.id, r.title, r.author, r.source_site, r.kind,
      r.total_minutes, r.estimated_minutes, r.yield_text,
      r.effort, r.rating, r.times_cooked, r.role,
      (SELECT COUNT(*)::int FROM recipe_feedback rf WHERE rf.recipe_id = r.id) AS feedback_count
    FROM project_recipes pr
    JOIN recipes r ON r.id = pr.recipe_id
    ORDER BY pr.position ASC, pr.added_at ASC
  `) as Record<string, unknown>[];

  const byProject = new Map<string, RecipeSummary[]>();
  for (const r of prRows) {
    const pid = String(r.project_id);
    const list = byProject.get(pid) || [];
    list.push(mapRecipeSummary(r));
    byProject.set(pid, list);
  }

  return projRows.map((p) => {
    const id = String(p.id);
    const recipes = byProject.get(id) || [];
    return {
      id,
      title: String(p.title),
      isActive: Boolean(p.is_active),
      startHour: Number(p.start_hour ?? 17),
      startMin: Number(p.start_min ?? 0),
      shareToken: p.share_token ? String(p.share_token) : null,
      recipeIds: recipes.map((x) => x.id),
      recipes,
      createdAt: String(p.created_at),
      updatedAt: String(p.updated_at),
    };
  });
}

export async function getProjectMessages(projectId: string): Promise<ProjectMessage[]> {
  const sql = getSql();
  const rows = (await sql`
    SELECT id, role, content, proposed_recipe_ids, created_at
    FROM project_messages
    WHERE project_id = ${projectId}
    ORDER BY created_at ASC, id ASC
  `) as Record<string, unknown>[];

  const allIds = new Set<number>();
  for (const r of rows) {
    const ids = Array.isArray(r.proposed_recipe_ids) ? r.proposed_recipe_ids.map(Number) : [];
    ids.forEach((id) => allIds.add(id));
  }
  const summaries = await getRecipeSummariesByIds(Array.from(allIds));
  const summaryMap = new Map(summaries.map((s) => [s.id, s]));

  return rows.map((r) => {
    const proposedIds = Array.isArray(r.proposed_recipe_ids)
      ? r.proposed_recipe_ids.map(Number)
      : [];
    return {
      id: String(r.id),
      role: r.role === 'user' ? 'user' : 'assistant',
      content: String(r.content || ''),
      proposedRecipeIds: proposedIds,
      proposedRecipes: proposedIds
        .map((id) => summaryMap.get(id))
        .filter((x): x is RecipeSummary => Boolean(x)),
      createdAt: String(r.created_at),
    };
  });
}

export interface SearchRecipesParams {
  query?: string;
  semanticQuery?: string;
  author?: string;
  sourceSite?: string;
  maxMinutes?: number;
  effort?: 'easy' | 'medium' | 'project';
  role?: 'dish' | 'component' | 'both';
  includeIngredients?: string[];
  excludeIngredients?: string[];
  excludeRecipeIds?: number[];
  untriedOnly?: boolean;
  cookedBefore?: boolean;
  minRating?: number;
  feedbackQuery?: string;
  useSemantic?: boolean;
  limit?: number;
}

export async function searchRecipes(params: SearchRecipesParams): Promise<RecipeSummary[]> {
  const sql = getSql();
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);
  const queryText = (params.query || '').trim();
  const semanticText = (params.semanticQuery || queryText).trim();
  const author = (params.author || '').trim();
  const sourceSite = (params.sourceSite || '').trim();
  const feedbackQuery = (params.feedbackQuery || '').trim();
  const includeIngs = (params.includeIngredients || [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const excludeIngs = (params.excludeIngredients || [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const excludeRecipeIds = Array.from(
    new Set(
      (params.excludeRecipeIds || [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0),
    ),
  );

  // Only compute embedding when semantic search is enabled and we have a natural-language query
  let vecLiteral: string | null = null;
  if (params.useSemantic !== false && semanticText.length >= 3) {
    const vec = await embedText(semanticText);
    if (vec && vec.length === 1536) {
      vecLiteral = `[${vec.join(',')}]`;
    }
  }

  // Build parameterized query dynamically using neon.query-style or clean tagged conditions
  // Using conditional clauses in a single parameterized query keeps SQL injection impossible
  const authorPattern = author ? `%${author}%` : null;
  const sitePattern = sourceSite ? `%${sourceSite}%` : null;
  const feedbackPattern = feedbackQuery ? `%${feedbackQuery}%` : null;
  const maxMin = params.maxMinutes ?? null;
  const effort = params.effort ?? null;
  const role = params.role ?? null;
  const untriedOnly = Boolean(params.untriedOnly);
  const cookedBefore = Boolean(params.cookedBefore);
  const minRating = params.minRating ?? null;
  const hasQuery = queryText.length > 0;

  const rows = (await sql`
    WITH filtered AS (
      SELECT
        r.id, r.title, r.author, r.source_site, r.kind,
        r.total_minutes, r.estimated_minutes, r.yield_text,
        r.effort, r.rating, r.times_cooked, r.role,
        r.search_vector, r.embedding,
        (SELECT COUNT(*)::int FROM recipe_feedback rf WHERE rf.recipe_id = r.id) AS feedback_count
      FROM recipes r
      WHERE
        (${authorPattern}::text IS NULL OR r.author ILIKE ${authorPattern} OR r.source_site ILIKE ${authorPattern})
        AND (${sitePattern}::text IS NULL OR r.source_site ILIKE ${sitePattern})
        AND (${maxMin}::int IS NULL OR COALESCE(r.total_minutes, r.estimated_minutes) <= ${maxMin})
        AND (${effort}::text IS NULL OR r.effort = ${effort})
        AND (${role}::text IS NULL OR r.role = ${role})
        AND (NOT ${untriedOnly}::boolean OR r.times_cooked = 0)
        AND (NOT ${cookedBefore}::boolean OR r.times_cooked > 0)
        AND (${minRating}::int IS NULL OR r.rating >= ${minRating})
        AND (
          ${feedbackPattern}::text IS NULL OR EXISTS (
            SELECT 1 FROM recipe_feedback rf
            WHERE rf.recipe_id = r.id AND rf.comment ILIKE ${feedbackPattern}
          )
        )
        AND (
          COALESCE(array_length(${includeIngs}::text[], 1), 0) = 0 OR (
            SELECT COUNT(DISTINCT inc)
            FROM unnest(${includeIngs}::text[]) AS inc
            WHERE EXISTS (
              SELECT 1 FROM recipe_ingredients ri
              LEFT JOIN ingredients i ON i.id = ri.ingredient_id
              WHERE ri.recipe_id = r.id
                AND (i.name ILIKE '%' || inc || '%' OR ri.raw_text ILIKE '%' || inc || '%')
            )
          ) = array_length(${includeIngs}::text[], 1)
        )
        AND (
          COALESCE(array_length(${excludeIngs}::text[], 1), 0) = 0 OR NOT EXISTS (
            SELECT 1 FROM recipe_ingredients ri
            LEFT JOIN ingredients i ON i.id = ri.ingredient_id
            CROSS JOIN unnest(${excludeIngs}::text[]) AS exc
            WHERE ri.recipe_id = r.id
              AND (i.name ILIKE '%' || exc || '%' OR ri.raw_text ILIKE '%' || exc || '%')
          )
        )
        AND (
          COALESCE(array_length(${excludeRecipeIds}::bigint[], 1), 0) = 0
          OR NOT (r.id = ANY(${excludeRecipeIds}::bigint[]))
        )
    )
    SELECT
      f.id, f.title, f.author, f.source_site, f.kind,
      f.total_minutes, f.estimated_minutes, f.yield_text,
      f.effort, f.rating, f.times_cooked, f.role, f.feedback_count,
      (
        CASE
          WHEN ${vecLiteral}::text IS NOT NULL AND f.embedding IS NOT NULL
          THEN (1.0 - (f.embedding <=> ${vecLiteral}::vector)) * 1.4
          ELSE 0.0
        END
        + CASE
          WHEN ${hasQuery}::boolean
          THEN ts_rank_cd(f.search_vector, websearch_to_tsquery('english', ${queryText})) * 0.9
               + similarity(f.title, ${queryText}) * 0.8
          ELSE 0.0
        END
        + COALESCE(f.rating, 0) * 0.03
      ) AS score
    FROM filtered f
    WHERE
      (NOT ${hasQuery}::boolean AND ${vecLiteral}::text IS NULL)
      OR (${vecLiteral}::text IS NOT NULL AND f.embedding IS NOT NULL)
      OR (${hasQuery}::boolean AND (
          f.search_vector @@ websearch_to_tsquery('english', ${queryText})
          OR similarity(f.title, ${queryText}) > 0.16
          OR f.title ILIKE '%' || ${queryText} || '%'
      ))
    ORDER BY score DESC, COALESCE(f.rating, 0) DESC, f.times_cooked DESC, f.id ASC
    LIMIT ${limit}
  `) as Record<string, unknown>[];

  return rows.map(mapRecipeSummary);
}

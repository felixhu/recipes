import { getSql } from '@/lib/db';
import { shortTitle } from '@/lib/format';
import { ensureProjectRecipeAdjustmentColumns } from '@/lib/projectAdjustments';
import type { ProjectItem, RecipeSummary } from '@/lib/types';

let _schemaReadyPromise: Promise<void> | null = null;

/**
 * Ensures the `projects.share_token` column and unique partial index exist.
 * Memoized per process so it runs at most once per cold start.
 */
export function ensureShareTokenColumn(): Promise<void> {
  if (!_schemaReadyPromise) {
    _schemaReadyPromise = (async () => {
      const sql = getSql();
      await sql`ALTER TABLE projects ADD COLUMN IF NOT EXISTS share_token TEXT`;
      await sql`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_share_token
        ON projects (share_token)
        WHERE share_token IS NOT NULL
      `;
    })().catch((err) => {
      _schemaReadyPromise = null;
      throw err;
    });
  }
  return _schemaReadyPromise;
}

/**
 * Generates a 144-bit URL-safe random token (24 characters).
 */
export function generateShareToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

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

/**
 * Resolves a single project by its active share token, or returns null if invalid/revoked.
 */
export async function getProjectByShareToken(token: string): Promise<ProjectItem | null> {
  const clean = token.trim();
  if (!clean || clean.length < 8 || clean.length > 128) return null;

  await Promise.all([ensureShareTokenColumn(), ensureProjectRecipeAdjustmentColumns()]);
  const sql = getSql();
  const projRows = (await sql`
    SELECT id, title, is_active, start_hour, start_min, share_token, created_at, updated_at
    FROM projects
    WHERE share_token = ${clean}
    LIMIT 1
  `) as Record<string, unknown>[];

  const p = projRows[0];
  if (!p) return null;

  const projectId = String(p.id);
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
      0 AS feedback_count
    FROM project_recipes pr
    JOIN recipes r ON r.id = pr.recipe_id
    WHERE pr.project_id = ${projectId}
    ORDER BY pr.position ASC, pr.added_at ASC
  `) as Record<string, unknown>[];

  const recipes = prRows.map(mapRecipeSummary);

  return {
    id: projectId,
    title: String(p.title),
    isActive: Boolean(p.is_active),
    startHour: Number(p.start_hour ?? 17),
    startMin: Number(p.start_min ?? 0),
    shareToken: p.share_token ? String(p.share_token) : null,
    recipeIds: recipes.map((r) => r.id),
    recipes,
    createdAt: String(p.created_at),
    updatedAt: String(p.updated_at),
  };
}

/**
 * Checks whether a recipe is directly part of the project OR linked from a recipe in the project.
 * Prevents share tokens from being used to browse the rest of the recipe library.
 */
export async function isRecipeAccessibleInProject(
  projectId: string,
  recipeId: number,
): Promise<boolean> {
  const sql = getSql();
  const rows = (await sql`
    SELECT 1
    FROM project_recipes pr
    WHERE pr.project_id = ${projectId}
      AND (
        pr.recipe_id = ${recipeId}
        OR EXISTS (
          SELECT 1 FROM recipe_links rl
          WHERE rl.parent_recipe_id = pr.recipe_id
            AND rl.child_recipe_id = ${recipeId}
        )
      )
    LIMIT 1
  `) as unknown[];
  return rows.length > 0;
}

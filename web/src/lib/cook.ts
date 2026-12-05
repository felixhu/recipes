import { getSql } from '@/lib/db';
import { computeRecipeIdsHash, shortTitle } from '@/lib/format';
import {
  FAST_FALLBACK_MODEL,
  extractJsonObject,
  getFastModel,
  openRouterComplete,
} from '@/lib/openrouter';
import { getRecipeDetailsByIds } from '@/lib/queries';
import { warmRecipeStepTimers } from '@/lib/recipeTimers';
import type { CookPayload, ProjectItem, RecipeSummary, TimesheetStep } from '@/lib/types';

type CookProjectRef = Pick<
  ProjectItem,
  'id' | 'title' | 'startHour' | 'startMin' | 'recipeIds'
> & { recipes?: RecipeSummary[] };

const inFlightBuilds = new Map<string, Promise<CookPayload>>();

let _leaseColumnsPromise: Promise<void> | null = null;

function ensureLeaseColumns(): Promise<void> {
  if (!_leaseColumnsPromise) {
    _leaseColumnsPromise = (async () => {
      const sql = getSql();
      await sql`ALTER TABLE cook_timesheets ADD COLUMN IF NOT EXISTS generating_hash TEXT`;
      await sql`ALTER TABLE cook_timesheets ADD COLUMN IF NOT EXISTS generating_at TIMESTAMPTZ`;
    })().catch((err) => {
      _leaseColumnsPromise = null;
      throw err;
    });
  }
  return _leaseColumnsPromise;
}

async function tryAcquireGenerationLease(projectId: string, hash: string): Promise<boolean> {
  try {
    await ensureLeaseColumns();
    const sql = getSql();
    const rows = (await sql`
      INSERT INTO cook_timesheets (
        project_id, recipe_ids_hash, steps_json, done_step_ids, generating_hash, generating_at
      )
      VALUES (${projectId}, '', '[]'::jsonb, '{}'::text[], ${hash}, NOW())
      ON CONFLICT (project_id) DO UPDATE SET
        generating_hash = EXCLUDED.generating_hash,
        generating_at = NOW()
      WHERE cook_timesheets.generating_hash IS DISTINCT FROM EXCLUDED.generating_hash
         OR cook_timesheets.generating_at IS NULL
         OR cook_timesheets.generating_at < NOW() - INTERVAL '45 seconds'
      RETURNING project_id
    `) as Record<string, unknown>[];
    return rows.length > 0;
  } catch (err) {
    console.warn('tryAcquireGenerationLease failed, proceeding without lease:', err);
    return true;
  }
}

async function releaseGenerationLease(projectId: string, hash: string): Promise<void> {
  try {
    await ensureLeaseColumns();
    const sql = getSql();
    await sql`
      UPDATE cook_timesheets
      SET generating_hash = NULL, generating_at = NULL
      WHERE project_id = ${projectId} AND generating_hash = ${hash}
    `;
  } catch {
    // non-fatal
  }
}

async function waitForConcurrentBuild(
  proj: CookProjectRef,
  hash: string,
  maxWaitMs = 22_000,
): Promise<CookPayload | null> {
  const deadline = Date.now() + maxWaitMs;
  const sql = getSql();
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const cached = await getCachedCookPayload(proj);
    if (cached) return cached;
    try {
      const rows = (await sql`
        SELECT generating_hash, generating_at
        FROM cook_timesheets
        WHERE project_id = ${proj.id}
        LIMIT 1
      `) as Record<string, unknown>[];
      const row = rows[0];
      if (!row || String(row.generating_hash || '') !== hash) {
        // Other worker released the lease (either finished or errored)
        return await getCachedCookPayload(proj);
      }
    } catch {
      return null;
    }
  }
  return await getCachedCookPayload(proj);
}

/**
 * Fast DB-only cache lookup for a project's cooking timesheet.
 * Never triggers an LLM call; returns null if not cached for the current recipe set.
 */
export async function getCachedCookPayload(
  proj: CookProjectRef,
): Promise<CookPayload | null> {
  const hash = computeRecipeIdsHash(proj.recipeIds);
  if (proj.recipeIds.length === 0) {
    return {
      projectId: proj.id,
      projectTitle: proj.title,
      startHour: proj.startHour,
      startMin: proj.startMin,
      steps: [],
      doneStepIds: [],
      cached: true,
      recipeCount: 0,
      recipeIdsHash: hash,
      ...(proj.recipes ? { recipes: proj.recipes } : {}),
    };
  }

  const sql = getSql();
  const cachedRows = (await sql`
    SELECT recipe_ids_hash, steps_json, done_step_ids
    FROM cook_timesheets
    WHERE project_id = ${proj.id}
    LIMIT 1
  `) as Record<string, unknown>[];
  const cached = cachedRows[0];
  if (
    cached &&
    String(cached.recipe_ids_hash) === hash &&
    Array.isArray(cached.steps_json) &&
    cached.steps_json.length > 0
  ) {
    const titleById = new Map((proj.recipes ?? []).map((r) => [r.id, r.title]));
    const steps = (cached.steps_json as TimesheetStep[]).map((st) => {
      const fullTitle = titleById.get(st.recipeId) || st.recipeTitle;
      return fullTitle ? { ...st, recipeTitle: fullTitle } : st;
    });
    return {
      projectId: proj.id,
      projectTitle: proj.title,
      startHour: proj.startHour,
      startMin: proj.startMin,
      steps,
      doneStepIds: Array.isArray(cached.done_step_ids)
        ? cached.done_step_ids.map(String)
        : [],
      cached: true,
      recipeCount: proj.recipeIds.length,
      recipeIdsHash: hash,
      ...(proj.recipes ? { recipes: proj.recipes } : {}),
    };
  }

  return null;
}

async function generateAndCacheCookPayload(
  proj: CookProjectRef,
  hash: string,
  force: boolean,
): Promise<CookPayload> {
  const sql = getSql();

  // Load full details for all recipes in the project in one batched query (with project adjustments applied)
  const details = await getRecipeDetailsByIds(proj.recipeIds, {
    stripPrivate: true,
    projectId: proj.id,
  });

  const recipeContexts = details.map((d) => {
    const flatSteps: { idx: number; heading: string | null; text: string }[] = [];
    for (const sec of d.instructions) {
      for (const st of sec.steps) {
        flatSteps.push({ idx: flatSteps.length, heading: sec.heading || null, text: st });
      }
    }
    return {
      recipeId: d.id,
      title: d.title,
      short: shortTitle(d.title),
      totalMinutes: d.totalMinutes,
      ingredients: d.ingredients
        .map((i) => i.canonicalName || i.rawText)
        .slice(0, 20),
      steps: flatSteps.map((s) =>
        s.heading ? `[${s.idx}] (${s.heading}) ${s.text}` : `[${s.idx}] ${s.text}`,
      ),
    };
  });

  const messages = [
    {
      role: 'system' as const,
      content: `You are an expert line-cook expediter creating a calm, realistic, interleaved cooking timesheet so all dishes finish hot together.
Return ONLY valid JSON:
{
  "steps": [
    {
      "id": "t1",
      "offset": 0,
      "recipeId": 123,
      "stepIdx": 0,
      "title": "Start cranberry beans on back burner",
      "desc": "Brief 1-sentence reminder of what to do right now, faithful to the original recipe.",
      "timers": [{"label": "Cranberry beans", "sec": 4800}]
    }
  ]
}

Rules:
- Interleave dishes intelligently: start long hands-off braises/simmers first, handle oven temperature conflicts (e.g. rest meat while cranking oven for roasted veg), and schedule quick finishing steps last.
- If a recipe includes alternative cooking methods (e.g., "In an oven" vs "In an Instant Pot" or "Food processor" vs "Mortar"), pick ONE consistent method (defaulting to the primary/first method unless another fits the meal plan better) and omit steps from the unused alternative method.
- "offset" is integer minutes from start (starting at 0, strictly non-decreasing).
- "recipeId" MUST be one of the provided recipeIds, and "stepIdx" MUST be a valid 0-based index from that recipe's steps list.
- "title" is a crisp 4–8 word action header.
- "desc" summarizes the real recipe's action accurately (do NOT invent ingredients or temperatures not in the recipe).
- "timers" contains only real cook/bake/simmer/rest durations mentioned in that step (empty array [] if none). "sec" is integer seconds; "label" is 2–4 words.
- Keep the total timeline clean and scannable (typically 5–14 cards total).`,
    },
    {
      role: 'user' as const,
      content: JSON.stringify({ recipes: recipeContexts }),
    },
  ];

  const primaryModel = getFastModel();
  let resp;
  try {
    resp = await openRouterComplete({
      model: primaryModel,
      temperature: 0.2,
      responseFormat: { type: 'json_object' },
      reasoning: { effort: 'low' },
      timeoutMs: 28_000,
      messages,
    });
  } catch (err) {
    if (primaryModel === FAST_FALLBACK_MODEL) throw err;
    console.warn(
      `cook timesheet primary model (${primaryModel}) failed for project ${proj.id}, falling back to ${FAST_FALLBACK_MODEL}:`,
      err instanceof Error ? err.message : err,
    );
    resp = await openRouterComplete({
      model: FAST_FALLBACK_MODEL,
      temperature: 0.2,
      responseFormat: { type: 'json_object' },
      reasoning: { effort: 'low' },
      timeoutMs: 25_000,
      messages,
    });
  }

  const content = resp?.choices?.[0]?.message?.content || '{"steps":[]}';
  const parsed = extractJsonObject<{ steps?: unknown[] }>(content);
  const rawSteps = Array.isArray(parsed?.steps) ? parsed.steps : [];

  const validMap = new Map(details.map((d) => [d.id, d]));
  const cleanSteps: TimesheetStep[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const obj = rawSteps[i] as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') continue;
    const rid = Number(obj.recipeId);
    const rec = validMap.get(rid);
    if (!rec) continue;
    const stepCount = rec.instructions.reduce((acc, s) => acc + s.steps.length, 0);
    const stepIdx = Math.max(0, Math.min(stepCount - 1, Math.floor(Number(obj.stepIdx) || 0)));
    const offset = Math.max(0, Math.round(Number(obj.offset) || 0));
    const timers = Array.isArray(obj.timers)
      ? obj.timers
          .map((tm: unknown) => {
            const t = tm as Record<string, unknown>;
            const sec = Math.round(Number(t?.sec) || 0);
            const label = typeof t?.label === 'string' ? t.label.trim().slice(0, 50) : '';
            return sec >= 15 && label ? { label, sec } : null;
          })
          .filter((x): x is { label: string; sec: number } => Boolean(x))
      : [];

    cleanSteps.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `t${i + 1}`,
      offset,
      recipeId: rid,
      recipeTitle: rec.title,
      recipeShort: shortTitle(rec.title),
      stepIdx,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : rec.title,
      desc: typeof obj.desc === 'string' ? obj.desc.trim() : '',
      timers,
    });
  }

  cleanSteps.sort((a, b) => a.offset - b.offset);

  // Guard against race conditions: only persist if the project's recipe set hasn't changed while generating.
  if (cleanSteps.length > 0) {
    const currentRows = (await sql`
      SELECT recipe_id FROM project_recipes WHERE project_id = ${proj.id}
    `) as Record<string, unknown>[];
    const currentHash = computeRecipeIdsHash(currentRows.map((r) => Number(r.recipe_id)));

    if (currentHash === hash) {
      await ensureLeaseColumns();
      await sql`
        INSERT INTO cook_timesheets (
          project_id, recipe_ids_hash, steps_json, done_step_ids, generated_at, generating_hash, generating_at
        )
        VALUES (${proj.id}, ${hash}, ${JSON.stringify(cleanSteps)}::jsonb, '{}'::text[], NOW(), NULL, NULL)
        ON CONFLICT (project_id)
        DO UPDATE SET
          recipe_ids_hash = EXCLUDED.recipe_ids_hash,
          steps_json = EXCLUDED.steps_json,
          done_step_ids = CASE
            WHEN cook_timesheets.recipe_ids_hash = EXCLUDED.recipe_ids_hash AND NOT ${force}
            THEN cook_timesheets.done_step_ids
            ELSE '{}'::text[]
          END,
          generated_at = NOW(),
          generating_hash = NULL,
          generating_at = NULL
      `;
    }
  }

  return {
    projectId: proj.id,
    projectTitle: proj.title,
    startHour: proj.startHour,
    startMin: proj.startMin,
    steps: cleanSteps,
    doneStepIds: [],
    cached: false,
    recipeCount: proj.recipeIds.length,
    recipeIdsHash: hash,
  };
}

export async function buildCookPayload(
  proj: CookProjectRef,
  force = false,
): Promise<CookPayload> {
  const hash = computeRecipeIdsHash(proj.recipeIds);
  if (proj.recipeIds.length === 0) {
    return {
      projectId: proj.id,
      projectTitle: proj.title,
      startHour: proj.startHour,
      startMin: proj.startMin,
      steps: [],
      doneStepIds: [],
      cached: true,
      recipeCount: 0,
      recipeIdsHash: hash,
    };
  }

  if (!force) {
    const cached = await getCachedCookPayload(proj);
    if (cached) return cached;

    const inflightKey = `${proj.id}:${hash}`;
    const existing = inFlightBuilds.get(inflightKey);
    if (existing) {
      const res = await existing;
      return {
        ...res,
        projectTitle: proj.title,
        startHour: proj.startHour,
        startMin: proj.startMin,
      };
    }

    const promise = (async () => {
      const acquired = await tryAcquireGenerationLease(proj.id, hash);
      if (!acquired) {
        const waited = await waitForConcurrentBuild(proj, hash);
        if (waited) return waited;
        // Lease expired or other worker failed — take over cleanly
        await tryAcquireGenerationLease(proj.id, hash);
      }
      try {
        // Re-check cache once after acquiring lease in case another worker just finished
        const freshCached = await getCachedCookPayload(proj);
        if (freshCached) return freshCached;
        return await generateAndCacheCookPayload(proj, hash, false);
      } finally {
        await releaseGenerationLease(proj.id, hash);
      }
    })().finally(() => {
      if (inFlightBuilds.get(inflightKey) === promise) {
        inFlightBuilds.delete(inflightKey);
      }
    });
    inFlightBuilds.set(inflightKey, promise);
    return promise;
  }

  await tryAcquireGenerationLease(proj.id, hash);
  try {
    return await generateAndCacheCookPayload(proj, hash, true);
  } finally {
    await releaseGenerationLease(proj.id, hash);
  }
}

/**
 * Ensures the cook timesheet cache for a project is warm in Postgres.
 * Safe for background execution (e.g. via Next.js `after()`): logs and swallows errors.
 */
export async function warmCookTimesheet(proj: CookProjectRef): Promise<void> {
  try {
    if (proj.recipeIds.length === 0) {
      const sql = getSql();
      await sql`DELETE FROM cook_timesheets WHERE project_id = ${proj.id}`;
      return;
    }
    await Promise.allSettled([
      buildCookPayload(proj, false),
      warmRecipeStepTimers(proj.recipeIds),
    ]);
  } catch (err) {
    console.error(`warmCookTimesheet failed for project ${proj.id}:`, err);
  }
}

/**
 * Loads the latest project recipes from Postgres and warms its cook timesheet cache.
 */
export async function warmCookTimesheetByProjectId(projectId: string): Promise<void> {
  try {
    const sql = getSql();
    const [projRows, prRows] = await Promise.all([
      sql`
        SELECT id, title, start_hour, start_min
        FROM projects
        WHERE id = ${projectId}
        LIMIT 1
      ` as Promise<Record<string, unknown>[]>,
      sql`
        SELECT recipe_id
        FROM project_recipes
        WHERE project_id = ${projectId}
        ORDER BY position ASC, added_at ASC
      ` as Promise<Record<string, unknown>[]>,
    ]);

    const p = projRows[0];
    if (!p) return;

    await warmCookTimesheet({
      id: String(p.id),
      title: String(p.title),
      startHour: Number(p.start_hour ?? 17),
      startMin: Number(p.start_min ?? 0),
      recipeIds: prRows.map((r) => Number(r.recipe_id)),
    });
  } catch (err) {
    console.error(`warmCookTimesheetByProjectId failed for project ${projectId}:`, err);
  }
}

export async function toggleCookStepDone(
  projectId: string,
  stepId: string,
  done: boolean,
): Promise<string[]> {
  const sql = getSql();
  const rows = (await sql`
    SELECT done_step_ids FROM cook_timesheets WHERE project_id = ${projectId}
  `) as Record<string, unknown>[];
  const current = new Set<string>(
    Array.isArray(rows[0]?.done_step_ids) ? rows[0].done_step_ids.map(String) : [],
  );
  if (done) current.add(stepId);
  else current.delete(stepId);

  const arr = Array.from(current);
  await sql`
    UPDATE cook_timesheets SET done_step_ids = ${arr}::text[] WHERE project_id = ${projectId}
  `;
  return arr;
}

/**
 * Rebuilds the cached cook timesheet after a per-project recipe adjustment
 * ONLY if the user hasn't started checking off steps yet (so in-progress cook checkmarks are never wiped).
 */
export async function refreshCookTimesheetIfUnstarted(projectId: string): Promise<void> {
  try {
    const sql = getSql();
    const [tsRows, projRows, prRows] = await Promise.all([
      sql`
        SELECT done_step_ids
        FROM cook_timesheets
        WHERE project_id = ${projectId}
        LIMIT 1
      ` as Promise<Record<string, unknown>[]>,
      sql`
        SELECT id, title, start_hour, start_min
        FROM projects
        WHERE id = ${projectId}
        LIMIT 1
      ` as Promise<Record<string, unknown>[]>,
      sql`
        SELECT recipe_id
        FROM project_recipes
        WHERE project_id = ${projectId}
        ORDER BY position ASC, added_at ASC
      ` as Promise<Record<string, unknown>[]>,
    ]);

    const p = projRows[0];
    if (!p || prRows.length === 0) return;

    const doneIds = Array.isArray(tsRows[0]?.done_step_ids)
      ? (tsRows[0].done_step_ids as unknown[])
      : [];
    if (doneIds.length > 0) return;

    await buildCookPayload(
      {
        id: String(p.id),
        title: String(p.title),
        startHour: Number(p.start_hour ?? 17),
        startMin: Number(p.start_min ?? 0),
        recipeIds: prRows.map((r) => Number(r.recipe_id)),
      },
      true,
    );
  } catch (err) {
    console.error(`refreshCookTimesheetIfUnstarted failed for project ${projectId}:`, err);
  }
}

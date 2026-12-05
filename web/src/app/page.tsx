import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/auth';
import { getCachedCookPayload } from '@/lib/cook';
import { getSql } from '@/lib/db';
import { getRecipeDetailsByIds, listProjects } from '@/lib/queries';
import { CambridgeApp } from '@/components/CambridgeApp';
import type { KitchenTimer } from '@/lib/types';

export const dynamic = 'force-dynamic';

async function loadInitialTimers(): Promise<KitchenTimer[]> {
  const sql = getSql();
  await sql`
    UPDATE active_timers
    SET status = 'done', paused_remaining_sec = 0, updated_at = NOW()
    WHERE status = 'running' AND ends_at IS NOT NULL AND ends_at <= NOW()
  `;
  const rows = (await sql`
    SELECT id, label, recipe_id, step_idx, total_sec, ends_at, paused_remaining_sec, status
    FROM active_timers
    ORDER BY
      CASE status WHEN 'done' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,
      ends_at ASC NULLS LAST,
      created_at DESC
  `) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label),
    recipeId: r.recipe_id != null ? Number(r.recipe_id) : null,
    stepIdx: r.step_idx != null ? Number(r.step_idx) : null,
    totalSec: Number(r.total_sec),
    endsAt: r.ends_at ? new Date(String(r.ends_at)).toISOString() : null,
    pausedRemainingSec:
      r.paused_remaining_sec != null ? Number(r.paused_remaining_sec) : null,
    status: (r.status as KitchenTimer['status']) || 'running',
  }));
}

export default async function HomePage() {
  const cookieStore = await cookies();
  const valid = await verifySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  if (!valid) {
    redirect('/login');
  }

  const [projects, timers] = await Promise.all([listProjects(), loadInitialTimers()]);
  const activeProj = projects.find((p) => p.isActive) || projects[0] || null;
  const [initialCook, initialRecipes] = activeProj
    ? await Promise.all([
        getCachedCookPayload(activeProj),
        getRecipeDetailsByIds(activeProj.recipeIds, { projectId: activeProj.id }),
      ])
    : [null, []];
  return (
    <CambridgeApp
      initialProjects={projects}
      initialTimers={timers}
      initialCook={initialCook}
      initialRecipes={initialRecipes}
    />
  );
}

import { NextRequest, NextResponse, after } from 'next/server';
import { warmCookTimesheet } from '@/lib/cook';
import { getSql } from '@/lib/db';
import { getProjectMessages, getRecipeDetailsByIds, listProjects } from '@/lib/queries';

export const maxDuration = 60;

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const [projects, messages] = await Promise.all([
      listProjects(),
      getProjectMessages(id),
    ]);
    const project = projects.find((p) => p.id === id);
    if (!project) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }
    const recipeDetails =
      project.recipeIds.length > 0
        ? await getRecipeDetailsByIds(project.recipeIds, { projectId: project.id })
        : [];
    return NextResponse.json({ project, messages, recipeDetails });
  } catch (err) {
    console.error('GET /api/projects/[id] error:', err);
    return NextResponse.json({ error: 'Failed to load project' }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const sql = getSql();
    let shouldWarmCook = false;

    if (typeof body.title === 'string') {
      const title = body.title.trim().slice(0, 120) || 'New project';
      await sql`UPDATE projects SET title = ${title}, updated_at = NOW() WHERE id = ${id}`;
    }

    if (body.isActive === true) {
      await sql`UPDATE projects SET is_active = FALSE WHERE is_active = TRUE`;
      await sql`UPDATE projects SET is_active = TRUE, updated_at = NOW() WHERE id = ${id}`;
      shouldWarmCook = true;
    }

    if (typeof body.startHour === 'number' && typeof body.startMin === 'number') {
      const h = ((Math.floor(body.startHour) % 24) + 24) % 24;
      const m = ((Math.floor(body.startMin) % 60) + 60) % 60;
      await sql`
        UPDATE projects SET start_hour = ${h}, start_min = ${m}, updated_at = NOW()
        WHERE id = ${id}
      `;
    }

    if (typeof body.toggleRecipeId === 'number') {
      const rid = body.toggleRecipeId;
      const existing = (await sql`
        SELECT 1 FROM project_recipes WHERE project_id = ${id} AND recipe_id = ${rid}
      `) as unknown[];
      if (existing.length > 0) {
        await sql`
          DELETE FROM project_recipes WHERE project_id = ${id} AND recipe_id = ${rid}
        `;
      } else {
        await sql`
          INSERT INTO project_recipes (project_id, recipe_id, position)
          VALUES (
            ${id},
            ${rid},
            COALESCE((SELECT MAX(position) + 1 FROM project_recipes WHERE project_id = ${id}), 0)
          )
          ON CONFLICT DO NOTHING
        `;
      }
      await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${id}`;
      shouldWarmCook = true;
    }

    if (typeof body.addRecipeId === 'number') {
      const rid = body.addRecipeId;
      await sql`
        INSERT INTO project_recipes (project_id, recipe_id, position)
        VALUES (
          ${id},
          ${rid},
          COALESCE((SELECT MAX(position) + 1 FROM project_recipes WHERE project_id = ${id}), 0)
        )
        ON CONFLICT DO NOTHING
      `;
      await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${id}`;
      shouldWarmCook = true;
    }

    if (Array.isArray(body.recipeIds)) {
      const cleanIds: number[] = body.recipeIds
        .map((x: unknown) => Number(x))
        .filter((n: number) => Number.isInteger(n) && n > 0);
      await sql`DELETE FROM project_recipes WHERE project_id = ${id}`;
      for (let i = 0; i < cleanIds.length; i++) {
        await sql`
          INSERT INTO project_recipes (project_id, recipe_id, position)
          VALUES (${id}, ${cleanIds[i]}, ${i})
          ON CONFLICT DO NOTHING
        `;
      }
      await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${id}`;
      shouldWarmCook = true;
    }

    const projects = await listProjects();
    const project = projects.find((p) => p.id === id);
    const recipeDetails =
      shouldWarmCook && project && project.recipeIds.length > 0
        ? await getRecipeDetailsByIds(project.recipeIds, { projectId: project.id })
        : [];
    if (shouldWarmCook && project) {
      after(() => warmCookTimesheet(project));
    }
    return NextResponse.json({ project, projects, recipeDetails });
  } catch (err) {
    console.error('PATCH /api/projects/[id] error:', err);
    return NextResponse.json({ error: 'Failed to update project' }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const sql = getSql();
    await sql`DELETE FROM projects WHERE id = ${id}`;
    const remaining = (await sql`
      SELECT id, is_active FROM projects ORDER BY updated_at DESC
    `) as Record<string, unknown>[];
    if (remaining.length > 0 && !remaining.some((r) => r.is_active)) {
      await sql`UPDATE projects SET is_active = TRUE WHERE id = ${String(remaining[0].id)}`;
    }
    const projects = await listProjects();
    return NextResponse.json({ projects });
  } catch (err) {
    console.error('DELETE /api/projects/[id] error:', err);
    return NextResponse.json({ error: 'Failed to delete project' }, { status: 500 });
  }
}

import { NextRequest, NextResponse, after } from 'next/server';
import { warmCookTimesheet } from '@/lib/cook';
import { getSql } from '@/lib/db';
import { getRecipeDetailsByIds, listProjects } from '@/lib/queries';

export const maxDuration = 60;

export async function GET() {
  try {
    const projects = await listProjects();
    return NextResponse.json({ projects });
  } catch (err) {
    console.error('GET /api/projects error:', err);
    return NextResponse.json({ error: 'Failed to load projects' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 120)
        : 'New project';
    const makeActive = Boolean(body?.isActive);
    const cleanRecipeIds: number[] = Array.isArray(body?.recipeIds)
      ? Array.from(
          new Set(
            body.recipeIds
              .map((x: unknown) => Number(x))
              .filter((n: number) => Number.isInteger(n) && n > 0),
          ),
        )
      : [];
    const id = `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const sql = getSql();

    if (makeActive) {
      await sql`UPDATE projects SET is_active = FALSE WHERE is_active = TRUE`;
    }

    await sql`
      INSERT INTO projects (id, title, is_active, start_hour, start_min)
      VALUES (${id}, ${title}, ${makeActive}, 17, 0)
    `;

    for (let i = 0; i < cleanRecipeIds.length; i++) {
      await sql`
        INSERT INTO project_recipes (project_id, recipe_id, position)
        VALUES (${id}, ${cleanRecipeIds[i]}, ${i})
        ON CONFLICT DO NOTHING
      `;
    }

    const [projects, recipeDetails] = await Promise.all([
      listProjects(),
      cleanRecipeIds.length > 0 ? getRecipeDetailsByIds(cleanRecipeIds) : Promise.resolve([]),
    ]);
    const project = projects.find((p) => p.id === id);
    if (project && project.recipeIds.length > 0) {
      after(() => warmCookTimesheet(project));
    }
    return NextResponse.json({ project, projects, recipeDetails }, { status: 201 });
  } catch (err) {
    console.error('POST /api/projects error:', err);
    return NextResponse.json({ error: 'Failed to create project' }, { status: 500 });
  }
}

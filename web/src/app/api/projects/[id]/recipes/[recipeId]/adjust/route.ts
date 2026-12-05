import { NextRequest, NextResponse, after } from 'next/server';
import { refreshCookTimesheetIfUnstarted } from '@/lib/cook';
import { getSql } from '@/lib/db';
import {
  applyAdjustmentToRecipeDetail,
  clearProjectRecipeAdjustment,
  ensureProjectRecipeAdjustmentColumns,
  getProjectRecipeAdjustments,
  saveProjectRecipeAdjustment,
} from '@/lib/projectAdjustments';
import { getRecipeDetail } from '@/lib/queries';
import { generateRecipeAdjustment } from '@/lib/recipeAdjust';

export const maxDuration = 60;

async function verifyRecipeInProject(projectId: string, recipeId: number): Promise<boolean> {
  const sql = getSql();
  const rows = (await sql`
    SELECT 1 FROM project_recipes
    WHERE project_id = ${projectId} AND recipe_id = ${recipeId}
    LIMIT 1
  `) as unknown[];
  return rows.length > 0;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; recipeId: string }> },
) {
  try {
    const { id: projectId, recipeId: rawRecipeId } = await context.params;
    const recipeId = Number(rawRecipeId);
    if (!projectId || !Number.isInteger(recipeId) || recipeId <= 0) {
      return NextResponse.json({ error: 'Invalid project or recipe id' }, { status: 400 });
    }

    const body = (await req.json()) as Record<string, unknown>;
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) {
      return NextResponse.json({ error: 'Please describe how to adjust this recipe' }, { status: 400 });
    }

    await ensureProjectRecipeAdjustmentColumns();
    const inProject = await verifyRecipeInProject(projectId, recipeId);
    if (!inProject) {
      return NextResponse.json(
        { error: 'Recipe must be in this project to adjust its instance' },
        { status: 404 },
      );
    }

    const [baseRecipe, adjMap] = await Promise.all([
      getRecipeDetail(recipeId),
      getProjectRecipeAdjustments(projectId, [recipeId]),
    ]);
    if (!baseRecipe) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    const currentAdjustment = adjMap.get(recipeId) ?? null;
    const adjustment = await generateRecipeAdjustment({
      baseRecipe,
      currentAdjustment,
      prompt,
    });

    const saved = await saveProjectRecipeAdjustment(projectId, recipeId, adjustment);
    if (!saved) {
      return NextResponse.json({ error: 'Recipe is no longer in this project' }, { status: 404 });
    }

    after(() => refreshCookTimesheetIfUnstarted(projectId));

    const recipe = applyAdjustmentToRecipeDetail(baseRecipe, adjustment);
    return NextResponse.json({ recipe, adjustment });
  } catch (err) {
    console.error('POST /api/projects/[id]/recipes/[recipeId]/adjust error:', err);
    const message =
      err instanceof Error && err.message
        ? err.message
        : 'Could not adjust recipe — please try again';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string; recipeId: string }> },
) {
  try {
    const { id: projectId, recipeId: rawRecipeId } = await context.params;
    const recipeId = Number(rawRecipeId);
    if (!projectId || !Number.isInteger(recipeId) || recipeId <= 0) {
      return NextResponse.json({ error: 'Invalid project or recipe id' }, { status: 400 });
    }

    await clearProjectRecipeAdjustment(projectId, recipeId);
    after(() => refreshCookTimesheetIfUnstarted(projectId));

    const baseRecipe = await getRecipeDetail(recipeId);
    if (!baseRecipe) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    const recipe = applyAdjustmentToRecipeDetail(baseRecipe, null);
    return NextResponse.json({ recipe });
  } catch (err) {
    console.error('DELETE /api/projects/[id]/recipes/[recipeId]/adjust error:', err);
    return NextResponse.json({ error: 'Could not reset recipe' }, { status: 500 });
  }
}

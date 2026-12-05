import { NextRequest, NextResponse } from 'next/server';
import { getRecipeDetailsByIds } from '@/lib/queries';
import { getProjectByShareToken, isRecipeAccessibleInProject } from '@/lib/share';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ token: string; recipeId: string }> },
) {
  try {
    const { token, recipeId } = await context.params;
    const numId = Number(recipeId);
    if (!Number.isInteger(numId) || numId <= 0) {
      return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
    }

    const proj = await getProjectByShareToken(token);
    if (!proj) {
      return NextResponse.json({ error: 'Shared project not found' }, { status: 404 });
    }

    const allowed = await isRecipeAccessibleInProject(proj.id, numId);
    if (!allowed) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    const [recipe] = await getRecipeDetailsByIds([numId], {
      stripPrivate: true,
      projectId: proj.id,
    });
    if (!recipe) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    return NextResponse.json({ recipe });
  } catch (err) {
    console.error('GET /api/share/[token]/recipes/[recipeId] error:', err);
    return NextResponse.json({ error: 'Failed to load recipe' }, { status: 500 });
  }
}

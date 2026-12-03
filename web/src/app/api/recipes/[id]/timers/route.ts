import { NextRequest, NextResponse } from 'next/server';
import { getRecipeDetail } from '@/lib/queries';
import { ensureRecipeStepTimers } from '@/lib/recipeTimers';

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
    }

    const recipe = await getRecipeDetail(numId);
    if (!recipe) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    const { stepTimers, cached } = await ensureRecipeStepTimers(recipe);
    return NextResponse.json({ stepTimers, cached });
  } catch (err) {
    console.error('POST /api/recipes/[id]/timers error:', err);
    return NextResponse.json({ stepTimers: [], error: 'Timer extraction failed' }, { status: 500 });
  }
}

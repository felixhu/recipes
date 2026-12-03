import { NextRequest, NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getRecipeDetail } from '@/lib/queries';

export async function GET(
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
    return NextResponse.json({ recipe });
  } catch (err) {
    console.error('GET /api/recipes/[id] error:', err);
    return NextResponse.json({ error: 'Failed to load recipe' }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
    }
    const body = await req.json();
    const sql = getSql();

    if ('rating' in body) {
      const r = body.rating === null ? null : Number(body.rating);
      if (r !== null && (!Number.isInteger(r) || r < 1 || r > 5)) {
        return NextResponse.json({ error: 'Rating must be 1..5 or null' }, { status: 400 });
      }
      await sql`UPDATE recipes SET rating = ${r}, updated_at = NOW() WHERE id = ${numId}`;
    }

    if (body.markCooked === true) {
      await sql`
        UPDATE recipes
        SET times_cooked = times_cooked + 1, last_cooked_at = NOW(), updated_at = NOW()
        WHERE id = ${numId}
      `;
    }

    const recipe = await getRecipeDetail(numId);
    return NextResponse.json({ recipe });
  } catch (err) {
    console.error('PATCH /api/recipes/[id] error:', err);
    return NextResponse.json({ error: 'Failed to update recipe' }, { status: 500 });
  }
}

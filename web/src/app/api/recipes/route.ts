import { NextRequest, NextResponse } from 'next/server';
import { getRecipeDetailsByIds } from '@/lib/queries';

export async function GET(req: NextRequest) {
  try {
    const raw = req.nextUrl.searchParams.get('ids') || '';
    const ids = Array.from(
      new Set(
        raw
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ).slice(0, 24);

    if (ids.length === 0) {
      return NextResponse.json({ recipes: [] });
    }

    const projectId = req.nextUrl.searchParams.get('projectId') || undefined;
    const recipes = await getRecipeDetailsByIds(ids, { projectId });
    return NextResponse.json({ recipes });
  } catch (err) {
    console.error('GET /api/recipes error:', err);
    return NextResponse.json({ error: 'Failed to load recipes' }, { status: 500 });
  }
}

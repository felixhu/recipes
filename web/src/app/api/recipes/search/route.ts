import { NextRequest, NextResponse } from 'next/server';
import { searchRecipes } from '@/lib/queries';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const q = (searchParams.get('q') || '').trim();
    const filter = searchParams.get('filter') || '';
    const limit = Number(searchParams.get('limit') || '20');

    const recipes = await searchRecipes({
      query: q,
      useSemantic: false,
      untriedOnly: filter === 'untried',
      minRating: filter === 'favorites' ? 4 : undefined,
      limit: Number.isFinite(limit) ? limit : 20,
    });

    return NextResponse.json({ recipes });
  } catch (err) {
    console.error('GET /api/recipes/search error:', err);
    return NextResponse.json({ error: 'Search failed' }, { status: 500 });
  }
}

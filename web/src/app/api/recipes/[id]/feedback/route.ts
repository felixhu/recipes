import { NextRequest, NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getRecipeDetail } from '@/lib/queries';

const VALID_KINDS = new Set(['note', 'tweak', 'review', 'log']);

export async function POST(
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
    const comment = typeof body?.comment === 'string' ? body.comment.trim() : '';
    if (!comment) {
      return NextResponse.json({ error: 'Comment cannot be empty' }, { status: 400 });
    }
    const kind = VALID_KINDS.has(body?.kind) ? body.kind : 'note';
    const sql = getSql();

    await sql`
      INSERT INTO recipe_feedback (recipe_id, kind, comment)
      VALUES (${numId}, ${kind}, ${comment.slice(0, 2000)})
    `;
    await sql`SELECT refresh_recipe_search_vector(${numId})`;

    const projectId =
      typeof body?.projectId === 'string' && body.projectId.trim()
        ? body.projectId.trim()
        : undefined;
    const recipe = await getRecipeDetail(numId, { projectId });
    return NextResponse.json({ recipe }, { status: 201 });
  } catch (err) {
    console.error('POST /api/recipes/[id]/feedback error:', err);
    return NextResponse.json({ error: 'Failed to save note' }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const numId = Number(id);
    const feedbackId = Number(req.nextUrl.searchParams.get('feedbackId'));
    if (!Number.isInteger(numId) || !Number.isInteger(feedbackId)) {
      return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    }
    const sql = getSql();
    await sql`
      DELETE FROM recipe_feedback
      WHERE id = ${feedbackId} AND recipe_id = ${numId}
    `;
    await sql`SELECT refresh_recipe_search_vector(${numId})`;

    const projectId = req.nextUrl.searchParams.get('projectId') || undefined;
    const recipe = await getRecipeDetail(numId, { projectId });
    return NextResponse.json({ recipe });
  } catch (err) {
    console.error('DELETE /api/recipes/[id]/feedback error:', err);
    return NextResponse.json({ error: 'Failed to delete note' }, { status: 500 });
  }
}

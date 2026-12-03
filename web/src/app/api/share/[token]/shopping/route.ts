import { NextRequest, NextResponse } from 'next/server';
import { getProjectByShareToken } from '@/lib/share';
import { applyShoppingAction, buildShoppingPayload } from '@/lib/shopping';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const proj = await getProjectByShareToken(token);
    if (!proj) {
      return NextResponse.json({ error: 'Shared project not found' }, { status: 404 });
    }
    const payload = await buildShoppingPayload(proj);
    return NextResponse.json(payload);
  } catch (err) {
    console.error('GET /api/share/[token]/shopping error:', err);
    return NextResponse.json({ error: 'Failed to load shopping list' }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const proj = await getProjectByShareToken(token);
    if (!proj) {
      return NextResponse.json({ error: 'Shared project not found' }, { status: 404 });
    }
    const body = (await req.json()) as Record<string, unknown>;
    const result = await applyShoppingAction(proj.id, body);
    return NextResponse.json(result.json, { status: result.status });
  } catch (err) {
    console.error('POST /api/share/[token]/shopping error:', err);
    return NextResponse.json({ error: 'Shopping update failed' }, { status: 500 });
  }
}

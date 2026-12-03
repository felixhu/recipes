import { NextRequest, NextResponse } from 'next/server';
import { buildCookPayload, toggleCookStepDone } from '@/lib/cook';
import { getSql } from '@/lib/db';
import { getProjectByShareToken } from '@/lib/share';

export const maxDuration = 60;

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
    const payload = await buildCookPayload(proj, false);
    return NextResponse.json({ ...payload, recipes: proj.recipes });
  } catch (err) {
    console.error('GET /api/share/[token]/cook error:', err);
    return NextResponse.json({ error: 'Failed to load timesheet' }, { status: 500 });
  }
}

export async function PATCH(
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

    if (typeof body.startHour === 'number' && typeof body.startMin === 'number') {
      const h = ((Math.floor(body.startHour) % 24) + 24) % 24;
      const m = ((Math.floor(body.startMin) % 60) + 60) % 60;
      const sql = getSql();
      await sql`
        UPDATE projects SET start_hour = ${h}, start_min = ${m}, updated_at = NOW()
        WHERE id = ${proj.id}
      `;
      return NextResponse.json({ startHour: h, startMin: m });
    }

    if (typeof body.stepId === 'string' && body.stepId) {
      const doneStepIds = await toggleCookStepDone(proj.id, body.stepId, Boolean(body.done));
      return NextResponse.json({ doneStepIds });
    }

    return NextResponse.json({ error: 'Invalid cook update' }, { status: 400 });
  } catch (err) {
    console.error('PATCH /api/share/[token]/cook error:', err);
    return NextResponse.json({ error: 'Failed to update cook state' }, { status: 500 });
  }
}

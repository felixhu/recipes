import { NextRequest, NextResponse } from 'next/server';
import { listProjects } from '@/lib/queries';
import { applyShoppingAction, buildShoppingPayload } from '@/lib/shopping';

export async function GET(req: NextRequest) {
  try {
    const requestedId = req.nextUrl.searchParams.get('projectId');
    const projects = await listProjects();
    const proj =
      (requestedId ? projects.find((p) => p.id === requestedId) : null) ||
      projects.find((p) => p.isActive) ||
      projects[0];

    if (!proj) {
      return NextResponse.json({ error: 'No project found' }, { status: 404 });
    }

    const payload = await buildShoppingPayload(proj);
    return NextResponse.json(payload);
  } catch (err) {
    console.error('GET /api/shopping error:', err);
    return NextResponse.json({ error: 'Failed to load shopping list' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    let projectId = typeof body.projectId === 'string' ? body.projectId : '';

    // For toggle_custom / delete_custom from legacy callers that didn't send projectId,
    // fall back to active project if needed, or handle directly in route.
    if (!projectId && (body.action === 'toggle_custom' || body.action === 'delete_custom')) {
      const projects = await listProjects();
      const active = projects.find((p) => p.isActive) || projects[0];
      if (active) projectId = active.id;
    }

    const result = await applyShoppingAction(projectId, body);
    return NextResponse.json(result.json, { status: result.status });
  } catch (err) {
    console.error('POST /api/shopping error:', err);
    return NextResponse.json({ error: 'Shopping update failed' }, { status: 500 });
  }
}

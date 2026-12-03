import { NextRequest, NextResponse } from 'next/server';
import { buildCookPayload, toggleCookStepDone } from '@/lib/cook';
import { listProjects } from '@/lib/queries';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const requestedId = req.nextUrl.searchParams.get('projectId');
    const force = req.nextUrl.searchParams.get('force') === '1';

    const projects = await listProjects();
    const proj =
      (requestedId ? projects.find((p) => p.id === requestedId) : null) ||
      projects.find((p) => p.isActive) ||
      projects[0];

    if (!proj) {
      return NextResponse.json({ error: 'No project found' }, { status: 404 });
    }

    const payload = await buildCookPayload(proj, force);
    return NextResponse.json({ ...payload, recipes: proj.recipes });
  } catch (err) {
    console.error('GET /api/cook/timesheet error:', err);
    return NextResponse.json({ error: 'Failed to build timesheet' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json();
    const { projectId, stepId, done } = body;
    if (!projectId || !stepId) {
      return NextResponse.json({ error: 'Missing projectId or stepId' }, { status: 400 });
    }
    const doneStepIds = await toggleCookStepDone(String(projectId), String(stepId), Boolean(done));
    return NextResponse.json({ doneStepIds });
  } catch (err) {
    console.error('PATCH /api/cook/timesheet error:', err);
    return NextResponse.json({ error: 'Failed to update step state' }, { status: 500 });
  }
}

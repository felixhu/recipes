import { NextRequest, NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { listProjects } from '@/lib/queries';

export async function GET() {
  try {
    const projects = await listProjects();
    return NextResponse.json({ projects });
  } catch (err) {
    console.error('GET /api/projects error:', err);
    return NextResponse.json({ error: 'Failed to load projects' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 120)
        : 'New project';
    const makeActive = Boolean(body?.isActive);
    const id = `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const sql = getSql();

    if (makeActive) {
      await sql`UPDATE projects SET is_active = FALSE WHERE is_active = TRUE`;
    }

    await sql`
      INSERT INTO projects (id, title, is_active, start_hour, start_min)
      VALUES (${id}, ${title}, ${makeActive}, 17, 0)
    `;

    const projects = await listProjects();
    const project = projects.find((p) => p.id === id);
    return NextResponse.json({ project, projects }, { status: 201 });
  } catch (err) {
    console.error('POST /api/projects error:', err);
    return NextResponse.json({ error: 'Failed to create project' }, { status: 500 });
  }
}

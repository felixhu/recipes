import { NextRequest, NextResponse, after } from 'next/server';
import { warmCookTimesheet } from '@/lib/cook';
import { getSql } from '@/lib/db';
import { listProjects } from '@/lib/queries';
import { ensureShareTokenColumn, generateShareToken } from '@/lib/share';

export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => ({}));
    const rotate = Boolean(body?.rotate);

    await ensureShareTokenColumn();
    const sql = getSql();

    const rows = (await sql`
      SELECT id, share_token FROM projects WHERE id = ${id} LIMIT 1
    `) as Record<string, unknown>[];

    const existing = rows[0];
    if (!existing) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    let shareToken = existing.share_token ? String(existing.share_token) : null;
    if (!shareToken || rotate) {
      shareToken = generateShareToken();
      await sql`
        UPDATE projects
        SET share_token = ${shareToken}, updated_at = NOW()
        WHERE id = ${id}
      `;
    }

    const projects = await listProjects();
    const project = projects.find((p) => p.id === id) || null;
    if (project && project.recipeIds.length > 0) {
      after(() => warmCookTimesheet(project));
    }
    return NextResponse.json({ shareToken, project, projects });
  } catch (err) {
    console.error('POST /api/projects/[id]/share error:', err);
    return NextResponse.json({ error: 'Failed to create share link' }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    await ensureShareTokenColumn();
    const sql = getSql();

    const rows = (await sql`
      SELECT id FROM projects WHERE id = ${id} LIMIT 1
    `) as Record<string, unknown>[];

    if (!rows[0]) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    }

    await sql`
      UPDATE projects
      SET share_token = NULL, updated_at = NOW()
      WHERE id = ${id}
    `;

    const projects = await listProjects();
    const project = projects.find((p) => p.id === id) || null;
    return NextResponse.json({ shareToken: null, project, projects });
  } catch (err) {
    console.error('DELETE /api/projects/[id]/share error:', err);
    return NextResponse.json({ error: 'Failed to revoke share link' }, { status: 500 });
  }
}

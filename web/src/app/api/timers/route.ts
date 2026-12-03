import { NextRequest, NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import type { KitchenTimer } from '@/lib/types';

function mapTimer(r: Record<string, unknown>): KitchenTimer {
  return {
    id: String(r.id),
    label: String(r.label),
    recipeId: r.recipe_id != null ? Number(r.recipe_id) : null,
    stepIdx: r.step_idx != null ? Number(r.step_idx) : null,
    totalSec: Number(r.total_sec),
    endsAt: r.ends_at ? new Date(String(r.ends_at)).toISOString() : null,
    pausedRemainingSec:
      r.paused_remaining_sec != null ? Number(r.paused_remaining_sec) : null,
    status: (r.status as KitchenTimer['status']) || 'running',
  };
}

async function fetchTimers(): Promise<KitchenTimer[]> {
  const sql = getSql();
  await sql`
    UPDATE active_timers
    SET status = 'done', paused_remaining_sec = 0, updated_at = NOW()
    WHERE status = 'running' AND ends_at IS NOT NULL AND ends_at <= NOW()
  `;
  const rows = (await sql`
    SELECT id, label, recipe_id, step_idx, total_sec, ends_at, paused_remaining_sec, status
    FROM active_timers
    ORDER BY
      CASE status WHEN 'done' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,
      ends_at ASC NULLS LAST,
      created_at DESC
  `) as Record<string, unknown>[];
  return rows.map(mapTimer);
}

export async function GET() {
  try {
    const timers = await fetchTimers();
    return NextResponse.json({ timers });
  } catch (err) {
    console.error('GET /api/timers error:', err);
    return NextResponse.json({ error: 'Failed to load timers' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const label = typeof body?.label === 'string' && body.label.trim()
      ? body.label.trim().slice(0, 80)
      : 'Timer';
    const sec = Math.max(10, Math.round(Number(body?.sec) || 300));
    const recipeId = typeof body?.recipeId === 'number' ? body.recipeId : null;
    const stepIdx = typeof body?.stepIdx === 'number' ? body.stepIdx : null;

    const sql = getSql();
    // If an active/paused timer with the same label exists, resume it
    const existing = (await sql`
      SELECT id, status, paused_remaining_sec
      FROM active_timers
      WHERE label = ${label} AND status <> 'done'
      LIMIT 1
    `) as Record<string, unknown>[];

    if (existing[0]) {
      const ex = existing[0];
      if (ex.status === 'paused') {
        const rem = Math.max(1, Number(ex.paused_remaining_sec || sec));
        const endsAt = new Date(Date.now() + rem * 1000).toISOString();
        await sql`
          UPDATE active_timers
          SET status = 'running', ends_at = ${endsAt}::timestamptz, paused_remaining_sec = NULL, updated_at = NOW()
          WHERE id = ${String(ex.id)}
        `;
      }
      const timers = await fetchTimers();
      return NextResponse.json({ timers, reused: true });
    }

    const id = `tmr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const endsAt = new Date(Date.now() + sec * 1000).toISOString();
    await sql`
      INSERT INTO active_timers (id, label, recipe_id, step_idx, total_sec, ends_at, paused_remaining_sec, status)
      VALUES (${id}, ${label}, ${recipeId}, ${stepIdx}, ${sec}, ${endsAt}::timestamptz, NULL, 'running')
    `;

    const timers = await fetchTimers();
    return NextResponse.json({ timers, id }, { status: 201 });
  } catch (err) {
    console.error('POST /api/timers error:', err);
    return NextResponse.json({ error: 'Failed to start timer' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json();
    const id = typeof body?.id === 'string' ? body.id : '';
    const action = typeof body?.action === 'string' ? body.action : '';
    if (!id || !action) {
      return NextResponse.json({ error: 'Missing id or action' }, { status: 400 });
    }

    const sql = getSql();
    const rows = (await sql`
      SELECT id, total_sec, ends_at, paused_remaining_sec, status
      FROM active_timers
      WHERE id = ${id}
      LIMIT 1
    `) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) {
      const timers = await fetchTimers();
      return NextResponse.json({ timers });
    }

    if (action === 'toggle') {
      if (row.status === 'running') {
        const endsMs = row.ends_at ? new Date(String(row.ends_at)).getTime() : Date.now();
        const rem = Math.max(0, Math.ceil((endsMs - Date.now()) / 1000));
        await sql`
          UPDATE active_timers
          SET status = 'paused', paused_remaining_sec = ${rem}, ends_at = NULL, updated_at = NOW()
          WHERE id = ${id}
        `;
      } else if (row.status === 'paused') {
        const rem = Math.max(1, Number(row.paused_remaining_sec || 60));
        const endsAt = new Date(Date.now() + rem * 1000).toISOString();
        await sql`
          UPDATE active_timers
          SET status = 'running', ends_at = ${endsAt}::timestamptz, paused_remaining_sec = NULL, updated_at = NOW()
          WHERE id = ${id}
        `;
      }
    } else if (action === 'add_minutes') {
      const addSec = Math.max(60, Math.round(Number(body?.minutes || 1) * 60));
      const newTotal = Number(row.total_sec) + addSec;
      let baseRem = 0;
      if (row.status === 'running' && row.ends_at) {
        baseRem = Math.max(0, Math.ceil((new Date(String(row.ends_at)).getTime() - Date.now()) / 1000));
      } else if (row.status === 'paused') {
        baseRem = Math.max(0, Number(row.paused_remaining_sec || 0));
      }
      const nextRem = baseRem + addSec;
      const endsAt = new Date(Date.now() + nextRem * 1000).toISOString();
      await sql`
        UPDATE active_timers
        SET
          status = 'running',
          total_sec = ${newTotal},
          ends_at = ${endsAt}::timestamptz,
          paused_remaining_sec = NULL,
          updated_at = NOW()
        WHERE id = ${id}
      `;
    } else if (action === 'mark_done') {
      await sql`
        UPDATE active_timers
        SET status = 'done', paused_remaining_sec = 0, updated_at = NOW()
        WHERE id = ${id}
      `;
    }

    const timers = await fetchTimers();
    return NextResponse.json({ timers });
  } catch (err) {
    console.error('PATCH /api/timers error:', err);
    return NextResponse.json({ error: 'Failed to update timer' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = req.nextUrl.searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 });
    const sql = getSql();
    await sql`DELETE FROM active_timers WHERE id = ${id}`;
    const timers = await fetchTimers();
    return NextResponse.json({ timers });
  } catch (err) {
    console.error('DELETE /api/timers error:', err);
    return NextResponse.json({ error: 'Failed to delete timer' }, { status: 500 });
  }
}

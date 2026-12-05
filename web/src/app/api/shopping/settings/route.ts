import { NextRequest, NextResponse } from 'next/server';
import {
  getInstacartConfig,
  loadShoppingSettings,
  saveShoppingSettings,
  sanitizeShoppingSettings,
} from '@/lib/instacart';

export async function GET() {
  try {
    const settings = await loadShoppingSettings();
    const cfg = getInstacartConfig();
    return NextResponse.json({
      settings,
      instacart: {
        configured: cfg.configured,
        env: cfg.env,
      },
    });
  } catch (err) {
    console.error('GET /api/shopping/settings error:', err);
    return NextResponse.json({ error: 'Failed to load shopping settings' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json()) as { settings?: unknown };
    const clean = sanitizeShoppingSettings(body.settings ?? body);
    const saved = await saveShoppingSettings(clean);
    const cfg = getInstacartConfig();
    return NextResponse.json({
      settings: saved,
      instacart: {
        configured: cfg.configured,
        env: cfg.env,
      },
    });
  } catch (err) {
    console.error('PUT /api/shopping/settings error:', err);
    return NextResponse.json({ error: 'Failed to save shopping settings' }, { status: 500 });
  }
}

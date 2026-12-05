import { NextRequest, NextResponse } from 'next/server';
import {
  buildAgentHandoffPrompt,
  buildPlainShoppingList,
  createInstacartShoppingListLink,
  fetchNearbyRetailers,
  getInstacartConfig,
  loadShoppingSettings,
  matchStoreToRetailer,
} from '@/lib/instacart';
import type { PlannedCartItem } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      projectTitle?: string;
      storeName?: string;
      retailerKey?: string;
      postalCode?: string;
      preferOrganic?: boolean;
      items?: PlannedCartItem[];
    };

    const items = Array.isArray(body.items)
      ? body.items.filter((it) => it && typeof it.name === 'string' && it.name.trim())
      : [];
    if (items.length === 0) {
      return NextResponse.json({ error: 'No items in cart' }, { status: 400 });
    }

    const settings = await loadShoppingSettings();
    const projectTitle = (body.projectTitle || 'Shopping List').trim();
    const storeName = (body.storeName || 'Instacart').trim();
    const postalCode = (body.postalCode || settings.postalCode).trim();
    const preferOrganic =
      typeof body.preferOrganic === 'boolean'
        ? body.preferOrganic
        : settings.preferOrganic;

    const prompt = buildAgentHandoffPrompt({
      projectTitle,
      storeName,
      postalCode,
      items,
      preferOrganic,
    });
    const plainList = buildPlainShoppingList(items);

    const cfg = getInstacartConfig();
    if (!cfg.configured) {
      return NextResponse.json({
        mode: 'agent_handoff',
        storeName,
        itemCount: items.length,
        prompt,
        plainList,
        instacartHomeUrl: 'https://www.instacart.com/store',
        note: 'Add INSTACART_API_KEY to .env.local to generate direct 1-click Instacart cart links via the Instacart Developer Platform.',
      });
    }

    let resolvedRetailerKey = body.retailerKey?.trim() || undefined;
    if (!resolvedRetailerKey && storeName) {
      try {
        const retailers = await fetchNearbyRetailers(postalCode, settings.countryCode);
        const matched = matchStoreToRetailer(storeName, retailers);
        if (matched) resolvedRetailerKey = matched.retailer_key;
      } catch (e) {
        console.warn('Retailer lookup failed, continuing without retailer_key:', e);
      }
    }

    const origin = req.nextUrl.origin;
    const { url, env } = await createInstacartShoppingListLink({
      title: `${projectTitle} · ${storeName}`,
      items,
      retailerKey: resolvedRetailerKey,
      linkbackUrl: origin.startsWith('http') ? origin : undefined,
      instructions: preferOrganic
        ? ['Organic preferred where available.']
        : undefined,
    });

    return NextResponse.json({
      mode: 'idp',
      env,
      url,
      storeName,
      retailerKey: resolvedRetailerKey || null,
      itemCount: items.length,
      prompt,
      plainList,
    });
  } catch (err) {
    console.error('POST /api/instacart/cart error:', err);
    const msg = err instanceof Error ? err.message : 'Failed to create Instacart cart';
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}

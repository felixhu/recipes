import { NextRequest, NextResponse } from 'next/server';
import {
  fetchNearbyRetailers,
  getInstacartConfig,
  loadShoppingSettings,
  matchStoreToRetailer,
  saveShoppingSettings,
} from '@/lib/instacart';

export async function GET(req: NextRequest) {
  try {
    const cfg = getInstacartConfig();
    if (!cfg.configured) {
      return NextResponse.json(
        {
          configured: false,
          error:
            'INSTACART_API_KEY is not configured yet. Add it to .env.local to sync live Instacart retailers for your ZIP.',
        },
        { status: 400 },
      );
    }

    const settings = await loadShoppingSettings();
    const postalCode =
      req.nextUrl.searchParams.get('postalCode')?.trim() || settings.postalCode;
    const countryCode =
      req.nextUrl.searchParams.get('countryCode') === 'CA' ? 'CA' : settings.countryCode;
    const autoSync = req.nextUrl.searchParams.get('sync') === '1';

    const retailers = await fetchNearbyRetailers(postalCode, countryCode);

    const matched = settings.stores.map((store) => {
      const hit = matchStoreToRetailer(store.name, retailers);
      return {
        ...store,
        retailerKey: hit?.retailer_key ?? store.retailerKey,
        onInstacart: hit ? true : false,
      };
    });

    let updatedSettings = settings;
    if (autoSync) {
      updatedSettings = await saveShoppingSettings({
        ...settings,
        postalCode,
        countryCode,
        stores: matched,
      });
    }

    return NextResponse.json({
      configured: true,
      env: cfg.env,
      postalCode,
      retailersCount: retailers.length,
      retailers: retailers.slice(0, 60),
      settings: updatedSettings,
      matches: matched.map((s) => ({
        storeId: s.id,
        storeName: s.name,
        onInstacart: s.onInstacart,
        retailerKey: s.retailerKey || null,
      })),
    });
  } catch (err) {
    console.error('GET /api/instacart/retailers error:', err);
    const msg = err instanceof Error ? err.message : 'Failed to fetch Instacart retailers';
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}

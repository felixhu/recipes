import { NextRequest, NextResponse } from 'next/server';
import {
  loadShoppingSettings,
  parseQtyForInstacart,
  sanitizeShoppingSettings,
} from '@/lib/instacart';
import { extractJsonObject, getFastModel, openRouterComplete } from '@/lib/openrouter';
import type {
  CartPlanResponse,
  PlannedCart,
  PlannedCartItem,
  ShoppingSettings,
  VettedStore,
} from '@/lib/types';

interface InputItem {
  key: string;
  name: string;
  displayQty: string;
  aisle: string;
  isStaple: boolean;
  preferredBrand: string | null;
}

const NON_ORGANIC_RE =
  /\b(salt|kosher salt|sea salt|flaky salt|water|ice|baking soda|baking powder|yeast|cream of tartar|msg|vinegar)\b/i;

const ASIAN_SPECIALTY_RE =
  /\b(shaoxing|doubanjiang|gochujang|gochugaru|miso|mirin|dashi|kombu|bonito|katsuobushi|bok choy|gai lan|choy sum|napa cabbage|daikon|shiitake|enoki|king oyster|oyster sauce|hoisin|black vinegar|chinkiang|fish sauce|tamarind|lemongrass|galangal|kaffir|makrut|sichuan peppercorn|star anise|five[- ]spice|rice cake|tteok|udon|ramen|soba|glass noodle|vermicelli|wonton|dumpling wrapper|silken tofu|firm tofu|fermented black bean|chili crisp|lao gan ma|sesame paste|shiso|yuzu|ponzu|sake|nori|wakame)\b/i;

const ITALIAN_SPECIALTY_RE =
  /\b(guanciale|pancetta|nduja|prosciutto di parma|burrata|stracciatella|taleggio|fontina|pecorino romano|parmigiano[- ]reggiano|mascarpone|ricotta salata|san marzano|00 flour|tipo 00|semolina|carnaroli|vialone nano|calabrian chili|colatura|bottarga|bucatini|paccheri|tajarin|agnolotti|mortadella|bresaola)\b/i;

function matchBrandPreferences(
  item: InputItem,
  settings: ShoppingSettings,
): string[] {
  const brands: string[] = [];
  if (item.preferredBrand) {
    for (const part of item.preferredBrand.split(/\s+or\s+|,/i)) {
      const clean = part.trim();
      if (clean && !brands.includes(clean)) brands.push(clean);
    }
  }

  const haystack = `${item.aisle} ${item.name}`.toLowerCase();
  for (const bp of settings.brandPreferences) {
    const cat = bp.category.toLowerCase();
    const isDairy =
      cat.includes('dairy') &&
      (item.aisle.toLowerCase().includes('dairy') ||
        /\b(milk|yogurt|skyr|butter|cream|half[- ]and[- ]half|kefir|sour cream|cottage cheese|buttermilk)\b/i.test(
          item.name,
        ));
    const directMatch =
      cat.length >= 3 &&
      (haystack.includes(cat) ||
        cat
          .split(/[&,/]+/)
          .map((t) => t.trim())
          .some((t) => t.length >= 3 && haystack.includes(t)));

    if (isDairy || directMatch) {
      // Narrow yogurt vs milk when both Siggi's & Horizon are in the same dairy rule
      const lowerName = item.name.toLowerCase();
      for (const b of bp.brands) {
        const lb = b.toLowerCase();
        if (lb.includes('siggi') && !/\b(yogurt|skyr|kefir)\b/.test(lowerName)) {
          continue;
        }
        if (
          lb.includes('horizon') &&
          /\b(yogurt|skyr)\b/.test(lowerName) &&
          bp.brands.some((other) => other.toLowerCase().includes('siggi'))
        ) {
          continue;
        }
        if (!brands.includes(b)) brands.push(b);
      }
    }
  }
  return brands;
}

function buildDeterministicFallback(
  items: InputItem[],
  settings: ShoppingSettings,
  eligibleStores: VettedStore[],
): CartPlanResponse {
  const primary =
    eligibleStores.find((s) => s.distance === 'local' && s.priceTier === 'value') ||
    eligibleStores.find((s) => s.distance === 'local') ||
    eligibleStores[0];

  const asianStore = eligibleStores.find((s) =>
    /99\s*ranch|hmart|h\s*mart|asian/i.test(`${s.name} ${s.specialty}`),
  );
  const italianStore = eligibleStores.find((s) =>
    /eataly|italian/i.test(`${s.name} ${s.specialty}`),
  );

  const buckets = new Map<string, { store: VettedStore; items: PlannedCartItem[] }>();
  const put = (store: VettedStore, pi: PlannedCartItem) => {
    const existing = buckets.get(store.id);
    if (existing) existing.items.push(pi);
    else buckets.set(store.id, { store, items: [pi] });
  };

  for (const item of items) {
    const parsed = parseQtyForInstacart(item.displayQty);
    const organic = settings.preferOrganic && !NON_ORGANIC_RE.test(item.name);
    const brands = matchBrandPreferences(item, settings);

    let target = primary;
    if (asianStore && ASIAN_SPECIALTY_RE.test(item.name)) {
      target = asianStore;
    } else if (
      italianStore &&
      settings.splitPolicy === 'best_store' &&
      ITALIAN_SPECIALTY_RE.test(item.name)
    ) {
      target = italianStore;
    }

    put(target, {
      key: item.key,
      name: item.name,
      displayQty: item.displayQty,
      quantity: parsed.quantity,
      unit: parsed.unit,
      aisle: item.aisle,
      organic,
      brands,
    });
  }

  const carts: PlannedCart[] = Array.from(buckets.values()).map(({ store, items: list }) => ({
    storeId: store.id,
    storeName: store.name,
    retailerKey: store.retailerKey,
    onInstacart: store.onInstacart,
    distance: store.distance,
    priceTier: store.priceTier,
    rationale:
      store.id === primary.id
        ? `Primary local store (${store.priceTier} tier)`
        : store.specialty || 'Specialty items',
    items: list,
  }));

  return {
    summary:
      carts.length === 1
        ? `Consolidated all ${items.length} items into ${carts[0].storeName} to avoid extra delivery fees.`
        : `Split across ${carts.length} stores (${carts.map((c) => c.storeName).join(' + ')}) for specialty coverage.`,
    carts,
    fallback: true,
  };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      projectTitle?: string;
      items?: InputItem[];
      settings?: unknown;
      splitPolicy?: 'minimize_fees' | 'best_store';
    };

    const items = Array.isArray(body.items)
      ? body.items.filter((it) => it && typeof it.key === 'string' && typeof it.name === 'string')
      : [];

    if (items.length === 0) {
      return NextResponse.json({ error: 'Select at least one item first.' }, { status: 400 });
    }

    const baseSettings = body.settings
      ? sanitizeShoppingSettings(body.settings)
      : await loadShoppingSettings();
    const settings: ShoppingSettings = {
      ...baseSettings,
      splitPolicy: body.splitPolicy || baseSettings.splitPolicy,
    };

    const eligibleStores = settings.allowNonInstacartBucket
      ? settings.stores
      : settings.stores.filter((s) => s.onInstacart);

    if (eligibleStores.length === 0) {
      return NextResponse.json(
        { error: 'No eligible stores enabled in Shopping Settings.' },
        { status: 400 },
      );
    }

    // If OPENROUTER_API_KEY is missing, return deterministic routing cleanly
    if (!process.env.OPENROUTER_API_KEY) {
      return NextResponse.json(
        buildDeterministicFallback(items, settings, eligibleStores),
      );
    }

    const storeCatalogText = eligibleStores
      .map(
        (s) =>
          `- id="${s.id}" | name="${s.name}" | instacart=${s.onInstacart} | distance=${s.distance} | price=${s.priceTier} | specialty: ${s.specialty || 'general'}`,
      )
      .join('\n');

    const brandText =
      settings.brandPreferences.length > 0
        ? settings.brandPreferences
            .map(
              (b) =>
                `- ${b.category}: ${b.brands.join(', ')}${b.notes ? ` (${b.notes})` : ''}`,
            )
            .join('\n')
        : 'None configured.';

    const itemLines = items
      .map(
        (it) =>
          `- key="${it.key}" | qty="${it.displayQty || '1'}" | name="${it.name}" | aisle="${it.aisle}"${
            it.preferredBrand ? ` | recipePreferredBrand="${it.preferredBrand}"` : ''
          }`,
      )
      .join('\n');

    const splitGuidance =
      settings.splitPolicy === 'minimize_fees'
        ? 'MINIMIZE FEES: Strongly prefer consolidating into 1 local store (e.g., Sprouts for organic value or Draeger\'s/Bianchini\'s/Sigona\'s when high-end butcher/seafood/specialty dominates). Only create a 2nd cart at a far specialty store (like 99 Ranch Market or Eataly) if there are genuinely hard-to-find specialty ingredients that local stores won\'t carry well — never split just 1 common item.'
        : 'BEST STORE PER ITEM: Optimize each item for the best quality/price/specialty match among the vetted stores, splitting across 2-3 carts when meaningful (e.g. Sprouts for organic produce/staples, Draeger\'s for butcher/seafood/artisan cheese, 99 Ranch for Asian ingredients, Eataly for specialty Italian). Avoid silly 1-item carts for generic items.';

    const systemPrompt = `You are a Bay Area (ZIP ${settings.postalCode}) grocery cart planner for a home cook.
Given a selected shopping list, vetted stores, organic preferences, and preferred brands, assign EVERY item to exactly one vetted store cart.

Rules:
1. Only use store IDs from the provided VETTED STORES list.
2. ${splitGuidance}
3. Organic policy: preferOrganic=${settings.preferOrganic}. Notes: ${settings.organicNotes || 'none'}.
   When preferOrganic is true, set organic=true for produce, dairy, eggs, meats, poultry, grains, beans, nuts, and packaged foods where organic exists; set organic=false for mineral/inorganic basics like salt, water, baking soda, yeast, or specialty imported items (like fish sauce, guanciale, Parmigiano-Reggiano) where demanding organic hurts matching.
4. Brand matching: apply the user's preferred brands accurately (e.g. if Siggi's and Horizon Organic are listed under Dairy & Eggs, use ["Siggi's"] for yogurt/skyr and ["Horizon Organic"] for milk/cream/butter — do NOT attach Siggi's to butter or milk!). Also preserve any recipePreferredBrand on an item.
5. Keep every input item key exactly once across all carts. Do not drop or invent items.

Return strict JSON matching this exact shape:
{
  "summary": "1-2 sentence explanation of store choice & pricing/specialty reasoning",
  "carts": [
    {
      "storeId": "sprouts",
      "rationale": "Short reason for this store (e.g. Best value for organic produce & staples)",
      "items": [
        {
          "key": "exact input key",
          "organic": true,
          "brands": ["Horizon Organic"],
          "note": "optional short shopper tip or empty string"
        }
      ]
    }
  ]
}`;

    const userPrompt = `Project: ${body.projectTitle || 'Shopping List'}
ZIP: ${settings.postalCode}

VETTED STORES:
${storeCatalogText}

PREFERRED BRANDS:
${brandText}

SELECTED ITEMS (${items.length}):
${itemLines}`;

    try {
      const completion = await openRouterComplete({
        model: getFastModel(),
        temperature: 0.2,
        responseFormat: { type: 'json_object' },
        reasoning: { effort: 'low' },
        timeoutMs: 25_000,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      });

      const content = String(completion?.choices?.[0]?.message?.content || '');
      const parsed = extractJsonObject<{
        summary?: string;
        carts?: Array<{
          storeId?: string;
          rationale?: string;
          items?: Array<{
            key?: string;
            organic?: boolean;
            brands?: string[];
            note?: string;
          }>;
        }>;
      }>(content);

      const storeById = new Map(eligibleStores.map((s) => [s.id, s]));
      const inputByKey = new Map(items.map((it) => [it.key, it]));
      const seenKeys = new Set<string>();
      const plannedCarts: PlannedCart[] = [];

      for (const rawCart of parsed.carts || []) {
        const store = rawCart.storeId ? storeById.get(rawCart.storeId) : undefined;
        if (!store) continue;
        const cartItems: PlannedCartItem[] = [];
        for (const rawIt of rawCart.items || []) {
          if (!rawIt.key || seenKeys.has(rawIt.key)) continue;
          const src = inputByKey.get(rawIt.key);
          if (!src) continue;
          seenKeys.add(rawIt.key);
          const q = parseQtyForInstacart(src.displayQty);
          const brands = Array.isArray(rawIt.brands)
            ? rawIt.brands.map((b) => String(b).trim()).filter(Boolean).slice(0, 4)
            : [];
          cartItems.push({
            key: src.key,
            name: src.name,
            displayQty: src.displayQty,
            quantity: q.quantity,
            unit: q.unit,
            aisle: src.aisle,
            organic: Boolean(rawIt.organic),
            brands,
            note: rawIt.note ? String(rawIt.note).trim().slice(0, 120) : undefined,
          });
        }
        if (cartItems.length > 0) {
          plannedCarts.push({
            storeId: store.id,
            storeName: store.name,
            retailerKey: store.retailerKey,
            onInstacart: store.onInstacart,
            distance: store.distance,
            priceTier: store.priceTier,
            rationale: rawCart.rationale ? String(rawCart.rationale).trim() : store.specialty,
            items: cartItems,
          });
        }
      }

      // Catch any items the LLM omitted and place them into the primary cart
      const missing = items.filter((it) => !seenKeys.has(it.key));
      if (missing.length > 0) {
        let targetCart = plannedCarts[0];
        if (!targetCart) {
          const fallbackStore = eligibleStores[0];
          targetCart = {
            storeId: fallbackStore.id,
            storeName: fallbackStore.name,
            retailerKey: fallbackStore.retailerKey,
            onInstacart: fallbackStore.onInstacart,
            distance: fallbackStore.distance,
            priceTier: fallbackStore.priceTier,
            rationale: fallbackStore.specialty || 'Primary store',
            items: [],
          };
          plannedCarts.push(targetCart);
        }
        for (const src of missing) {
          const q = parseQtyForInstacart(src.displayQty);
          targetCart.items.push({
            key: src.key,
            name: src.name,
            displayQty: src.displayQty,
            quantity: q.quantity,
            unit: q.unit,
            aisle: src.aisle,
            organic: settings.preferOrganic && !NON_ORGANIC_RE.test(src.name),
            brands: matchBrandPreferences(src, settings),
          });
        }
      }

      if (plannedCarts.length === 0) {
        return NextResponse.json(
          buildDeterministicFallback(items, settings, eligibleStores),
        );
      }

      const response: CartPlanResponse = {
        summary:
          parsed.summary?.trim() ||
          `Planned ${plannedCarts.length} cart${plannedCarts.length === 1 ? '' : 's'} for ${items.length} items.`,
        carts: plannedCarts,
      };
      return NextResponse.json(response);
    } catch (llmErr) {
      console.error('OpenRouter cart plan failed, using deterministic fallback:', llmErr);
      return NextResponse.json(
        buildDeterministicFallback(items, settings, eligibleStores),
      );
    }
  } catch (err) {
    console.error('POST /api/instacart/plan error:', err);
    return NextResponse.json({ error: 'Failed to plan Instacart carts' }, { status: 500 });
  }
}

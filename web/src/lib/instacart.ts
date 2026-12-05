import { getSql } from '@/lib/db';
import type {
  BrandPreference,
  PlannedCartItem,
  ShoppingSettings,
  VettedStore,
} from '@/lib/types';

export const SETTINGS_PREF_KEY = 'shopping_instacart_settings';

export const DEFAULT_VETTED_STORES: VettedStore[] = [
  {
    id: 'draegers',
    name: "Draeger's Market",
    onInstacart: true,
    distance: 'local',
    priceTier: 'premium',
    specialty: 'Local Menlo Park full-service grocer, butcher, seafood, artisan cheese, specialty pantry',
  },
  {
    id: 'sprouts',
    name: 'Sprouts Farmers Market',
    onInstacart: true,
    distance: 'local',
    priceTier: 'value',
    specialty: 'Value organic produce, everyday organic groceries, bulk grains & pantry staples',
  },
  {
    id: 'sigonas',
    name: "Sigona's Farmers Market",
    onInstacart: true,
    distance: 'local',
    priceTier: 'mid',
    specialty: 'Peak-season local produce, nuts, dried fruit, specialty cheeses & pantry',
  },
  {
    id: 'bianchinis',
    name: "Bianchini's Market",
    onInstacart: true,
    distance: 'local',
    priceTier: 'mid',
    specialty: 'Neighborhood quality grocer, butcher counter, fresh produce, everyday items',
  },
  {
    id: 'eataly',
    name: 'Eataly',
    onInstacart: true,
    distance: 'far',
    priceTier: 'premium',
    specialty: 'Italian specialty (guanciale, Parmigiano/Pecorino, San Marzano, 00 flour, bronze-die pasta, cured meats)',
  },
  {
    id: '99ranch',
    name: '99 Ranch Market',
    onInstacart: true,
    distance: 'far',
    priceTier: 'value',
    specialty: 'Asian specialty (Chinese & East Asian produce, sauces, tofu, noodles, aromatics, specialty meats/seafood)',
  },
  {
    id: 'berkeley-bowl',
    name: 'Berkeley Bowl',
    onInstacart: false,
    distance: 'far',
    priceTier: 'mid',
    specialty: 'Rare & heirloom produce, hard-to-find specialty ingredients (in-person)',
  },
  {
    id: 'rainbow',
    name: 'Rainbow Grocery',
    onInstacart: false,
    distance: 'far',
    priceTier: 'mid',
    specialty: 'Organic bulk, spices, vegetarian pantry, specialty cheeses (in-person)',
  },
];

export const DEFAULT_BRAND_PREFERENCES: BrandPreference[] = [
  {
    id: 'bp-dairy',
    category: 'Dairy & Eggs',
    brands: ["Siggi's", 'Horizon Organic'],
    notes: "Siggi's for yogurt/skyr; Horizon Organic for milk, butter, cream",
  },
];

export const DEFAULT_SHOPPING_SETTINGS: ShoppingSettings = {
  postalCode: '94025',
  countryCode: 'US',
  agentHost: 'chatgpt',
  preferOrganic: true,
  organicNotes: 'Organic generally (produce, dairy, eggs, meats, pantry where available)',
  splitPolicy: 'minimize_fees',
  allowNonInstacartBucket: false,
  stores: DEFAULT_VETTED_STORES,
  brandPreferences: DEFAULT_BRAND_PREFERENCES,
};

export function sanitizeShoppingSettings(raw: unknown): ShoppingSettings {
  if (!raw || typeof raw !== 'object') return DEFAULT_SHOPPING_SETTINGS;
  const obj = raw as Partial<ShoppingSettings>;

  const postalCode =
    typeof obj.postalCode === 'string' && obj.postalCode.trim()
      ? obj.postalCode.trim().slice(0, 12)
      : DEFAULT_SHOPPING_SETTINGS.postalCode;

  const countryCode = obj.countryCode === 'CA' ? 'CA' : 'US';
  const agentHost: ShoppingSettings['agentHost'] =
    obj.agentHost === 'claude' || obj.agentHost === 'gemini' ? obj.agentHost : 'chatgpt';
  const preferOrganic =
    typeof obj.preferOrganic === 'boolean'
      ? obj.preferOrganic
      : DEFAULT_SHOPPING_SETTINGS.preferOrganic;
  const organicNotes =
    typeof obj.organicNotes === 'string'
      ? obj.organicNotes.slice(0, 300)
      : DEFAULT_SHOPPING_SETTINGS.organicNotes;
  const splitPolicy =
    obj.splitPolicy === 'best_store' ? 'best_store' : 'minimize_fees';
  const allowNonInstacartBucket = Boolean(obj.allowNonInstacartBucket);

  const stores: VettedStore[] = Array.isArray(obj.stores) && obj.stores.length > 0
    ? obj.stores
        .filter((s): s is VettedStore => Boolean(s && typeof s.name === 'string' && s.name.trim()))
        .map((s, idx) => ({
          id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `store-${idx}`,
          name: s.name.trim().slice(0, 80),
          retailerKey:
            typeof s.retailerKey === 'string' && s.retailerKey.trim()
              ? s.retailerKey.trim().slice(0, 80)
              : undefined,
          onInstacart: typeof s.onInstacart === 'boolean' ? s.onInstacart : true,
          distance: s.distance === 'far' ? 'far' : 'local',
          priceTier:
            s.priceTier === 'value' || s.priceTier === 'premium' ? s.priceTier : 'mid',
          specialty: typeof s.specialty === 'string' ? s.specialty.trim().slice(0, 240) : '',
        }))
    : DEFAULT_VETTED_STORES;

  const brandPreferences: BrandPreference[] = Array.isArray(obj.brandPreferences)
    ? obj.brandPreferences
        .filter(
          (b): b is BrandPreference =>
            Boolean(b && typeof b.category === 'string' && b.category.trim()),
        )
        .map((b, idx) => ({
          id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `bp-${idx}`,
          category: b.category.trim().slice(0, 80),
          brands: Array.isArray(b.brands)
            ? b.brands
                .map((x) => String(x).trim())
                .filter(Boolean)
                .slice(0, 12)
            : [],
          notes: typeof b.notes === 'string' ? b.notes.trim().slice(0, 200) : undefined,
        }))
    : DEFAULT_BRAND_PREFERENCES;

  return {
    postalCode,
    countryCode,
    agentHost,
    preferOrganic,
    organicNotes,
    splitPolicy,
    allowNonInstacartBucket,
    stores,
    brandPreferences,
  };
}

export async function loadShoppingSettings(): Promise<ShoppingSettings> {
  const sql = getSql();
  const rows = (await sql`
    SELECT value FROM user_preferences WHERE key = ${SETTINGS_PREF_KEY} LIMIT 1
  `) as Record<string, unknown>[];

  if (!rows.length || typeof rows[0].value !== 'string') {
    return DEFAULT_SHOPPING_SETTINGS;
  }
  try {
    return sanitizeShoppingSettings(JSON.parse(rows[0].value));
  } catch {
    return DEFAULT_SHOPPING_SETTINGS;
  }
}

export async function saveShoppingSettings(
  settings: ShoppingSettings,
): Promise<ShoppingSettings> {
  const clean = sanitizeShoppingSettings(settings);
  const sql = getSql();
  await sql`
    INSERT INTO user_preferences (key, value, updated_at)
    VALUES (${SETTINGS_PREF_KEY}, ${JSON.stringify(clean)}, NOW())
    ON CONFLICT (key)
    DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `;
  return clean;
}

export interface InstacartConfig {
  configured: boolean;
  env: 'production' | 'development';
  baseUrl: string;
  apiKey: string | null;
}

export function getInstacartConfig(): InstacartConfig {
  const apiKey = process.env.INSTACART_API_KEY?.trim() || null;
  const env: 'production' | 'development' =
    process.env.INSTACART_ENV?.trim().toLowerCase() === 'production'
      ? 'production'
      : 'development';
  const baseUrl =
    env === 'production'
      ? 'https://connect.instacart.com'
      : 'https://connect.dev.instacart.tools';

  return {
    configured: Boolean(apiKey),
    env,
    baseUrl,
    apiKey,
  };
}

export interface InstacartRetailer {
  retailer_key: string;
  name: string;
  retailer_logo_url?: string;
}

export async function fetchNearbyRetailers(
  postalCode: string,
  countryCode: 'US' | 'CA' = 'US',
): Promise<InstacartRetailer[]> {
  const cfg = getInstacartConfig();
  if (!cfg.apiKey) {
    throw new Error('INSTACART_API_KEY is not configured');
  }
  const url = `${cfg.baseUrl}/idp/v1/retailers?postal_code=${encodeURIComponent(
    postalCode,
  )}&country_code=${encodeURIComponent(countryCode)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Instacart retailers ${res.status}: ${body.slice(0, 240)}`);
  }
  const json = (await res.json()) as { retailers?: InstacartRetailer[] };
  return Array.isArray(json.retailers) ? json.retailers : [];
}

function normStoreName(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/\b(farmers?|market|grocery|supermarket|store)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function matchStoreToRetailer(
  storeName: string,
  retailers: InstacartRetailer[],
): InstacartRetailer | null {
  const target = normStoreName(storeName);
  if (!target) return null;

  // Exact normalized match first
  for (const r of retailers) {
    if (normStoreName(r.name) === target) return r;
  }
  // Substring / token overlap match
  const tokens = target.split(' ').filter((t) => t.length >= 2);
  for (const r of retailers) {
    const cand = normStoreName(r.name);
    if (cand.includes(target) || target.includes(cand)) return r;
    if (tokens.length > 0 && tokens.every((t) => cand.includes(t))) return r;
  }
  return null;
}

const INSTACART_UNIT_MAP: Record<string, string> = {
  tsp: 'teaspoon',
  teaspoon: 'teaspoon',
  teaspoons: 'teaspoon',
  tbsp: 'tablespoon',
  tablespoon: 'tablespoon',
  tablespoons: 'tablespoon',
  cup: 'cup',
  cups: 'cup',
  'fl oz': 'fluid_ounce',
  fl_oz: 'fluid_ounce',
  pint: 'pint',
  pints: 'pint',
  quart: 'quart',
  quarts: 'quart',
  gallon: 'gallon',
  gallons: 'gallon',
  ml: 'milliliter',
  l: 'liter',
  liter: 'liter',
  oz: 'ounce',
  ounce: 'ounce',
  ounces: 'ounce',
  lb: 'pound',
  lbs: 'pound',
  pound: 'pound',
  pounds: 'pound',
  g: 'gram',
  gram: 'gram',
  grams: 'gram',
  kg: 'kilogram',
  kilogram: 'kilogram',
  clove: 'each',
  cloves: 'each',
  bunch: 'bunch',
  bunches: 'bunch',
  can: 'can',
  cans: 'can',
  head: 'head',
  heads: 'head',
  package: 'package',
  packages: 'package',
  slice: 'each',
  slices: 'each',
  piece: 'each',
  pieces: 'each',
  stalk: 'each',
  stalks: 'each',
  sprig: 'bunch',
  sprigs: 'bunch',
  each: 'each',
};

function parseUnicodeNumber(str: string): number | null {
  const fracMap: Record<string, number> = {
    '⅛': 0.125,
    '¼': 0.25,
    '⅓': 1 / 3,
    '⅜': 0.375,
    '½': 0.5,
    '⅝': 0.625,
    '⅔': 2 / 3,
    '¾': 0.75,
    '⅞': 0.875,
  };
  let s = str.trim();
  if (!s) return null;
  let total = 0;
  let matched = false;
  for (const [sym, val] of Object.entries(fracMap)) {
    if (s.includes(sym)) {
      total += val;
      s = s.replace(sym, '').trim();
      matched = true;
    }
  }
  const slash = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (slash) {
    const den = Number(slash[2]);
    return den ? total + Number(slash[1]) / den : null;
  }
  const mixed = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const den = Number(mixed[3]);
    return den ? total + Number(mixed[1]) + Number(mixed[2]) / den : null;
  }
  if (s) {
    const n = Number(s);
    if (!Number.isFinite(n)) return matched ? total : null;
    return total + n;
  }
  return matched ? total : null;
}

export function parseQtyForInstacart(
  displayQty: string,
  explicitQty?: number | null,
  explicitUnit?: string | null,
): { quantity: number; unit: string } {
  if (explicitQty && explicitQty > 0) {
    const uKey = (explicitUnit || '').trim().toLowerCase();
    return {
      quantity: Math.round(explicitQty * 100) / 100,
      unit: INSTACART_UNIT_MAP[uKey] || 'each',
    };
  }
  const firstSegment = (displayQty || '').split('+')[0].trim();
  if (!firstSegment) return { quantity: 1, unit: 'each' };

  const m = firstSegment.match(/^([\d\s./⅛¼⅓⅜½⅝⅔¾⅞]+)\s*(.*)$/);
  if (!m) return { quantity: 1, unit: 'each' };

  const num = parseUnicodeNumber(m[1]);
  const rawUnit = m[2].trim().toLowerCase().replace(/\.$/, '');
  const mappedUnit = INSTACART_UNIT_MAP[rawUnit] || 'each';

  return {
    quantity: num && num > 0 ? Math.round(num * 100) / 100 : 1,
    unit: mappedUnit,
  };
}

export async function createInstacartShoppingListLink(params: {
  title: string;
  items: PlannedCartItem[];
  retailerKey?: string;
  linkbackUrl?: string;
  instructions?: string[];
}): Promise<{ url: string; env: 'production' | 'development' }> {
  const cfg = getInstacartConfig();
  if (!cfg.apiKey) {
    throw new Error('INSTACART_API_KEY is not configured');
  }

  const lineItems = params.items.map((item) => {
    const measurement = parseQtyForInstacart(
      item.displayQty,
      item.quantity,
      item.unit,
    );
    const displayParts = [
      item.displayQty,
      item.organic && !item.name.toLowerCase().includes('organic')
        ? 'organic'
        : '',
      item.name,
      item.brands.length > 0 ? `(${item.brands.join(' or ')})` : '',
    ].filter(Boolean);

    const filters: Record<string, string[]> = {};
    if (item.organic) {
      filters.health_filters = ['ORGANIC'];
    }
    if (item.brands.length > 0) {
      filters.brand_filters = item.brands;
    }

    return {
      name: item.organic && !item.name.toLowerCase().includes('organic')
        ? `organic ${item.name}`
        : item.name,
      display_text: displayParts.join(' '),
      line_item_measurements: [measurement],
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
    };
  });

  const payload = {
    title: params.title.slice(0, 120),
    link_type: 'shopping_list',
    expires_in: 30,
    ...(params.instructions?.length ? { instructions: params.instructions } : {}),
    line_items: lineItems,
    landing_page_configuration: {
      ...(params.linkbackUrl ? { partner_linkback_url: params.linkbackUrl } : {}),
      enable_pantry_items: false,
    },
  };

  const res = await fetch(`${cfg.baseUrl}/idp/v1/products/products_link`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Instacart products_link ${res.status}: ${body.slice(0, 300)}`);
  }

  const json = (await res.json()) as { products_link_url?: string };
  if (!json.products_link_url) {
    throw new Error('Instacart did not return products_link_url');
  }

  let finalUrl = json.products_link_url;
  if (params.retailerKey) {
    try {
      const parsed = new URL(finalUrl);
      parsed.searchParams.set('retailer_key', params.retailerKey);
      finalUrl = parsed.toString();
    } catch {
      // keep raw URL if parsing fails
    }
  }

  return { url: finalUrl, env: cfg.env };
}

export function buildAgentHandoffPrompt(params: {
  projectTitle: string;
  storeName: string;
  postalCode: string;
  items: PlannedCartItem[];
  preferOrganic: boolean;
  host?: 'chatgpt' | 'claude' | 'gemini';
}): string {
  const lines = params.items.map((item) => {
    const tags: string[] = [];
    if (item.organic) tags.push('organic');
    if (item.brands.length > 0) tags.push(`brand: ${item.brands.join(' or ')}`);
    if (item.note) tags.push(item.note);
    const qty = item.displayQty ? `${item.displayQty} ` : '';
    const suffix = tags.length > 0 ? ` [${tags.join('; ')}]` : '';
    return `- ${qty}${item.name}${suffix}`;
  });

  const prefix =
    params.host === 'claude' || params.host === 'gemini'
      ? `Use Instacart to load a cart`
      : `@Instacart Load a cart`;

  return [
    `${prefix} at ${params.storeName} (delivery ZIP ${params.postalCode}) for "${params.projectTitle}":`,
    '',
    ...lines,
    '',
    params.preferOrganic
      ? 'Preferences: Choose organic options where flagged/available, match preferred brands when in stock, check live prices and pick practical package sizes (no wasteful oversize packs), and note any out-of-stock swaps.'
      : 'Preferences: Match preferred brands when in stock, check live prices and pick practical package sizes, and note any out-of-stock swaps.',
    'Leave the Instacart cart ready for me to review and check out.',
  ].join('\n');
}

export function buildPlainShoppingList(items: PlannedCartItem[]): string {
  return items
    .map((item) => {
      const qty = item.displayQty ? `${item.displayQty} ` : '';
      const org =
        item.organic && !item.name.toLowerCase().includes('organic')
          ? 'organic '
          : '';
      const brand = item.brands.length > 0 ? ` (${item.brands[0]})` : '';
      return `${qty}${org}${item.name}${brand}`.trim();
    })
    .join('\n');
}

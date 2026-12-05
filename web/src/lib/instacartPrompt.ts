import type { ShoppingLineItem, ShoppingSettings, VettedStore } from '@/lib/types';

const NON_ORGANIC_RE =
  /\b(salt|kosher salt|sea salt|flaky salt|water|ice|baking soda|baking powder|yeast|cream of tartar|msg)\b/i;

const PRICE_SYMBOL: Record<VettedStore['priceTier'], string> = {
  value: '$',
  mid: '$$',
  premium: '$$$',
};

export const AGENT_LABELS: Record<ShoppingSettings['agentHost'], string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
};

const MAX_QUERY_LEN = 3800;

function inferItemBrands(item: ShoppingLineItem, settings: ShoppingSettings): string[] {
  const brands: string[] = [];
  if (item.preferredBrand) {
    for (const part of item.preferredBrand.split(/\s+or\s+|,/i)) {
      const clean = part.trim();
      if (clean && !brands.includes(clean)) brands.push(clean);
    }
  }

  const haystack = `${item.aisle} ${item.name}`.toLowerCase();
  const lowerName = item.name.toLowerCase();

  for (const bp of settings.brandPreferences) {
    const cat = bp.category.toLowerCase();
    const isDairy =
      cat.includes('dairy') &&
      (item.aisle.toLowerCase().includes('dairy') ||
        /\b(milk|yogurt|skyr|butter|cream|half[- ]and[- ]half|kefir|sour cream|cottage cheese|buttermilk|ricotta|cheese)\b/i.test(
          item.name,
        ));
    const directMatch =
      cat.length >= 3 &&
      (haystack.includes(cat) ||
        cat
          .split(/[&,/]+/)
          .map((t) => t.trim())
          .some((t) => t.length >= 3 && haystack.includes(t)));

    if (!isDairy && !directMatch) continue;

    for (const b of bp.brands) {
      const lb = b.toLowerCase();
      if (lb.includes('siggi') && !/\b(yogurt|skyr|kefir)\b/.test(lowerName)) continue;
      if (
        lb.includes('horizon') &&
        !/\b(milk|butter|cream|half[- ]and[- ]half|cottage cheese|sour cream|cheddar|cheese)\b/.test(
          lowerName,
        )
      ) {
        continue;
      }
      if (!brands.includes(b)) brands.push(b);
    }
  }

  return brands;
}

/**
 * Strip recipe-prep phrasing (e.g. "Zest of 1 unwaxed lemon" -> "1 lemon")
 * so Instacart search matches normal grocery listings fast without hunting
 * for literal prep adjectives.
 */
function cleanForGrocerySearch(rawName: string): string {
  return rawName
    .replace(/^(?:finely\s+grated\s+|grated\s+)?(?:zest|juice)\s+of\s+/i, '')
    .replace(/\b(?:unwaxed|finely\s+chopped|roughly\s+chopped|freshly\s+grated|freshly\s+ground|minced|diced|sliced|trimmed|peeled|seeded|cored|halved|quartered|at\s+room\s+temperature|softened|melted|beaten|lightly\s+beaten)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^,\s*|\s*,$/g, '')
    .trim();
}

function buildItemContextHint(item: ShoppingLineItem): string {
  const parts: string[] = [];
  if (item.detail) {
    parts.push(item.detail);
  }
  if (item.isGeneric) {
    const dishes = Array.from(
      new Set(
        item.sources
          .map((s) => (s.recipeTitle || s.recipeShort || '').trim())
          .filter(Boolean),
      ),
    );
    if (dishes.length > 0) {
      parts.push(`for ${dishes.slice(0, 2).join(' / ')}`);
    }
  }
  return parts.length > 0 ? ` (${parts.join(' — ')})` : '';
}

export function buildInstacartPrompt(
  projectTitle: string,
  items: ShoppingLineItem[],
  settings: ShoppingSettings,
): string {
  const eligibleStores = settings.allowNonInstacartBucket
    ? settings.stores
    : settings.stores.filter((s) => s.onInstacart);

  const prefix = settings.agentHost === 'chatgpt' ? '@Instacart' : 'Use Instacart to';

  const itemLines = items.map((item) => {
    const cleanName = cleanForGrocerySearch(item.name) || item.name;
    const contextHint = buildItemContextHint(item);
    const tags: string[] = [];
    const organic = settings.preferOrganic && !NON_ORGANIC_RE.test(cleanName);
    if (organic) tags.push('organic');
    const brands = inferItemBrands(item, settings);
    if (brands.length > 0) tags.push(`brand: ${brands.join(' or ')}`);
    const qty = item.displayQty ? `${item.displayQty} ` : '';
    const suffix = tags.length > 0 ? ` [${tags.join('; ')}]` : '';
    return `- ${qty}${cleanName}${contextHint}${suffix}`;
  });

  const storeLines = eligibleStores.map(
    (s) =>
      `- ${s.name} (${s.distance}, ${PRICE_SYMBOL[s.priceTier]})${
        s.specialty ? ` — ${s.specialty}` : ''
      }`,
  );

  const brandLines = settings.brandPreferences.map(
    (bp) => `- ${bp.category}: ${bp.brands.join(', ')}${bp.notes ? ` (${bp.notes})` : ''}`,
  );

  const routingRule =
    settings.splitPolicy === 'minimize_fees'
      ? 'Pick ONE local vetted store (default to Sprouts for everyday organic value, or Draeger\'s if specialty/butcher/seafood dominates). Only create a 2nd cart at 99 Ranch Market or Eataly if there are Asian/Italian specialty items local stores lack.'
      : 'Split across 2 vetted stores only when specialty items or quality clearly justify a second cart; otherwise stick to 1 local store.';

  return [
    `${prefix} Quickly load an Instacart cart (ZIP ${settings.postalCode}) for "${projectTitle}".`,
    '',
    'IMPORTANT RULES:',
    '- Use ONLY the Instacart integration/tool. Do NOT open Chrome, do NOT use the Browser tool, and do NOT scrape websites to compare prices or verify package sizes.',
    '- Move fast: pick standard retail items from Instacart search results (e.g. a normal organic lemon, standard bunch of herbs, standard pack) and add them straight to the cart.',
    '- Generic/broad ingredients: Follow any parenthetical recipe note (e.g. "mix of beef and pork", "28-oz"). If an item is still broad (e.g. "ground meat", "pasta", "cheese", "greens"), pick the standard retail product best suited to the named dish (e.g. 50/50 ground beef & pork for meatballs, rigatoni/penne for a pasta bake) instead of skipping or asking.',
    `- ${routingRule}`,
    settings.preferOrganic
      ? `- Organic: ${settings.organicNotes || 'Prefer organic where available; if no organic listing exists, pick the best regular match without over-searching.'}`
      : '- Organic: Not required unless tagged.',
    ...(brandLines.length > 0 ? ['- Preferred brands (use if available in search, otherwise pick best match):', ...brandLines.map((l) => `  ${l}`)] : []),
    '',
    `ITEMS TO ADD (${items.length} only — I already have the other ingredients):`,
    ...itemLines,
    '',
    `VETTED STORES (ZIP ${settings.postalCode}):`,
    ...storeLines,
    '',
    'Add all items to the Instacart cart now and leave it ready for me to review & check out.',
  ].join('\n');
}

export function buildAgentLaunchUrl(
  host: ShoppingSettings['agentHost'],
  prompt: string,
): { url: string; prefilled: boolean } {
  if (host === 'gemini') {
    return { url: 'https://gemini.google.com/app', prefilled: false };
  }
  const encoded = encodeURIComponent(prompt);
  if (encoded.length > MAX_QUERY_LEN) {
    return {
      url: host === 'claude' ? 'https://claude.ai/new' : 'https://chatgpt.com/',
      prefilled: false,
    };
  }
  if (host === 'claude') {
    return { url: `https://claude.ai/new?q=${encoded}`, prefilled: true };
  }
  return { url: `https://chatgpt.com/?q=${encoded}`, prefilled: true };
}

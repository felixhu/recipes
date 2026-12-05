import type { ShoppingLineItem, ShoppingSettings, VettedStore } from '@/lib/types';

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

const MAX_QUERY_LEN = 5500;

function compactSpecialty(specialty: string, maxLen = 52): string {
  const clean = specialty.trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  let cut = clean.slice(0, maxLen).replace(/[\s,;:-]+[^\s,;:-]*$/, '').trim();
  if (!cut) cut = clean.slice(0, maxLen).trim();
  // Avoid leaving an unclosed parenthesis when truncating
  const openIdx = cut.lastIndexOf('(');
  if (openIdx !== -1 && cut.indexOf(')', openIdx) === -1) {
    cut = cut.slice(0, openIdx).replace(/[\s,;:-]+$/, '').trim();
  }
  return cut;
}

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
  options?: { ultraCompact?: boolean },
): string {
  const ultraCompact = Boolean(options?.ultraCompact);
  const eligibleStores = settings.allowNonInstacartBucket
    ? settings.stores
    : settings.stores.filter((s) => s.onInstacart);

  const opener =
    settings.agentHost === 'chatgpt'
      ? '@Instacart Load'
      : 'Use Instacart to load';

  const itemLines = items.map((item) => {
    const cleanName = cleanForGrocerySearch(item.name) || item.name;
    const contextHint = buildItemContextHint(item);
    const brands = inferItemBrands(item, settings);
    const qty = item.displayQty ? `${item.displayQty} ` : '';
    const brandTag = brands.length > 0 ? ` [${brands.join(' / ')}]` : '';
    return `- ${qty}${cleanName}${contextHint}${brandTag}`;
  });

  const storeSummary = eligibleStores
    .map((s) => {
      const meta = `${s.distance}, ${PRICE_SYMBOL[s.priceTier]}`;
      if (ultraCompact) return `${s.name} (${meta})`;
      const spec = compactSpecialty(s.specialty);
      return spec ? `${s.name} (${meta} — ${spec})` : `${s.name} (${meta})`;
    })
    .join(ultraCompact ? '; ' : '\n- ');

  const brandSummary = settings.brandPreferences
    .filter((bp) => bp.brands.length > 0)
    .map((bp) => `${bp.category}: ${bp.brands.join(', ')}`)
    .join('; ');

  const routingRule =
    settings.splitPolicy === 'minimize_fees'
      ? 'Pick 1 local vetted store (prefer value organic like Sprouts, or specialty/butcher like Draeger\'s when needed); only add a 2nd far specialty store if local stores lack specialty items.'
      : 'Split across up to 2 vetted stores only when quality/specialty clearly justifies it; otherwise use 1 local store.';

  const organicRule = settings.preferOrganic
    ? `Organic by default where available (skip salt/water/leaveners); otherwise best regular match.${
        !ultraCompact && settings.organicNotes && !/organic generally/i.test(settings.organicNotes)
          ? ` (${settings.organicNotes})`
          : ''
      }`
    : '';

  const rules: string[] = [
    'Use Instacart tool only (no browser/web scraping). Pick standard retail sizes fast; for broad items follow parenthetical hints or match the dish.',
    routingRule,
    ...(organicRule ? [organicRule] : []),
    ...(brandSummary ? [`Preferred brands: ${brandSummary}.`] : []),
  ];

  const storeBlock = ultraCompact
    ? `Stores (ZIP ${settings.postalCode}): ${storeSummary}`
    : `Stores (ZIP ${settings.postalCode}):\n- ${storeSummary}`;

  return [
    `${opener} an Instacart cart (ZIP ${settings.postalCode}) for "${projectTitle}" — add ONLY these ${items.length} items:`,
    ...itemLines,
    '',
    storeBlock,
    '',
    `Rules: ${rules.join(' ')}`,
    'Leave cart ready for me to review & check out.',
  ].join('\n');
}

export interface AgentLaunchResult {
  url: string;
  prefilled: boolean;
  reason?: 'unsupported_host' | 'too_long';
}

export function buildAgentLaunchUrl(
  host: ShoppingSettings['agentHost'],
  prompt: string,
): AgentLaunchResult {
  if (host === 'gemini') {
    return {
      url: 'https://gemini.google.com/app',
      prefilled: false,
      reason: 'unsupported_host',
    };
  }
  const encoded = encodeURIComponent(prompt);
  if (encoded.length > MAX_QUERY_LEN) {
    return {
      url: host === 'claude' ? 'https://claude.ai/new' : 'https://chatgpt.com/',
      prefilled: false,
      reason: 'too_long',
    };
  }
  if (host === 'claude') {
    return { url: `https://claude.ai/new?q=${encoded}`, prefilled: true };
  }
  return { url: `https://chatgpt.com/?q=${encoded}`, prefilled: true };
}

export function buildInstacartLaunch(
  projectTitle: string,
  items: ShoppingLineItem[],
  settings: ShoppingSettings,
): AgentLaunchResult & { prompt: string } {
  const fullPrompt = buildInstacartPrompt(projectTitle, items, settings);
  const direct = buildAgentLaunchUrl(settings.agentHost, fullPrompt);
  if (direct.prefilled || direct.reason === 'unsupported_host') {
    return { ...direct, prompt: fullPrompt };
  }

  const compactPrompt = buildInstacartPrompt(projectTitle, items, settings, {
    ultraCompact: true,
  });
  const compactLaunch = buildAgentLaunchUrl(settings.agentHost, compactPrompt);
  if (compactLaunch.prefilled) {
    return { ...compactLaunch, prompt: compactPrompt };
  }

  return { ...direct, prompt: fullPrompt };
}

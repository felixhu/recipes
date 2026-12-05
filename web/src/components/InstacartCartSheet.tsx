'use client';

import { useMemo, useState } from 'react';
import { IC } from '@/components/Icons';
import type { ShoppingLineItem, ShoppingSettings, VettedStore } from '@/lib/types';

interface InstacartCartSheetProps {
  projectTitle: string;
  selectedItems: ShoppingLineItem[];
  settings: ShoppingSettings;
  instacartStatus: { configured: boolean; env: 'production' | 'development' };
  onOpenSettings: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

interface EditableOrderItem {
  key: string;
  name: string;
  detail?: string;
  contextHint?: string;
  displayQty: string;
  aisle: string;
  organic: boolean;
  brands: string[];
}

const NON_ORGANIC_RE =
  /\b(salt|kosher salt|sea salt|flaky salt|water|ice|baking soda|baking powder|yeast|cream of tartar|msg)\b/i;

const PRICE_SYMBOL: Record<VettedStore['priceTier'], string> = {
  value: '$',
  mid: '$$',
  premium: '$$$',
};

const AGENT_LABELS: Record<ShoppingSettings['agentHost'], string> = {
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

function buildBigPrompt(params: {
  projectTitle: string;
  items: EditableOrderItem[];
  settings: ShoppingSettings;
  splitPolicy: 'minimize_fees' | 'best_store';
  pinnedStoreId: string; // 'auto' or a store id
}): string {
  const { projectTitle, items, settings, splitPolicy, pinnedStoreId } = params;
  const eligibleStores = settings.allowNonInstacartBucket
    ? settings.stores
    : settings.stores.filter((s) => s.onInstacart);

  const pinnedStore =
    pinnedStoreId !== 'auto'
      ? settings.stores.find((s) => s.id === pinnedStoreId)
      : undefined;

  const prefix =
    settings.agentHost === 'chatgpt'
      ? '@Instacart'
      : 'Use Instacart to';

  const header = pinnedStore
    ? `${prefix} build a cart at ${pinnedStore.name} (delivery ZIP ${settings.postalCode}) for "${projectTitle}".`
    : `${prefix} search my vetted stores in ZIP ${settings.postalCode}, choose the best store(s) based on live pricing, availability, and my preferences, and load my Instacart cart(s) for "${projectTitle}".`;

  const itemLines = items.map((item) => {
    const tags: string[] = [];
    if (item.organic) tags.push('organic');
    if (item.brands.length > 0) tags.push(`brand: ${item.brands.join(' or ')}`);
    const qty = item.displayQty ? `${item.displayQty} ` : '';
    const hint = item.contextHint ? ` (${item.contextHint})` : '';
    const suffix = tags.length > 0 ? ` [${tags.join('; ')}]` : '';
    return `- ${qty}${item.name}${hint}${suffix}`;
  });

  const storeLines = pinnedStore
    ? [
        `- ${pinnedStore.name} (${pinnedStore.distance}, ${PRICE_SYMBOL[pinnedStore.priceTier]})${
          pinnedStore.specialty ? ` — ${pinnedStore.specialty}` : ''
        }`,
      ]
    : eligibleStores.map(
        (s) =>
          `- ${s.name} (${s.distance}, ${PRICE_SYMBOL[s.priceTier]}${
            s.onInstacart ? '' : ', in-person/non-Instacart'
          })${s.specialty ? ` — ${s.specialty}` : ''}`,
      );

  const brandLines = settings.brandPreferences.map(
    (bp) => `- ${bp.category}: ${bp.brands.join(', ')}${bp.notes ? ` (${bp.notes})` : ''}`,
  );

  const routingRule = pinnedStore
    ? `Use ${pinnedStore.name} for this cart.`
    : splitPolicy === 'minimize_fees'
    ? 'Store selection: Prefer consolidating into ONE local vetted store that carries everything at good value/quality to avoid double delivery/service fees. Only split into a 2nd cart at a far specialty store (e.g. 99 Ranch Market or Eataly) if specialty items genuinely are not carried locally.'
    : 'Store selection: Optimize for the best store per category (price, produce/meat quality, and specialty coverage) — splitting into 2 carts is fine when meaningfully better.';

  const parts: string[] = [
    header,
    '',
    `ITEMS TO BUY (${items.length} — only add these; I already have the other recipe ingredients):`,
    ...itemLines,
    '',
    pinnedStore ? 'STORE:' : `VETTED STORES (ZIP ${settings.postalCode}):`,
    ...storeLines,
    '',
    'PREFERENCES:',
    `- ${routingRule}`,
    settings.preferOrganic
      ? `- Organic: ${settings.organicNotes || 'Prefer organic generally where available.'}`
      : '- Organic: Not required unless tagged on an item.',
    ...(brandLines.length > 0 ? ['- Preferred brands:', ...brandLines.map((l) => `  ${l}`)] : []),
    '- Sizing: Translate small recipe amounts (e.g. "1 tbsp parsley", "6 sage", "zest of 1 lemon") into the smallest practical retail unit/bunch.',
    '- Generic ingredients: Follow any parenthetical recipe suggestion (e.g. "mix of beef and pork", "28-oz"); if an item is still broad (e.g. "ground meat", "pasta", "cheese"), pick the best standard retail match for the named dish.',
    '- Before checkout: Briefly summarize which store(s) you chose and why (pricing/availability), flag any out-of-stock swaps, and leave the Instacart cart(s) loaded and ready for me to review & check out.',
  ];

  return parts.join('\n');
}

function buildPlainList(items: EditableOrderItem[]): string {
  return items
    .map((item) => {
      const qty = item.displayQty ? `${item.displayQty} ` : '';
      const org =
        item.organic && !item.name.toLowerCase().includes('organic') ? 'organic ' : '';
      const brand = item.brands.length > 0 ? ` (${item.brands[0]})` : '';
      return `${qty}${org}${item.name}${brand}`.trim();
    })
    .join('\n');
}

function buildAgentLaunchUrl(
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

export function InstacartCartSheet({
  projectTitle,
  selectedItems,
  settings,
  onOpenSettings,
  onClose,
  onToast,
}: InstacartCartSheetProps) {
  const [splitPolicy, setSplitPolicy] = useState<'minimize_fees' | 'best_store'>(
    settings.splitPolicy,
  );
  const [pinnedStoreId, setPinnedStoreId] = useState<string>('auto');
  const [showPreview, setShowPreview] = useState(false);
  const [editingBrandKey, setEditingBrandKey] = useState<string | null>(null);
  const [brandDrafts, setBrandDrafts] = useState<Record<string, string>>({});

  const [items, setItems] = useState<EditableOrderItem[]>(() =>
    selectedItems.map((it) => {
      const hintParts: string[] = [];
      if (it.detail) hintParts.push(it.detail);
      if (it.isGeneric) {
        const dishes = Array.from(
          new Set(
            it.sources
              .map((s) => (s.recipeTitle || s.recipeShort || '').trim())
              .filter(Boolean),
          ),
        );
        if (dishes.length > 0) hintParts.push(`for ${dishes.slice(0, 2).join(' / ')}`);
      }
      return {
        key: it.key,
        name: it.name,
        detail: it.detail,
        contextHint: hintParts.length > 0 ? hintParts.join(' — ') : undefined,
        displayQty: it.displayQty,
        aisle: it.aisle,
        organic: settings.preferOrganic && !NON_ORGANIC_RE.test(it.name),
        brands: inferItemBrands(it, settings),
      };
    }),
  );

  const instacartStores = useMemo(
    () =>
      settings.allowNonInstacartBucket
        ? settings.stores
        : settings.stores.filter((s) => s.onInstacart),
    [settings],
  );

  const prompt = useMemo(
    () =>
      buildBigPrompt({
        projectTitle,
        items,
        settings,
        splitPolicy,
        pinnedStoreId,
      }),
    [projectTitle, items, settings, splitPolicy, pinnedStoreId],
  );

  const plainList = useMemo(() => buildPlainList(items), [items]);
  const hostLabel = AGENT_LABELS[settings.agentHost];

  function updateItem(
    key: string,
    updater: (item: EditableOrderItem) => EditableOrderItem,
  ) {
    setItems((prev) => prev.map((it) => (it.key === key ? updater(it) : it)));
  }

  function removeItem(key: string) {
    setItems((prev) => prev.filter((it) => it.key !== key));
  }

  function addBrand(key: string) {
    const val = (brandDrafts[key] || '').trim();
    if (!val) {
      setEditingBrandKey(null);
      return;
    }
    updateItem(key, (it) => ({
      ...it,
      brands: it.brands.includes(val) ? it.brands : [...it.brands, val],
    }));
    setBrandDrafts((prev) => ({ ...prev, [key]: '' }));
    setEditingBrandKey(null);
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      onToast(label);
    } catch {
      onToast('Could not copy to clipboard');
    }
  }

  async function handleLaunch() {
    if (items.length === 0) return;
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      // clipboard optional when URL prefills
    }
    const { url, prefilled } = buildAgentLaunchUrl(settings.agentHost, prompt);
    window.open(url, '_blank', 'noopener,noreferrer');
    onToast(
      prefilled
        ? `Opened ${hostLabel} (pre-filled & copied)`
        : `Prompt copied — paste into ${hostLabel}`,
    );
  }

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div>
            <div className="kicker">
              Instacart via {hostLabel} · {settings.postalCode}
            </div>
            <div className="h2">
              {items.length} {items.length === 1 ? 'item' : 'items'} ready
            </div>
          </div>
          <div className="sheet-head-actions">
            <button
              type="button"
              className="btn-small"
              onClick={onOpenSettings}
              title="Edit stores, organic & brand preferences"
            >
              {IC.settings}
              Prefs
            </button>
            <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
              {IC.close}
            </button>
          </div>
        </div>

        <div className="sheet-body">
          {/* Primary Launch CTA */}
          <div className="cart-card" style={{ marginBottom: 16 }}>
            <div className="pref-field" style={{ marginBottom: 12 }}>
              <span className="pref-label">Store choice</span>
              <select
                className="pref-input"
                style={{ padding: '7px 10px', fontSize: 13.5 }}
                value={pinnedStoreId}
                onChange={(e) => setPinnedStoreId(e.target.value)}
              >
                <option value="auto">
                  Let {hostLabel} pick from my {instacartStores.length} vetted stores (live
                  pricing)
                </option>
                {instacartStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    Pin: {s.name} ({s.distance}, {PRICE_SYMBOL[s.priceTier]})
                  </option>
                ))}
              </select>
            </div>

            {pinnedStoreId === 'auto' && (
              <div className="pref-field" style={{ marginBottom: 12 }}>
                <span className="pref-label">Cart splitting</span>
                <div className="seg" style={{ alignSelf: 'flex-start' }}>
                  <button
                    type="button"
                    className={splitPolicy === 'minimize_fees' ? 'is-on' : ''}
                    onClick={() => setSplitPolicy('minimize_fees')}
                  >
                    1 store (min fees)
                  </button>
                  <button
                    type="button"
                    className={splitPolicy === 'best_store' ? 'is-on' : ''}
                    onClick={() => setSplitPolicy('best_store')}
                  >
                    Best store per item
                  </button>
                </div>
              </div>
            )}

            <div className="cart-card-actions" style={{ marginTop: 4, paddingTop: 10 }}>
              <button
                type="button"
                className="btn-small primary"
                style={{ padding: '8px 13px', fontSize: 11.5 }}
                disabled={items.length === 0}
                onClick={handleLaunch}
              >
                {IC.shopping}
                Open in {hostLabel} {IC.external}
              </button>
              <button
                type="button"
                className="btn-small"
                disabled={items.length === 0}
                onClick={() => copyText(prompt, `Copied ${hostLabel} Instacart prompt`)}
              >
                {IC.copy} Copy Prompt
              </button>
              <button
                type="button"
                className="btn-small"
                disabled={items.length === 0}
                onClick={() => copyText(plainList, 'Copied plain item list')}
              >
                List
              </button>
              <button
                type="button"
                className="link-btn"
                style={{ fontSize: 10.5, marginLeft: 'auto' }}
                onClick={() => setShowPreview((v) => !v)}
              >
                {showPreview ? 'Hide prompt' : 'Preview prompt'}
              </button>
            </div>

            {showPreview && (
              <div className="handoff-box">
                <pre className="handoff-pre" style={{ marginTop: 0, maxHeight: 240 }}>
                  {prompt}
                </pre>
              </div>
            )}
          </div>

          {/* Per-item Organic & Brand review */}
          <div className="section-label" style={{ marginTop: 6 }}>
            Items ({items.length}) · tap to adjust organic or brand
          </div>

          {items.length === 0 ? (
            <div className="empty-msg">No items left in this order.</div>
          ) : (
            <div className="cart-card" style={{ boxShadow: 'none' }}>
              <div className="cart-items-list" style={{ marginTop: 0, borderTop: 'none' }}>
                {items.map((item) => (
                  <div key={item.key} className="cart-item-row">
                    <div className="cart-item-top">
                      <div className="cart-item-name">
                        {item.displayQty && (
                          <span className="shop-qty">{item.displayQty}</span>
                        )}
                        {item.name}
                        {item.detail && (
                          <span className="shop-detail"> ({item.detail})</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="icon-x"
                        style={{ padding: '2px 4px', fontSize: 15 }}
                        onClick={() => removeItem(item.key)}
                        aria-label={`Remove ${item.name}`}
                      >
                        ×
                      </button>
                    </div>

                    <div className="cart-item-pills">
                      <button
                        type="button"
                        className={`mini-toggle ${item.organic ? 'is-organic' : ''}`}
                        onClick={() =>
                          updateItem(item.key, (it) => ({
                            ...it,
                            organic: !it.organic,
                          }))
                        }
                      >
                        {item.organic ? 'Organic' : '+ Organic'}
                      </button>

                      {item.brands.map((brand) => (
                        <span key={brand} className="brand-chip compact">
                          {brand}
                          <button
                            type="button"
                            onClick={() =>
                              updateItem(item.key, (it) => ({
                                ...it,
                                brands: it.brands.filter((b) => b !== brand),
                              }))
                            }
                            aria-label={`Remove brand ${brand}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}

                      {editingBrandKey === item.key ? (
                        <input
                          className="brand-inline-input"
                          autoFocus
                          placeholder="Brand…"
                          value={brandDrafts[item.key] || ''}
                          onChange={(e) =>
                            setBrandDrafts((prev) => ({
                              ...prev,
                              [item.key]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addBrand(item.key);
                            } else if (e.key === 'Escape') {
                              setEditingBrandKey(null);
                            }
                          }}
                          onBlur={() => addBrand(item.key)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="mini-toggle"
                          onClick={() => setEditingBrandKey(item.key)}
                        >
                          + Brand
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Included vetted stores footer */}
          {pinnedStoreId === 'auto' && (
            <div className="pref-hint" style={{ marginTop: 14 }}>
              Sending <strong>{instacartStores.length} vetted stores</strong> in{' '}
              <span className="mono">{settings.postalCode}</span>:{' '}
              {instacartStores.map((s) => s.name).join(', ')}.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

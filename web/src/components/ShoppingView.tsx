'use client';

import { useCallback, useEffect, useState } from 'react';
import { IC } from '@/components/Icons';
import { ShoppingSettingsSheet } from '@/components/ShoppingSettingsSheet';
import {
  AGENT_LABELS,
  buildAgentLaunchUrl,
  buildInstacartPrompt,
} from '@/lib/instacartPrompt';
import type { ShoppingLineItem, ShoppingPayload, ShoppingSettings } from '@/lib/types';

interface ShoppingViewProps {
  activeProjectId: string;
  shareToken?: string;
  onOpenRecipe: (recipeId: number) => void;
  onToast: (msg: string) => void;
}

const AISLE_ORDER = [
  'Produce',
  'Meat & Seafood',
  'Dairy & Eggs',
  'Bakery',
  'Pantry',
  'Spices',
  'Frozen',
  'Other',
  'Extras',
];

export function ShoppingView({
  activeProjectId,
  shareToken,
  onOpenRecipe,
  onToast,
}: ShoppingViewProps) {
  const [data, setData] = useState<ShoppingPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [shopView, setShopView] = useState<'aisle' | 'recipe'>('aisle');
  const [hideChecked, setHideChecked] = useState(false);
  const [newItem, setNewItem] = useState('');

  // Personal shopping settings (hidden in guest share view)
  const [settings, setSettings] = useState<ShoppingSettings | null>(null);
  const [instacartStatus, setInstacartStatus] = useState<{
    configured: boolean;
    env: 'production' | 'development';
  }>({ configured: false, env: 'development' });
  const [settingsOpen, setSettingsOpen] = useState(false);

  const apiBase = shareToken
    ? `/api/share/${encodeURIComponent(shareToken)}/shopping`
    : '/api/shopping';

  const load = useCallback(async () => {
    try {
      const url = shareToken
        ? apiBase
        : `/api/shopping?projectId=${encodeURIComponent(activeProjectId)}`;
      const res = await fetch(url, {
        cache: 'no-store',
      });
      if (res.ok) {
        setData(await res.json());
      }
    } finally {
      setLoading(false);
    }
  }, [activeProjectId, apiBase, shareToken]);

  const loadSettings = useCallback(async () => {
    if (shareToken) return;
    try {
      const res = await fetch('/api/shopping/settings', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json.settings) setSettings(json.settings);
        if (json.instacart) setInstacartStatus(json.instacart);
      }
    } catch {
      // non-fatal
    }
  }, [shareToken]);

  useEffect(() => {
    setLoading(true);
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    const poll = setInterval(load, 20000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(poll);
    };
  }, [load]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  async function toggleItem(item: ShoppingLineItem) {
    if (!data) return;
    const nextChecked = !item.checked;
    setData({
      ...data,
      items: data.items.map((x) => (x.key === item.key ? { ...x, checked: nextChecked } : x)),
    });

    await fetch(apiBase, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        item.customId
          ? { action: 'toggle_custom', projectId: data.projectId, id: item.customId, checked: nextChecked }
          : { action: 'toggle', projectId: data.projectId, itemKey: item.key, checked: nextChecked },
      ),
    }).catch(() => load());
  }

  async function handleLaunchInstacart() {
    if (!data || !settings) return;
    const needed = data.items.filter((it) => !it.checked);
    if (needed.length === 0) {
      onToast('Nothing unchecked — uncheck items you want to order');
      return;
    }

    const prompt = buildInstacartPrompt(data.projectTitle, needed, settings);
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      // clipboard optional when URL prefills
    }
    const { url, prefilled } = buildAgentLaunchUrl(settings.agentHost, prompt);
    window.open(url, '_blank', 'noopener,noreferrer');
    const hostLabel = AGENT_LABELS[settings.agentHost];
    onToast(
      prefilled
        ? `Opened ${hostLabel} · ${needed.length} items`
        : `Prompt copied (${needed.length} items) — paste into ${hostLabel}`,
    );
  }

  async function addCustomItem() {
    if (!data || !newItem.trim()) return;
    const name = newItem.trim();
    setNewItem('');
    const res = await fetch(apiBase, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add_custom', projectId: data.projectId, name }),
    });
    if (res.ok) {
      onToast(`Added · ${name}`);
      load();
    }
  }

  if (loading && !data) {
    return (
      <div className="screen">
        <div className="kicker">Shopping</div>
        <div className="skel" style={{ height: 32, width: 220, margin: '8px 0 22px' }} />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="skel" style={{ height: 36, marginBottom: 10 }} />
        ))}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="screen">
        <div className="kicker">Shopping</div>
        <div className="empty-msg">Could not load shopping list.</div>
      </div>
    );
  }

  const all = data.items;
  const left = all.filter((it) => !it.checked).length;
  const visible = hideChecked ? all.filter((it) => !it.checked) : all;

  type Group = {
    title: string;
    recipeId?: number;
    items: { item: ShoppingLineItem; rawOverride?: string }[];
  };

  let groups: Group[] = [];
  if (shopView === 'aisle') {
    const map = new Map<string, ShoppingLineItem[]>();
    for (const it of visible) {
      const a = it.aisle || 'Pantry';
      const list = map.get(a) || [];
      list.push(it);
      map.set(a, list);
    }
    const keys = [
      ...AISLE_ORDER.filter((k) => map.has(k)),
      ...Array.from(map.keys()).filter((k) => !AISLE_ORDER.includes(k)),
    ];
    groups = keys.map((k) => ({
      title: k,
      items: (map.get(k) || []).map((item) => ({ item })),
    }));
  } else {
    for (const r of data.recipeOrder) {
      const rows: { item: ShoppingLineItem; rawOverride?: string }[] = [];
      for (const it of visible) {
        const matchingSrc = it.sources.filter((s) => s.recipeId === r.id);
        if (matchingSrc.length > 0) {
          rows.push({
            item: it,
            rawOverride: matchingSrc.map((s) => s.rawText).join(' + '),
          });
        }
      }
      if (rows.length > 0) {
        groups.push({ title: r.shortTitle, recipeId: r.id, items: rows });
      }
    }
    const extras = visible.filter((it) => it.sources.length === 0);
    if (extras.length > 0) {
      groups.push({ title: 'Extras', items: extras.map((item) => ({ item })) });
    }
  }

  return (
    <div className="screen">
      <div className="kicker">Shopping</div>
      <div className="head-bar">
        <h1 className="h1" style={{ marginBottom: 14 }}>{data.projectTitle}</h1>
        <div className="shop-head-right">
          <span className="mono muted" style={{ fontSize: 12, flex: 'none' }}>
            {left} left
          </span>
          {!shareToken && (
            <button
              type="button"
              className="btn-small"
              onClick={() => setSettingsOpen(true)}
              title="Stores, organic & preferred brands"
            >
              {IC.settings}
              <span>Settings</span>
            </button>
          )}
        </div>
      </div>

      <div className="controls-row">
        <div className="seg">
          <button
            type="button"
            className={shopView === 'aisle' ? 'is-on' : ''}
            onClick={() => setShopView('aisle')}
          >
            By aisle
          </button>
          <button
            type="button"
            className={shopView === 'recipe' ? 'is-on' : ''}
            onClick={() => setShopView('recipe')}
          >
            By recipe
          </button>
        </div>

        <div className="shop-controls-right">
          <button
            type="button"
            className="link-btn"
            onClick={() => setHideChecked((v) => !v)}
          >
            {hideChecked ? 'Show done' : 'Hide done'}
          </button>

          {!shareToken && all.length > 0 && (
            <button
              type="button"
              className="btn-small primary"
              disabled={!settings || left === 0}
              onClick={handleLaunchInstacart}
              title={`Open ${settings ? AGENT_LABELS[settings.agentHost] : 'ChatGPT'} with ${left} unchecked items`}
            >
              Instacart {IC.external}
            </button>
          )}
        </div>
      </div>

      {all.length === 0 ? (
        <div className="empty-msg">
          {shareToken
            ? `No recipes in ${data.projectTitle} yet.`
            : `No recipes in ${data.projectTitle} yet. Add dishes in Projects to build your grocery list.`}
        </div>
      ) : groups.length === 0 ? (
        <div className="empty-msg">Everything checked off.</div>
      ) : (
        <div className="shop-grid">
          {groups.map((g) => (
            <div key={g.title} className="shop-group">
              <div className="shop-group-title">
                <span>{g.title}</span>
                {g.recipeId && (
                  <button
                    type="button"
                    className="link-btn"
                    style={{ fontSize: 10.5 }}
                    onClick={() => onOpenRecipe(g.recipeId!)}
                  >
                    Recipe
                  </button>
                )}
              </div>

              {g.items.map(({ item, rawOverride }) => {
                const uniqueRecipeBadges = Array.from(
                  new Map(item.sources.map((s) => [s.recipeId, s])).values(),
                );
                return (
                  <div
                    key={`${g.title}-${item.key}`}
                    className={`shop-row ${item.checked ? 'checked' : ''}`}
                    onClick={() => toggleItem(item)}
                  >
                    <div className={`check-box ${item.checked ? 'is-checked' : ''}`}>
                      {item.checked ? IC.check : null}
                    </div>
                    <div className="shop-text">
                      <div className="shop-name">
                        {rawOverride ? (
                          rawOverride
                        ) : (
                          <>
                            {item.displayQty && (
                              <span className="shop-qty">{item.displayQty}</span>
                            )}
                            {item.name}
                            {item.detail && (
                              <span className="shop-detail"> · {item.detail}</span>
                            )}
                          </>
                        )}
                        {item.isStaple && <span className="staple-pill">Staple</span>}
                        {item.preferredBrand && (
                          <span className="staple-pill">{item.preferredBrand}</span>
                        )}
                      </div>
                      {shopView === 'aisle' && uniqueRecipeBadges.length > 0 && (
                        <button
                          type="button"
                          className="shop-from shop-from-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenRecipe(uniqueRecipeBadges[0].recipeId);
                          }}
                          title={uniqueRecipeBadges.map((s) => s.recipeShort).join(', ')}
                        >
                          {uniqueRecipeBadges.length === 1
                            ? uniqueRecipeBadges[0].recipeShort
                            : `${uniqueRecipeBadges[0].recipeShort} +${uniqueRecipeBadges.length - 1}`}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      <div className="add-item-row">
        <input
          className="add-item-input"
          placeholder="+ Add item…"
          value={newItem}
          onChange={(e) => setNewItem(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addCustomItem();
            }
          }}
        />
        {newItem.trim() && (
          <button type="button" className="btn-small primary" onClick={addCustomItem}>
            Add
          </button>
        )}
      </div>

      {settingsOpen && settings && (
        <ShoppingSettingsSheet
          initialSettings={settings}
          instacartStatus={instacartStatus}
          onSaved={(updated) => setSettings(updated)}
          onClose={() => setSettingsOpen(false)}
          onToast={onToast}
        />
      )}
    </div>
  );
}

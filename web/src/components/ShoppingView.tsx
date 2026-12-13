'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AutoGrowTextarea } from '@/components/AutoGrowTextarea';
import { IC } from '@/components/Icons';
import { ShoppingSettingsSheet } from '@/components/ShoppingSettingsSheet';
import {
  AGENT_LABELS,
  buildInstacartLaunch,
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
  const [handoff, setHandoff] = useState<{
    hostLabel: string;
    url: string;
    prompt: string;
    itemCount: number;
    copied: boolean;
    reason: 'unsupported_host' | 'too_long' | 'popup_blocked';
  } | null>(null);

  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!handoff) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHandoff(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handoff]);

  const apiBase = shareToken
    ? `/api/share/${encodeURIComponent(shareToken)}/shopping`
    : '/api/shopping';

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const url = shareToken
        ? apiBase
        : `/api/shopping?projectId=${encodeURIComponent(activeProjectId)}`;
      const res = await fetch(url, {
        cache: 'no-store',
      });
      if (res.ok && mountedRef.current && seq === loadSeqRef.current) {
        setData(await res.json());
      }
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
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
    if (hideChecked && nextChecked) {
      onToast(`Checked off · ${item.name}`);
    }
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

  function handleLaunchInstacart() {
    if (!data || !settings) return;
    const needed = data.items.filter((it) => !it.checked);
    if (needed.length === 0) {
      onToast('Nothing unchecked — uncheck items you want to order');
      return;
    }

    const hostLabel = AGENT_LABELS[settings.agentHost];
    const launch = buildInstacartLaunch(data.projectTitle, needed, settings);

    if (launch.prefilled) {
      const opened = window.open(launch.url, '_blank', 'noopener,noreferrer');
      navigator.clipboard?.writeText(launch.prompt).catch(() => {});
      if (opened) {
        onToast(`Opened ${hostLabel} · ${needed.length} items`);
      } else {
        setHandoff({
          hostLabel,
          url: launch.url,
          prompt: launch.prompt,
          itemCount: needed.length,
          copied: false,
          reason: 'popup_blocked',
        });
      }
      return;
    }

    setHandoff({
      hostLabel,
      url: launch.url,
      prompt: launch.prompt,
      itemCount: needed.length,
      copied: false,
      reason: launch.reason || 'too_long',
    });
    navigator.clipboard
      ?.writeText(launch.prompt)
      .then(() => {
        setHandoff((prev) => (prev ? { ...prev, copied: true } : prev));
        onToast(`Prompt copied (${needed.length} items)`);
      })
      .catch(() => {});
  }

  async function copyHandoffPrompt() {
    if (!handoff) return;
    try {
      await navigator.clipboard.writeText(handoff.prompt);
      setHandoff((prev) => (prev ? { ...prev, copied: true } : prev));
      onToast(`Copied prompt (${handoff.itemCount} items)`);
    } catch {
      onToast('Could not copy — select the text below');
    }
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
        <div className="shop-screen-inner">
          <div className="skel" style={{ height: 32, width: 220, margin: '4px 0 22px' }} />
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skel" style={{ height: 38, marginBottom: 10 }} />
          ))}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="screen">
        <div className="shop-screen-inner">
          <div className="empty-msg">Could not load shopping list.</div>
        </div>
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
      <div className="shop-screen-inner">
      <div className="head-bar">
        <div>
          <h1 className="h1">{data.projectTitle}</h1>
          {all.length > 0 && (
            <div className="shop-count mono muted">
              {left} of {all.length} left
            </div>
          )}
        </div>
        {!shareToken && (
          <div className="head-bar-actions">
            <button
              type="button"
              className="btn-small ghost"
              onClick={() => setSettingsOpen(true)}
              title="Stores, organic & preferred brands"
              aria-label="Shopping settings"
            >
              {IC.settings}
            </button>
            {all.length > 0 && (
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
        )}
      </div>

      {all.length > 0 && (
        <div className="controls-row is-sticky">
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
            {(left < all.length || hideChecked) && (
              <button
                type="button"
                className={`btn-small ${hideChecked ? 'yellow' : ''}`}
                onClick={() => setHideChecked((v) => !v)}
              >
                {hideChecked ? 'Show done' : 'Hide done'}
              </button>
            )}
          </div>
        </div>
      )}

      {all.length === 0 ? (
        <div className="empty-msg">
          {shareToken
            ? 'No recipes in this project yet.'
            : 'Add recipes in Projects to build a grocery list.'}
        </div>
      ) : groups.length === 0 ? (
        <div className="empty-msg">Everything checked off.</div>
      ) : (
        <div className="shop-grid">
          {groups.map((g) => {
            const groupLeft = g.items.filter(({ item }) => !item.checked).length;
            const groupDone = groupLeft === 0;
            return (
              <div key={g.title} className={`shop-group ${groupDone ? 'is-complete' : ''}`}>
                <div className="shop-group-title">
                  <span className="shop-group-name">
                    <span>{g.title}</span>
                    <span className="shop-group-count mono">
                      {groupDone
                        ? '✓'
                        : groupLeft === g.items.length
                        ? g.items.length
                        : `${groupLeft}/${g.items.length}`}
                    </span>
                  </span>
                  {g.recipeId && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => onOpenRecipe(g.recipeId!)}
                    >
                      Recipe
                    </button>
                  )}
                </div>

                {g.items.map(({ item, rawOverride }) => (
                  <button
                    key={`${g.title}-${item.key}`}
                    type="button"
                    role="checkbox"
                    aria-checked={item.checked}
                    className={`shop-row ${item.checked ? 'checked' : ''}`}
                    onClick={() => toggleItem(item)}
                  >
                    <span className={`check-box ${item.checked ? 'is-checked' : ''}`} aria-hidden="true">
                      {item.checked ? IC.check : null}
                    </span>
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
                        {item.preferredBrand && (
                          <span className="shop-detail"> · {item.preferredBrand}</span>
                        )}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <div className="add-item-row">
        <AutoGrowTextarea
          className="add-item-input"
          rows={1}
          placeholder="+ Add item…"
          value={newItem}
          onChange={(e) => setNewItem(e.target.value.replace(/[\r\n]+/g, ' '))}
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

      {handoff && (
        <div className="sheet-root">
          <div className="sheet-dim" onClick={() => setHandoff(null)} />
          <div className="sheet as-drawer" role="dialog" aria-modal="true" aria-label="Instacart handoff">
            <div className="sheet-grip" onClick={() => setHandoff(null)}>
              <div />
            </div>
            <div className="sheet-head">
              <div className="h2">
                {handoff.itemCount} {handoff.itemCount === 1 ? 'item' : 'items'} for {handoff.hostLabel}
              </div>
              <button
                type="button"
                className="sheet-close"
                onClick={() => setHandoff(null)}
                aria-label="Close"
              >
                {IC.close}
              </button>
            </div>
            <div className="sheet-body">
              <div className="handoff-box">
                <div className="handoff-note">
                  {handoff.reason === 'popup_blocked'
                    ? `Pop-up blocked. Tap below to open ${handoff.hostLabel}.`
                    : handoff.copied
                    ? `Prompt copied — open ${handoff.hostLabel} and paste.`
                    : `Copy the prompt below, then paste it into ${handoff.hostLabel}.`}
                </div>
                <div className="handoff-links">
                  <a
                    href={handoff.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-small primary"
                    onClick={() => {
                      if (handoff.reason !== 'popup_blocked' && !handoff.copied) {
                        navigator.clipboard?.writeText(handoff.prompt).catch(() => {});
                      }
                    }}
                  >
                    Open {handoff.hostLabel} {IC.external}
                  </a>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={copyHandoffPrompt}
                  >
                    {IC.copy} {handoff.copied ? 'Copied' : 'Copy prompt'}
                  </button>
                </div>
                <details className="handoff-details" open={!handoff.copied}>
                  <summary>View prompt</summary>
                  <pre className="handoff-pre">{handoff.prompt}</pre>
                </details>
              </div>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
}

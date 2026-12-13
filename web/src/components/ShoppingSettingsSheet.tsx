'use client';

import { useEffect, useState } from 'react';
import { AutoGrowTextarea } from '@/components/AutoGrowTextarea';
import { IC } from '@/components/Icons';
import type { BrandPreference, ShoppingSettings, VettedStore } from '@/lib/types';

interface ShoppingSettingsSheetProps {
  initialSettings: ShoppingSettings;
  instacartStatus: { configured: boolean; env: 'production' | 'development' };
  onSaved: (settings: ShoppingSettings) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const PRICE_LABELS: Record<VettedStore['priceTier'], string> = {
  value: '$',
  mid: '$$',
  premium: '$$$',
};

export function ShoppingSettingsSheet({
  initialSettings,
  instacartStatus,
  onSaved,
  onClose,
  onToast,
}: ShoppingSettingsSheetProps) {
  const [draft, setDraft] = useState<ShoppingSettings>(() =>
    JSON.parse(JSON.stringify(initialSettings)) as ShoppingSettings,
  );
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Add-brand-rule form
  const [newCategory, setNewCategory] = useState('');
  const [newBrandsText, setNewBrandsText] = useState('');
  const [newBrandNotes, setNewBrandNotes] = useState('');
  const [brandInputs, setBrandInputs] = useState<Record<string, string>>({});

  // Add-store form
  const [showAddStore, setShowAddStore] = useState(false);
  const [showAddBrandRule, setShowAddBrandRule] = useState(false);
  const [editingBrandRuleId, setEditingBrandRuleId] = useState<string | null>(null);
  const [editingStoreId, setEditingStoreId] = useState<string | null>(null);
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreDistance, setNewStoreDistance] = useState<'local' | 'far'>('local');
  const [newStorePrice, setNewStorePrice] = useState<'value' | 'mid' | 'premium'>('mid');
  const [newStoreInstacart, setNewStoreInstacart] = useState(true);
  const [newStoreSpecialty, setNewStoreSpecialty] = useState('');

  async function handleSave() {
    setSaving(true);
    try {
      const res = await fetch('/api/shopping/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: draft }),
      });
      if (!res.ok) {
        onToast('Could not save settings');
        return;
      }
      const data = await res.json();
      onSaved(data.settings);
      onToast('Shopping preferences saved');
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncRetailers() {
    setSyncing(true);
    try {
      // Save current ZIP & store list first so sync matches latest edits
      await fetch('/api/shopping/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: draft }),
      });
      const res = await fetch(
        `/api/instacart/retailers?postalCode=${encodeURIComponent(draft.postalCode)}&sync=1`,
      );
      const data = await res.json();
      if (!res.ok) {
        onToast(data.error || 'Could not sync retailers');
        return;
      }
      if (data.settings) {
        setDraft(data.settings);
        onSaved(data.settings);
      }
      const matchedCount = Array.isArray(data.matches)
        ? data.matches.filter((m: { onInstacart: boolean }) => m.onInstacart).length
        : 0;
      onToast(`Matched ${matchedCount} stores on Instacart for ${draft.postalCode}`);
    } finally {
      setSyncing(false);
    }
  }

  function addBrandCategory() {
    const cat = newCategory.trim();
    const brands = newBrandsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!cat || brands.length === 0) return;

    const entry: BrandPreference = {
      id: `bp-${Date.now()}`,
      category: cat,
      brands,
      notes: newBrandNotes.trim() || undefined,
    };
    setDraft((prev) => ({
      ...prev,
      brandPreferences: [...prev.brandPreferences, entry],
    }));
    setNewCategory('');
    setNewBrandsText('');
    setNewBrandNotes('');
  }

  function addBrandToRule(ruleId: string) {
    const val = (brandInputs[ruleId] || '').trim();
    if (!val) return;
    setDraft((prev) => ({
      ...prev,
      brandPreferences: prev.brandPreferences.map((bp) =>
        bp.id === ruleId && !bp.brands.includes(val)
          ? { ...bp, brands: [...bp.brands, val] }
          : bp,
      ),
    }));
    setBrandInputs((prev) => ({ ...prev, [ruleId]: '' }));
  }

  function removeBrandFromRule(ruleId: string, brand: string) {
    setDraft((prev) => ({
      ...prev,
      brandPreferences: prev.brandPreferences.map((bp) =>
        bp.id === ruleId
          ? { ...bp, brands: bp.brands.filter((b) => b !== brand) }
          : bp,
      ),
    }));
  }

  function removeBrandRule(ruleId: string) {
    setDraft((prev) => ({
      ...prev,
      brandPreferences: prev.brandPreferences.filter((bp) => bp.id !== ruleId),
    }));
  }

  function updateStore(id: string, patch: Partial<VettedStore>) {
    setDraft((prev) => ({
      ...prev,
      stores: prev.stores.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  }

  function removeStore(id: string) {
    setDraft((prev) => ({
      ...prev,
      stores: prev.stores.filter((s) => s.id !== id),
    }));
  }

  function addStore() {
    const name = newStoreName.trim();
    if (!name) return;
    const id =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `store-${Date.now()}`;
    const store: VettedStore = {
      id: draft.stores.some((s) => s.id === id) ? `${id}-${Date.now()}` : id,
      name,
      onInstacart: newStoreInstacart,
      distance: newStoreDistance,
      priceTier: newStorePrice,
      specialty: newStoreSpecialty.trim(),
    };
    setDraft((prev) => ({ ...prev, stores: [...prev.stores, store] }));
    setNewStoreName('');
    setNewStoreSpecialty('');
    setShowAddStore(false);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editingBrandRuleId) {
        e.preventDefault();
        setEditingBrandRuleId(null);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, editingBrandRuleId]);

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer" role="dialog" aria-modal="true" aria-label="Shopping settings">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div className="h2">Shopping settings</div>
          <div className="sheet-head-actions">
            <button
              type="button"
              className="btn-small primary"
              onClick={handleSave}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
              {IC.close}
            </button>
          </div>
        </div>

        <div className="sheet-body">
          {/* 1. Location & Instacart connection status */}
          <div className="pref-section">
            <div className="pref-section-head">
              <span className="section-label">Delivery Location</span>
              {instacartStatus.configured && (
                <span className="instacart-status-pill is-live">Connected</span>
              )}
            </div>

            <div className="pref-zip-row">
              <label className="pref-field pref-zip-field">
                <span className="pref-label">ZIP code</span>
                <input
                  className="pref-input mono"
                  value={draft.postalCode}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, postalCode: e.target.value }))
                  }
                  placeholder="94025"
                />
              </label>

              {instacartStatus.configured && (
                <button
                  type="button"
                  className="btn-small lg"
                  onClick={handleSyncRetailers}
                  disabled={syncing}
                >
                  {IC.refresh}
                  {syncing ? 'Syncing…' : `Verify ${draft.postalCode}`}
                </button>
              )}
            </div>

            {!instacartStatus.configured && (
              <div className="pref-field pref-field--spaced">
                <span className="pref-label">Instacart launcher</span>
                <div className="seg">
                  <button
                    type="button"
                    className={draft.agentHost === 'chatgpt' ? 'is-on' : ''}
                    onClick={() => setDraft((prev) => ({ ...prev, agentHost: 'chatgpt' }))}
                  >
                    ChatGPT
                  </button>
                  <button
                    type="button"
                    className={draft.agentHost === 'claude' ? 'is-on' : ''}
                    onClick={() => setDraft((prev) => ({ ...prev, agentHost: 'claude' }))}
                  >
                    Claude
                  </button>
                  <button
                    type="button"
                    className={draft.agentHost === 'gemini' ? 'is-on' : ''}
                    onClick={() => setDraft((prev) => ({ ...prev, agentHost: 'gemini' }))}
                  >
                    Gemini
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Organic & Splitting Rules */}
          <div className="pref-section">
            <div className="section-label">Quality &amp; Cart Rules</div>

            <div
              className="pref-toggle-row"
              onClick={() =>
                setDraft((prev) => ({ ...prev, preferOrganic: !prev.preferOrganic }))
              }
            >
              <div className="pref-toggle-title">Prefer organic</div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.preferOrganic}
                aria-label="Prefer organic"
                className={`pref-switch ${draft.preferOrganic ? 'is-on' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setDraft((prev) => ({ ...prev, preferOrganic: !prev.preferOrganic }));
                }}
              >
                <span className="pref-switch-thumb" />
              </button>
            </div>

            {draft.preferOrganic && (
              <AutoGrowTextarea
                className="pref-input pref-specialty-input"
                rows={1}
                value={draft.organicNotes}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, organicNotes: e.target.value }))
                }
                placeholder="Organic guidance (produce, eggs…)"
              />
            )}

            <div className="pref-field pref-field--spaced">
              <span className="pref-label">Cart splitting</span>
              <div className="seg">
                <button
                  type="button"
                  className={draft.splitPolicy === 'minimize_fees' ? 'is-on' : ''}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, splitPolicy: 'minimize_fees' }))
                  }
                >
                  Minimize fees
                </button>
                <button
                  type="button"
                  className={draft.splitPolicy === 'best_store' ? 'is-on' : ''}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, splitPolicy: 'best_store' }))
                  }
                >
                  Best store per item
                </button>
              </div>
            </div>

            <div
              className="pref-toggle-row pref-field--spaced"
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  allowNonInstacartBucket: !prev.allowNonInstacartBucket,
                }))
              }
            >
              <div className="pref-toggle-title">Include in-person stops</div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.allowNonInstacartBucket}
                aria-label="Include in-person stops"
                className={`pref-switch ${draft.allowNonInstacartBucket ? 'is-on' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setDraft((prev) => ({
                    ...prev,
                    allowNonInstacartBucket: !prev.allowNonInstacartBucket,
                  }));
                }}
              >
                <span className="pref-switch-thumb" />
              </button>
            </div>
          </div>

          {/* 3. Preferred Brands */}
          <div className="pref-section">
            <div className="pref-section-head">
              <span className="section-label">Preferred Brands</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowAddBrandRule((v) => !v)}
              >
                {showAddBrandRule ? 'Cancel' : '+ Add rule'}
              </button>
            </div>

            {showAddBrandRule && (
              <div className="pref-add-box">
                <div className="pref-add-grid">
                  <input
                    className="pref-input-sm"
                    placeholder="Category (e.g. Tomatoes, Olive Oil)"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                  />
                  <AutoGrowTextarea
                    className="pref-input-sm"
                    rows={1}
                    placeholder="Brands, comma-separated"
                    value={newBrandsText}
                    onChange={(e) =>
                      setNewBrandsText(e.target.value.replace(/[\r\n]+/g, ' '))
                    }
                  />
                  <AutoGrowTextarea
                    className="pref-input-sm"
                    rows={1}
                    placeholder="Optional note"
                    value={newBrandNotes}
                    onChange={(e) => setNewBrandNotes(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn-small primary pref-add-box-submit"
                  disabled={!newCategory.trim() || !newBrandsText.trim()}
                  onClick={() => {
                    addBrandCategory();
                    setShowAddBrandRule(false);
                  }}
                >
                  Add rule
                </button>
              </div>
            )}

            <div className="pref-card-list">
              {draft.brandPreferences.map((bp) => (
                <div key={bp.id} className="pref-card">
                  <div className="pref-card-head">
                    <span className="pref-card-title">{bp.category}</span>
                    <button
                      type="button"
                      className="icon-x"
                      onClick={() => removeBrandRule(bp.id)}
                      aria-label={`Remove ${bp.category}`}
                    >
                      {IC.close}
                    </button>
                  </div>
                  {bp.notes && <div className="pref-card-sub">{bp.notes}</div>}
                  <div className="brand-chip-row">
                    {bp.brands.map((brand) => (
                      <span key={brand} className="brand-chip">
                        {brand}
                        <button
                          type="button"
                          onClick={() => removeBrandFromRule(bp.id, brand)}
                          aria-label={`Remove ${brand}`}
                        >
                          {IC.close}
                        </button>
                      </span>
                    ))}
                    <button
                      type="button"
                      className="brand-add-chip"
                      onClick={() =>
                        setEditingBrandRuleId((cur) => (cur === bp.id ? null : bp.id))
                      }
                    >
                      + Brand
                    </button>
                  </div>
                  {editingBrandRuleId === bp.id && (
                    <div className="pref-inline-add">
                      <input
                        className="pref-input-sm"
                        placeholder="Brand name…"
                        autoFocus
                        value={brandInputs[bp.id] || ''}
                        onChange={(e) =>
                          setBrandInputs((prev) => ({ ...prev, [bp.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addBrandToRule(bp.id);
                            setEditingBrandRuleId(null);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingBrandRuleId(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn-small"
                        disabled={!(brandInputs[bp.id] || '').trim()}
                        onClick={() => {
                          addBrandToRule(bp.id);
                          setEditingBrandRuleId(null);
                        }}
                      >
                        Add
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* 4. Vetted Stores */}
          <div className="pref-section">
            <div className="pref-section-head">
              <span className="section-label">Vetted Stores ({draft.stores.length})</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowAddStore((v) => !v)}
              >
                {showAddStore ? 'Cancel' : '+ Add store'}
              </button>
            </div>

            {showAddStore && (
              <div className="pref-add-box">
                <div className="pref-add-grid">
                  <input
                    className="pref-input-sm"
                    placeholder="Store name"
                    value={newStoreName}
                    onChange={(e) => setNewStoreName(e.target.value)}
                  />
                  <AutoGrowTextarea
                    className="pref-input-sm"
                    rows={1}
                    placeholder="Best for (produce, seafood…)"
                    value={newStoreSpecialty}
                    onChange={(e) => setNewStoreSpecialty(e.target.value)}
                  />
                </div>
                <div className="pref-pill-controls">
                  <button
                    type="button"
                    className={`mini-toggle ${newStoreInstacart ? 'is-on' : ''}`}
                    onClick={() => setNewStoreInstacart((v) => !v)}
                  >
                    {newStoreInstacart ? 'Instacart' : 'In-person'}
                  </button>
                  <button
                    type="button"
                    className={`mini-toggle ${newStoreDistance === 'far' ? 'is-warn' : ''}`}
                    onClick={() =>
                      setNewStoreDistance((d) => (d === 'local' ? 'far' : 'local'))
                    }
                  >
                    {newStoreDistance === 'local' ? 'Local' : 'Far'}
                  </button>
                  <button
                    type="button"
                    className="mini-toggle mono"
                    onClick={() =>
                      setNewStorePrice((p) =>
                        p === 'value' ? 'mid' : p === 'mid' ? 'premium' : 'value',
                      )
                    }
                  >
                    {PRICE_LABELS[newStorePrice]}
                  </button>
                  <button
                    type="button"
                    className="btn-small primary"
                    disabled={!newStoreName.trim()}
                    onClick={addStore}
                  >
                    Add
                  </button>
                </div>
              </div>
            )}

            <div className="pref-card-list">
              {draft.stores.map((store) => {
                const isEditing = editingStoreId === store.id;
                const summary = [
                  store.onInstacart ? 'Instacart' : 'In-person',
                  store.distance === 'local' ? 'Local' : 'Far',
                  PRICE_LABELS[store.priceTier],
                  store.specialty,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <div key={store.id} className="pref-card">
                    <button
                      type="button"
                      className="pref-store-summary"
                      onClick={() => setEditingStoreId(isEditing ? null : store.id)}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div className="pref-card-title">{store.name}</div>
                        <div className="pref-card-sub">{summary}</div>
                      </div>
                      <span className={`plan-bar-chev ${isEditing ? 'is-open' : ''}`}>
                        {IC.chev}
                      </span>
                    </button>

                    {isEditing && (
                      <>
                        <div className="pref-pill-controls">
                          <button
                            type="button"
                            className={`mini-toggle ${store.onInstacart ? 'is-on' : ''}`}
                            onClick={() =>
                              updateStore(store.id, { onInstacart: !store.onInstacart })
                            }
                          >
                            {store.onInstacart ? 'Instacart' : 'In-person'}
                          </button>
                          <button
                            type="button"
                            className={`mini-toggle ${store.distance === 'far' ? 'is-warn' : ''}`}
                            onClick={() =>
                              updateStore(store.id, {
                                distance: store.distance === 'local' ? 'far' : 'local',
                              })
                            }
                          >
                            {store.distance === 'local' ? 'Local' : 'Far'}
                          </button>
                          <button
                            type="button"
                            className="mini-toggle mono"
                            onClick={() =>
                              updateStore(store.id, {
                                priceTier:
                                  store.priceTier === 'value'
                                    ? 'mid'
                                    : store.priceTier === 'mid'
                                    ? 'premium'
                                    : 'value',
                              })
                            }
                            title="Tap to cycle price tier"
                          >
                            {PRICE_LABELS[store.priceTier]}
                          </button>
                          {store.retailerKey && (
                            <span className="instacart-status-pill is-live">Verified</span>
                          )}
                          <button
                            type="button"
                            className="link-btn is-danger"
                            onClick={() => removeStore(store.id)}
                          >
                            Remove
                          </button>
                        </div>

                        <AutoGrowTextarea
                          className="pref-input-sm pref-specialty-input"
                          rows={1}
                          value={store.specialty}
                          onChange={(e) =>
                            updateStore(store.id, { specialty: e.target.value })
                          }
                          placeholder="Specialty or strengths…"
                        />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

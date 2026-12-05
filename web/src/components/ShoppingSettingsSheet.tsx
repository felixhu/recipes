'use client';

import { useState } from 'react';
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

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div>
            <div className="kicker">Shopping Preferences</div>
            <div className="h2">Stores, Organic &amp; Brands</div>
          </div>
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
          <div className="pref-section" style={{ marginTop: 0 }}>
            <div className="pref-section-head">
              <span className="section-label" style={{ margin: 0 }}>
                Delivery Location
              </span>
              <span
                className={`instacart-status-pill ${
                  instacartStatus.configured ? 'is-live' : ''
                }`}
              >
                {instacartStatus.configured
                  ? `Instacart IDP · ${instacartStatus.env}`
                  : 'Agent handoff mode'}
              </span>
            </div>

            <div className="pref-zip-row">
              <label className="pref-field" style={{ maxWidth: 140 }}>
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
                  className="btn-small"
                  style={{ alignSelf: 'flex-end', height: 38 }}
                  onClick={handleSyncRetailers}
                  disabled={syncing}
                >
                  {IC.refresh}
                  {syncing ? 'Syncing…' : `Verify ${draft.postalCode} on Instacart`}
                </button>
              )}
            </div>

            {!instacartStatus.configured && (
              <div className="pref-field" style={{ marginTop: 12 }}>
                <span className="pref-label">Instacart cart launcher</span>
                <div className="seg" style={{ alignSelf: 'flex-start' }}>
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
                <p className="pref-hint" style={{ marginTop: 6 }}>
                  Opens pre-filled with your store, ZIP, organic &amp; brand rules so the official
                  Instacart connector checks live prices and fills your real cart ready to check
                  out.
                </p>
              </div>
            )}
          </div>

          {/* 2. Organic & Splitting Rules */}
          <div className="pref-section">
            <div className="section-label" style={{ marginTop: 0 }}>
              Quality &amp; Cart Rules
            </div>

            <label className="pref-toggle-row">
              <div>
                <div className="pref-toggle-title">Organic generally</div>
                <div className="pref-toggle-sub">
                  Default produce, dairy, eggs, meats &amp; pantry items to organic
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.preferOrganic}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, preferOrganic: e.target.checked }))
                }
              />
            </label>

            {draft.preferOrganic && (
              <input
                className="pref-input"
                style={{ marginTop: 8 }}
                value={draft.organicNotes}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, organicNotes: e.target.value }))
                }
                placeholder="Organic guidance (e.g. organic produce, dairy, pasture-raised eggs)"
              />
            )}

            <div className="pref-field" style={{ marginTop: 14 }}>
              <span className="pref-label">Multi-store cart splitting</span>
              <div className="seg" style={{ alignSelf: 'flex-start' }}>
                <button
                  type="button"
                  className={draft.splitPolicy === 'minimize_fees' ? 'is-on' : ''}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, splitPolicy: 'minimize_fees' }))
                  }
                >
                  Minimize fees (1 store)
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

            <label className="pref-toggle-row" style={{ marginTop: 12 }}>
              <div>
                <div className="pref-toggle-title">Include non-Instacart stops</div>
                <div className="pref-toggle-sub">
                  Allow planner to route rare items to in-person stores (e.g. Berkeley Bowl, Rainbow)
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.allowNonInstacartBucket}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    allowNonInstacartBucket: e.target.checked,
                  }))
                }
              />
            </label>
          </div>

          {/* 3. Preferred Brands */}
          <div className="pref-section">
            <div className="section-label" style={{ marginTop: 0 }}>
              Preferred Brands
            </div>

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
                      ×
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
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="pref-inline-add">
                    <input
                      className="pref-input-sm"
                      placeholder="+ Add brand…"
                      value={brandInputs[bp.id] || ''}
                      onChange={(e) =>
                        setBrandInputs((prev) => ({ ...prev, [bp.id]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addBrandToRule(bp.id);
                        }
                      }}
                    />
                    {(brandInputs[bp.id] || '').trim() && (
                      <button
                        type="button"
                        className="btn-small"
                        onClick={() => addBrandToRule(bp.id)}
                      >
                        Add
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="pref-add-box">
              <div className="pref-label" style={{ marginBottom: 6 }}>
                Add category preference
              </div>
              <div className="pref-add-grid">
                <input
                  className="pref-input-sm"
                  placeholder="Category or item (e.g. Canned Tomatoes, Olive Oil)"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                />
                <input
                  className="pref-input-sm"
                  placeholder="Brands, comma-separated (e.g. Bianco DiNapoli, Mutti)"
                  value={newBrandsText}
                  onChange={(e) => setNewBrandsText(e.target.value)}
                />
                <input
                  className="pref-input-sm"
                  placeholder="Optional note (e.g. whole peeled only)"
                  value={newBrandNotes}
                  onChange={(e) => setNewBrandNotes(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn-small"
                style={{ marginTop: 8 }}
                disabled={!newCategory.trim() || !newBrandsText.trim()}
                onClick={addBrandCategory}
              >
                {IC.plus} Add brand rule
              </button>
            </div>
          </div>

          {/* 4. Vetted Stores */}
          <div className="pref-section">
            <div className="pref-section-head">
              <span className="section-label" style={{ margin: 0 }}>
                Vetted Stores ({draft.stores.length})
              </span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowAddStore((v) => !v)}
              >
                {showAddStore ? 'Cancel' : '+ Add store'}
              </button>
            </div>

            {showAddStore && (
              <div className="pref-add-box" style={{ marginBottom: 12 }}>
                <div className="pref-add-grid">
                  <input
                    className="pref-input-sm"
                    placeholder="Store name (e.g. Whole Foods Market)"
                    value={newStoreName}
                    onChange={(e) => setNewStoreName(e.target.value)}
                  />
                  <input
                    className="pref-input-sm"
                    placeholder="Best for (e.g. organic produce, seafood, pantry)"
                    value={newStoreSpecialty}
                    onChange={(e) => setNewStoreSpecialty(e.target.value)}
                  />
                </div>
                <div className="pref-pill-controls" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className={`mini-toggle ${newStoreInstacart ? 'is-on' : ''}`}
                    onClick={() => setNewStoreInstacart((v) => !v)}
                  >
                    {newStoreInstacart ? 'On Instacart' : 'In-person only'}
                  </button>
                  <button
                    type="button"
                    className="mini-toggle"
                    onClick={() =>
                      setNewStoreDistance((d) => (d === 'local' ? 'far' : 'local'))
                    }
                  >
                    {newStoreDistance === 'local' ? 'Local' : 'Far'}
                  </button>
                  <button
                    type="button"
                    className="mini-toggle"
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
              {draft.stores.map((store) => (
                <div key={store.id} className="pref-card">
                  <div className="pref-card-head">
                    <span className="pref-card-title">{store.name}</span>
                    <button
                      type="button"
                      className="icon-x"
                      onClick={() => removeStore(store.id)}
                      aria-label={`Remove ${store.name}`}
                    >
                      ×
                    </button>
                  </div>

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
                      title="Tap to cycle price tier ($ value, $$ mid, $$$ premium)"
                    >
                      {PRICE_LABELS[store.priceTier]}
                    </button>
                    {store.retailerKey && (
                      <span className="mono muted" style={{ fontSize: 10.5 }}>
                        key: {store.retailerKey}
                      </span>
                    )}
                  </div>

                  <input
                    className="pref-input-sm"
                    style={{ marginTop: 8, width: '100%' }}
                    value={store.specialty}
                    onChange={(e) =>
                      updateStore(store.id, { specialty: e.target.value })
                    }
                    placeholder="Specialty / strengths…"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

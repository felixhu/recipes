'use client';

import { useEffect, useState } from 'react';
import { IC } from '@/components/Icons';
import { fmtMinutes, formatSourceLabel } from '@/lib/format';
import type { RecipeSummary } from '@/lib/types';

interface RecipePickerSheetProps {
  projectRecipeIds: number[];
  onToggleRecipe: (recipeId: number) => void;
  onOpenRecipe: (recipeId: number) => void;
  onClose: () => void;
}

export function RecipePickerSheet({
  projectRecipeIds,
  onToggleRecipe,
  onOpenRecipe,
  onClose,
}: RecipePickerSheetProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'untried' | 'favorites'>('all');
  const [results, setResults] = useState<RecipeSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const sp = new URLSearchParams();
        if (query.trim()) sp.set('q', query.trim());
        if (filter !== 'all') sp.set('filter', filter);
        sp.set('limit', '24');
        const res = await fetch(`/api/recipes/search?${sp.toString()}`, {
          signal: controller.signal,
        });
        if (res.ok) {
          const data = await res.json();
          setResults(data.recipes || []);
        }
      } catch {
        // aborted
      } finally {
        setLoading(false);
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, filter]);

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div>
            <div className="kicker">Library · 4,720 recipes</div>
            <div className="h2">Add recipe</div>
          </div>
          <button className="sheet-close" onClick={onClose} aria-label="Close">
            {IC.close}
          </button>
        </div>

        <div className="sheet-body">
          <input
            className="picker-search"
            placeholder="Search dish, ingredient, or author…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />

          <div className="controls-row" style={{ marginBottom: 14 }}>
            <div className="seg">
              <button
                type="button"
                className={filter === 'all' ? 'is-on' : ''}
                onClick={() => setFilter('all')}
              >
                All
              </button>
              <button
                type="button"
                className={filter === 'untried' ? 'is-on' : ''}
                onClick={() => setFilter('untried')}
              >
                Untried
              </button>
              <button
                type="button"
                className={filter === 'favorites' ? 'is-on' : ''}
                onClick={() => setFilter('favorites')}
              >
                ★ 4+
              </button>
            </div>
            {loading && (
              <span className="mono muted" style={{ fontSize: 11 }}>
                Searching…
              </span>
            )}
          </div>

          {results.length === 0 && !loading ? (
            <div className="empty-msg">
              {filter === 'favorites'
                ? 'No recipes rated 4+ stars yet.'
                : 'No matching recipes found.'}
            </div>
          ) : (
            <div className="chat-recipes" style={{ marginTop: 0 }}>
              {results.map((r) => {
                const inSet = projectRecipeIds.includes(r.id);
                const sub = [
                  formatSourceLabel(r.author, r.sourceSite),
                  fmtMinutes(r.totalMinutes),
                  r.rating ? `${r.rating}★` : null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <div
                    key={r.id}
                    className="chat-rec-row"
                    onClick={() => onOpenRecipe(r.id)}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div className="chat-rec-title">{r.title}</div>
                      <div className="chat-rec-sub">{sub}</div>
                    </div>
                    <button
                      type="button"
                      className={`toggle-circle ${inSet ? 'in-set' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleRecipe(r.id);
                      }}
                      aria-label={inSet ? 'Remove from project' : 'Add to project'}
                    >
                      {inSet ? IC.check : IC.plus}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

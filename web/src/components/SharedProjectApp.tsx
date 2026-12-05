'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CookView } from '@/components/CookView';
import { IC } from '@/components/Icons';
import { RecipeView } from '@/components/RecipeView';
import { ShoppingView } from '@/components/ShoppingView';
import { TimerDock, TimerSheet } from '@/components/TimerDockAndSheet';
import { useTimers } from '@/components/useTimers';
import { recipeCacheKey } from '@/lib/format';
import type { CookPayload, ProjectItem, RecipeDetail } from '@/lib/types';

interface SharedProjectAppProps {
  project: ProjectItem;
  shareToken: string;
  initialTab?: 'shopping' | 'cook';
  initialCook?: CookPayload | null;
  initialRecipes?: RecipeDetail[];
}

export function SharedProjectApp({
  project,
  shareToken,
  initialTab = 'shopping',
  initialCook = null,
  initialRecipes = [],
}: SharedProjectAppProps) {
  const [tab, setTab] = useState<'shopping' | 'cook'>(initialTab);
  const [cookData, setCookData] = useState<CookPayload | null>(initialCook);
  const [recipeCache, setRecipeCache] = useState<Record<string, RecipeDetail>>(() => {
    const map: Record<string, RecipeDetail> = {};
    for (const r of initialRecipes) {
      map[recipeCacheKey(r.id, project.id)] = r;
    }
    return map;
  });
  const cacheRecipe = useCallback(
    (rec: RecipeDetail, scopedProjectId?: string | null) => {
      setRecipeCache((prev) => ({
        ...prev,
        [recipeCacheKey(rec.id, scopedProjectId ?? project.id)]: rec,
      }));
    },
    [project.id],
  );
  const [recipeSheet, setRecipeSheet] = useState<{
    recipeId: number;
    focusStepIdx: number | null;
  } | null>(null);
  const [timerSheetOpen, setTimerSheetOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2200);
  }, []);

  // Local-only device timers so shared viewers don't interfere with household timers
  const { timers, nowMs, startTimer, toggleTimer, addMinutes, deleteTimer } = useTimers(
    [],
    showToast,
    { localOnly: true, storageKey: `ck_shared_timers_${shareToken}` },
  );

  // If the shared project's cook timesheet wasn't cached yet on SSR, prefetch it quietly while on Shopping
  useEffect(() => {
    if (cookData || project.recipeIds.length === 0 || tab === 'cook') return;
    let cancelled = false;
    fetch(`/api/share/${encodeURIComponent(shareToken)}/cook`, { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<CookPayload>) : null))
      .then((payload) => {
        if (!cancelled && payload) setCookData(payload);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [cookData, project.recipeIds.length, shareToken, tab]);

  return (
    <div className="app-shell">
      {/* Desktop / Tablet Left Sidebar */}
      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <div className="kicker">Shared project</div>
          <div className="sidebar-title">{project.title}</div>
          <div className="card-meta" style={{ marginTop: 4 }}>
            {project.recipes.length}{' '}
            {project.recipes.length === 1 ? 'recipe' : 'recipes'}
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Primary">
          <button
            type="button"
            className={`sidebar-link ${tab === 'shopping' ? 'is-active' : ''}`}
            onClick={() => setTab('shopping')}
          >
            {IC.shopping}
            <span>Shopping</span>
          </button>
          <button
            type="button"
            className={`sidebar-link ${tab === 'cook' ? 'is-active' : ''}`}
            onClick={() => setTab('cook')}
          >
            {IC.cook}
            <span>Cook</span>
          </button>
        </nav>

        <div className="sidebar-spacer" />

        <TimerDock
          timers={timers}
          nowMs={nowMs}
          inSidebar
          onOpenSheet={() => setTimerSheetOpen(true)}
          onAddMinutes={addMinutes}
          onDelete={deleteTimer}
        />

        <div className="sidebar-footer">
          <button
            type="button"
            className="link-btn"
            style={{ color: 'var(--ink-faint)' }}
            onClick={() => setTimerSheetOpen(true)}
          >
            Timers{timers.length ? ` (${timers.length})` : ''}
          </button>
          <span className="mono muted" style={{ fontSize: 10.5 }}>
            Kitchen
          </span>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="app-main">
        {tab === 'shopping' && (
          <ShoppingView
            activeProjectId={project.id}
            shareToken={shareToken}
            onOpenRecipe={(rid) => setRecipeSheet({ recipeId: rid, focusStepIdx: null })}
            onToast={showToast}
          />
        )}

        {tab === 'cook' && (
          <CookView
            activeProjectId={project.id}
            activeProjectRecipeIds={project.recipeIds}
            activeProjectRecipes={project.recipes}
            initialData={cookData}
            onDataChange={setCookData}
            recipeCache={recipeCache}
            onCacheRecipe={cacheRecipe}
            shareToken={shareToken}
            timers={timers}
            nowMs={nowMs}
            onStartTimer={startTimer}
            onOpenRecipeMobile={(rid, stepIdx) =>
              setRecipeSheet({ recipeId: rid, focusStepIdx: stepIdx ?? null })
            }
            onToast={showToast}
          />
        )}

        {/* Mobile Timer Dock + Bottom Tab Bar (Shopping & Cook only) */}
        <div className="mobile-only">
          <TimerDock
            timers={timers}
            nowMs={nowMs}
            onOpenSheet={() => setTimerSheetOpen(true)}
            onAddMinutes={addMinutes}
            onDelete={deleteTimer}
          />
          <nav className="tab-nav" aria-label="Primary">
            <button
              type="button"
              className={`tab-link ${tab === 'shopping' ? 'is-active' : ''}`}
              onClick={() => setTab('shopping')}
            >
              {IC.shopping}
              <span className="tab-label">Shopping</span>
            </button>
            <button
              type="button"
              className={`tab-link ${tab === 'cook' ? 'is-active' : ''}`}
              onClick={() => setTab('cook')}
            >
              {IC.cook}
              <span className="tab-label">Cook</span>
            </button>
          </nav>
        </div>
      </main>

      {/* Universal Recipe Sheet (read-only on shared links) */}
      {recipeSheet && (
        <div className="sheet-root">
          <div className="sheet-dim" onClick={() => setRecipeSheet(null)} />
          <div className="sheet as-drawer">
            <div className="sheet-grip" onClick={() => setRecipeSheet(null)}>
              <div />
            </div>
            <RecipeView
              recipeId={recipeSheet.recipeId}
              projectId={project.id}
              inProject={project.recipeIds.includes(recipeSheet.recipeId)}
              focusStepIdx={recipeSheet.focusStepIdx}
              cachedRecipe={
                recipeCache[
                  recipeCacheKey(
                    recipeSheet.recipeId,
                    project.recipeIds.includes(recipeSheet.recipeId) ? project.id : null,
                  )
                ] ?? null
              }
              onCacheRecipe={cacheRecipe}
              shareToken={shareToken}
              readOnly
              timers={timers}
              nowMs={nowMs}
              onStartTimer={startTimer}
              onOpenRecipe={(rid, idx) =>
                setRecipeSheet({ recipeId: rid, focusStepIdx: idx ?? null })
              }
              onClose={() => setRecipeSheet(null)}
              onToast={showToast}
            />
          </div>
        </div>
      )}

      {/* Local Timers Manager Sheet */}
      {timerSheetOpen && (
        <TimerSheet
          timers={timers}
          nowMs={nowMs}
          onClose={() => setTimerSheetOpen(false)}
          onToggle={toggleTimer}
          onAddMinutes={addMinutes}
          onDelete={deleteTimer}
          onStartPreset={(label, sec) => startTimer({ label, sec })}
          onJumpToRecipe={(rid, stepIdx) => {
            setTimerSheetOpen(false);
            setRecipeSheet({ recipeId: rid, focusStepIdx: stepIdx });
          }}
        />
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { RecipeView } from '@/components/RecipeView';
import { getRemainingSec } from '@/components/useTimers';
import { fmtClock, fmtDur, fmtMinutes, fmtWall, formatSourceLabel, computeRecipeIdsHash, recipeCacheKey } from '@/lib/format';
import type { CookPayload, KitchenTimer, RecipeDetail, RecipeSummary } from '@/lib/types';

interface CookViewProps {
  activeProjectId: string;
  activeProjectRecipeIds: number[];
  activeProjectRecipes?: RecipeSummary[];
  initialData?: CookPayload | null;
  onDataChange?: (payload: CookPayload) => void;
  recipeCache?: Record<string, RecipeDetail>;
  onCacheRecipe?: (recipe: RecipeDetail, projectId?: string | null) => void;
  shareToken?: string;
  timers: KitchenTimer[];
  nowMs: number;
  onStartTimer: (input: {
    label: string;
    sec: number;
    recipeId?: number | null;
    stepIdx?: number | null;
  }) => void;
  onOpenRecipeMobile: (recipeId: number, focusStepIdx?: number | null) => void;
  onAddRecipeToActive?: (recipeId: number) => void;
  onRecipeUpdated?: (recipe: RecipeDetail, projectId?: string | null) => void;
  onToast: (msg: string) => void;
}

export function CookView({
  activeProjectId,
  activeProjectRecipeIds,
  activeProjectRecipes = [],
  initialData = null,
  onDataChange,
  recipeCache,
  onCacheRecipe,
  shareToken,
  timers,
  nowMs,
  onStartTimer,
  onOpenRecipeMobile,
  onAddRecipeToActive,
  onRecipeUpdated,
  onToast,
}: CookViewProps) {
  const recipeHash = computeRecipeIdsHash(activeProjectRecipeIds);
  const matchingInitial =
    initialData &&
    initialData.projectId === activeProjectId &&
    (!initialData.recipeIdsHash || initialData.recipeIdsHash === recipeHash)
      ? initialData
      : null;

  const [data, setData] = useState<CookPayload | null>(matchingInitial);
  const [loading, setLoading] = useState(!matchingInitial);
  const [loadError, setLoadError] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [pinnedRecipe, setPinnedRecipe] = useState<{
    recipeId: number;
    focusStepIdx: number | null;
  } | null>(() => {
    if (matchingInitial && matchingInitial.steps.length > 0) {
      const firstUndone =
        matchingInitial.steps.find((s) => !matchingInitial.doneStepIds.includes(s.id)) ||
        matchingInitial.steps[0];
      return { recipeId: firstUndone.recipeId, focusStepIdx: firstUndone.stepIdx };
    }
    const fallbackRecipes = matchingInitial?.recipes ?? activeProjectRecipes;
    if (fallbackRecipes.length > 0) {
      return { recipeId: fallbackRecipes[0].id, focusStepIdx: null };
    }
    return null;
  });
  const [wakeActive, setWakeActive] = useState(false);
  const wakeRef = useRef<{ release: () => Promise<void> } | null>(null);
  const inFlightRef = useRef(false);
  const loadSeqRef = useRef(0);
  const dataRef = useRef<CookPayload | null>(data);
  dataRef.current = data;
  const onDataChangeRef = useRef(onDataChange);
  onDataChangeRef.current = onDataChange;

  const updateData = useCallback((next: CookPayload) => {
    setData(next);
    onDataChangeRef.current?.(next);
  }, []);

  const load = useCallback(
    async (force = false, silent = false) => {
      if (!force && inFlightRef.current) return;
      inFlightRef.current = true;
      const seq = ++loadSeqRef.current;

      if (force) setRegenerating(true);
      else if (!silent) {
        setLoading(true);
        setLoadError(false);
      }
      try {
        const url = shareToken
          ? `/api/share/${encodeURIComponent(shareToken)}/cook`
          : `/api/cook/timesheet?projectId=${encodeURIComponent(activeProjectId)}${
              force ? '&force=1' : ''
            }`;
        const res = await fetch(url, { cache: 'no-store' });
        if (seq !== loadSeqRef.current) return;
        if (res.ok) {
          const payload: CookPayload = await res.json();
          if (seq !== loadSeqRef.current) return;
          setLoadError(false);
          updateData(payload);
          const payloadRecipes = payload.recipes ?? [];
          if (payload.steps.length > 0) {
            const firstUndone =
              payload.steps.find((s) => !payload.doneStepIds.includes(s.id)) ||
              payload.steps[0];
            setPinnedRecipe((prev) =>
              prev &&
              (payload.steps.some((s) => s.recipeId === prev.recipeId) ||
                payloadRecipes.some((r) => r.id === prev.recipeId))
                ? prev
                : { recipeId: firstUndone.recipeId, focusStepIdx: firstUndone.stepIdx },
            );
          } else if (payloadRecipes.length > 0) {
            setPinnedRecipe((prev) =>
              prev && payloadRecipes.some((r) => r.id === prev.recipeId)
                ? prev
                : { recipeId: payloadRecipes[0].id, focusStepIdx: null },
            );
          } else {
            setPinnedRecipe(null);
          }
          if (force) onToast('Timesheet regenerated');
        } else {
          if (!silent) setLoadError(true);
          if (force) onToast('Could not rebuild cooking plan — try again');
        }
      } catch {
        if (seq === loadSeqRef.current) {
          if (!silent) setLoadError(true);
          if (force) onToast('Could not rebuild cooking plan — try again');
        }
      } finally {
        if (seq === loadSeqRef.current) {
          inFlightRef.current = false;
          if (!silent) setLoading(false);
          setRegenerating(false);
        }
      }
    },
    [activeProjectId, shareToken, onToast, updateData],
  );

  useEffect(() => {
    inFlightRef.current = false;
    const alreadyFresh = Boolean(
      matchingInitial &&
        matchingInitial.projectId === activeProjectId &&
        (!matchingInitial.recipeIdsHash || matchingInitial.recipeIdsHash === recipeHash),
    );
    if (alreadyFresh && matchingInitial) {
      setData(matchingInitial);
      setLoading(false);
      setLoadError(false);
    } else if (
      dataRef.current &&
      (dataRef.current.projectId !== activeProjectId ||
        (dataRef.current.recipeIdsHash && dataRef.current.recipeIdsHash !== recipeHash))
    ) {
      setData(null);
      setLoading(true);
    }
    load(false, alreadyFresh);
    const onFocus = () => {
      if (dataRef.current) load(false, true);
    };
    window.addEventListener('focus', onFocus);
    const poll = setInterval(() => {
      if (dataRef.current) load(false, true);
    }, 20000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, activeProjectId, recipeHash]);

  // Release Screen Wake Lock on unmount
  useEffect(() => {
    return () => {
      wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
    };
  }, []);

  async function toggleWakeLock() {
    if (wakeActive) {
      await wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
      setWakeActive(false);
      onToast('Screen sleep normal');
      return;
    }
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
      };
      if (!nav.wakeLock) {
        onToast('Wake Lock not supported in this browser');
        return;
      }
      const lock = await nav.wakeLock.request('screen');
      wakeRef.current = lock;
      setWakeActive(true);
      onToast('Keeping screen awake');
    } catch {
      onToast('Could not enable Wake Lock');
    }
  }

  async function shiftStart(deltaMin: number) {
    if (!data) return;
    const total = ((data.startHour * 60 + data.startMin + deltaMin) % 1440 + 1440) % 1440;
    const nextH = Math.floor(total / 60);
    const nextM = total % 60;
    updateData({ ...data, startHour: nextH, startMin: nextM });
    const url = shareToken
      ? `/api/share/${encodeURIComponent(shareToken)}/cook`
      : `/api/projects/${encodeURIComponent(data.projectId)}`;
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startHour: nextH, startMin: nextM }),
    }).catch(() => {});
  }

  async function toggleStepDone(stepId: string) {
    if (!data) return;
    const isDone = data.doneStepIds.includes(stepId);
    const nextDoneIds = isDone
      ? data.doneStepIds.filter((x) => x !== stepId)
      : [...data.doneStepIds, stepId];
    updateData({ ...data, doneStepIds: nextDoneIds });

    const url = shareToken
      ? `/api/share/${encodeURIComponent(shareToken)}/cook`
      : '/api/cook/timesheet';
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: data.projectId, stepId, done: !isDone }),
    }).catch(() => {});
  }

  function handleRecipeClick(recipeId: number) {
    setPinnedRecipe({ recipeId, focusStepIdx: null });
    // On mobile (< 860px), also open the Recipe bottom sheet
    if (typeof window !== 'undefined' && window.innerWidth < 860) {
      onOpenRecipeMobile(recipeId, null);
    }
  }

  function handleStepClick(recipeId: number, stepIdx: number) {
    setPinnedRecipe({ recipeId, focusStepIdx: stepIdx });
    // On mobile (< 860px), also open the Recipe bottom sheet
    if (typeof window !== 'undefined' && window.innerWidth < 860) {
      onOpenRecipeMobile(recipeId, stepIdx);
    }
  }

  const dataMatchesProject =
    Boolean(data) &&
    data!.projectId === activeProjectId &&
    Array.isArray(data!.recipes) &&
    (Boolean(shareToken) ||
      computeRecipeIdsHash(data!.recipes.map((r) => r.id)) === recipeHash);
  const projectRecipes = dataMatchesProject ? data!.recipes! : activeProjectRecipes;
  const recipeTitleById = new Map<number, string>();
  for (const r of activeProjectRecipes) {
    recipeTitleById.set(r.id, r.title);
  }
  for (const r of projectRecipes) {
    recipeTitleById.set(r.id, r.title);
  }

  const recipesSection = (
    <section className="cook-section">
      <h2 className="cook-section-title">Recipes in Project</h2>
      {projectRecipes.length === 0 ? (
        loading && !data ? (
          <div className="skel" style={{ height: 64 }} />
        ) : (
          <div className="empty-msg">
            {shareToken
              ? 'No recipes in this project yet.'
              : 'Add recipes in Projects to see them here.'}
          </div>
        )
      ) : (
        <div className="cook-recipes-list">
          {projectRecipes.map((r) => {
            const meta = [
              formatSourceLabel(r.author, r.sourceSite),
              fmtMinutes(r.totalMinutes),
              r.rating ? `${r.rating}★` : null,
            ]
              .filter(Boolean)
              .join(' · ');
            const isPinned = pinnedRecipe?.recipeId === r.id;
            return (
              <button
                key={r.id}
                type="button"
                className={`cook-recipe-row ${isPinned ? 'is-active' : ''}`}
                onClick={() => handleRecipeClick(r.id)}
              >
                <div className="cook-recipe-info">
                  <div className="cook-recipe-title">
                    <span>{r.title}</span>
                    {r.adjustedSummary && (
                      <span className="adjusted-pill" title={r.adjustedSummary}>
                        Adjusted
                      </span>
                    )}
                  </div>
                  {meta && <div className="cook-recipe-meta">{meta}</div>}
                  {r.adjustedSummary && (
                    <div className="cook-recipe-adjusted-note">{r.adjustedSummary}</div>
                  )}
                </div>
                <span className="cook-recipe-chev" aria-hidden="true">
                  {IC.chev}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );

  const cookingPlanBody = (() => {
    if (loading && !data) {
      return (
        <div>
          <p className="card-meta" style={{ marginBottom: 16 }}>
            Building your cooking plan… Coordinating oven temperatures, parallel simmers, and resting times across your active recipes.
          </p>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skel" style={{ height: 84, marginBottom: 12 }} />
          ))}
        </div>
      );
    }

    if (!data) {
      return (
        <div className="empty-msg">
          <div style={{ marginBottom: 10 }}>
            {loadError
              ? 'Cooking plan took too long or failed to load.'
              : 'Could not load cooking plan.'}
          </div>
          <button
            type="button"
            className="btn-small"
            onClick={() => load(false, false)}
          >
            {IC.refresh}
            <span>Try again</span>
          </button>
        </div>
      );
    }

    const steps = data.steps;
    const firstUndone = steps.findIndex((s) => !data.doneStepIds.includes(s.id));
    const endOff = steps.length ? steps[steps.length - 1].offset + 5 : 0;

    if (steps.length === 0) {
      return (
        <div className="empty-msg">
          {shareToken
            ? 'No cooking plan yet.'
            : 'Add recipes in your active project to synthesize an interleaved cooking plan.'}
        </div>
      );
    }

    return (
      <>
        <div className="cook-subbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono" style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>
              {fmtWall(data.startHour, data.startMin, 0)} →{' '}
              {fmtWall(data.startHour, data.startMin, endOff)}
            </span>
            <div className="time-shift">
              <button
                type="button"
                className="shift-btn"
                onClick={() => shiftStart(-30)}
                aria-label="Earlier 30m"
              >
                −
              </button>
              <button
                type="button"
                className="shift-btn"
                onClick={() => shiftStart(30)}
                aria-label="Later 30m"
              >
                +
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className={`btn-small ${wakeActive ? 'yellow' : ''}`}
              onClick={toggleWakeLock}
            >
              {IC.sun}
              <span>{wakeActive ? 'Awake' : 'Wake'}</span>
            </button>
            {!shareToken && (
              <button
                type="button"
                className="btn-small"
                disabled={regenerating}
                onClick={() => load(true)}
                title="Regenerate cooking plan"
              >
                {IC.refresh}
                <span>{regenerating ? 'Building…' : 'Rebuild'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="timeline">
          {steps.map((st, idx) => {
            const done = data.doneStepIds.includes(st.id);
            const curr = idx === firstUndone;
            const clock = fmtWall(data.startHour, data.startMin, st.offset);
            const recipeTitle =
              recipeTitleById.get(st.recipeId) || st.recipeTitle || st.recipeShort;

            if (done) {
              return (
                <div key={st.id} className="ts-row is-done">
                  <div
                    className="ts-top"
                    onClick={() => handleStepClick(st.recipeId, st.stepIdx)}
                  >
                    <span className="ts-dish">{recipeTitle}</span>
                    <span className="ts-clock">{clock}</span>
                  </div>
                  <div className="ts-main" style={{ alignItems: 'center' }}>
                    <button
                      type="button"
                      className="check-box is-checked"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStepDone(st.id);
                      }}
                      aria-label="Unmark done"
                    >
                      {IC.check}
                    </button>
                    <div
                      className="ts-body"
                      onClick={() => handleStepClick(st.recipeId, st.stepIdx)}
                    >
                      <span className="ts-title">{st.title}</span>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div key={st.id} className={`ts-row ${curr ? 'is-current' : ''}`}>
                <div
                  className="ts-top"
                  onClick={() => handleStepClick(st.recipeId, st.stepIdx)}
                >
                  <span className="ts-dish">{recipeTitle}</span>
                  <span className="ts-clock">{clock}</span>
                </div>
                <div className="ts-main">
                  <button
                    type="button"
                    className="check-box"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleStepDone(st.id);
                    }}
                    aria-label="Mark done"
                  />
                  <div
                    className="ts-body"
                    onClick={() => handleStepClick(st.recipeId, st.stepIdx)}
                  >
                    <div className="ts-title">{st.title}</div>
                    {st.desc && <div className="ts-desc">{st.desc}</div>}
                    {st.timers && st.timers.length > 0 && (
                      <div
                        className="ts-timers"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {st.timers.map((tm, ti) => {
                          const live = timers.find((x) => x.label === tm.label);
                          const cls = live
                            ? live.status === 'done'
                              ? 'is-done'
                              : 'is-running'
                            : '';
                          const txt = live
                            ? live.status === 'done'
                              ? 'Done'
                              : fmtClock(getRemainingSec(live, nowMs))
                            : fmtDur(tm.sec);
                          return (
                            <button
                              key={`${st.id}-tm-${ti}`}
                              type="button"
                              className={`timer-chip ${cls}`}
                              onClick={() =>
                                onStartTimer({
                                  label: tm.label,
                                  sec: tm.sec,
                                  recipeId: st.recipeId,
                                  stepIdx: st.stepIdx,
                                })
                              }
                            >
                              {IC.timer} <span>{txt}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  })();

  const timelineContent = (
    <>
      {recipesSection}
      <section className="cook-section">
        <h2 className="cook-section-title">Cooking Plan</h2>
        {cookingPlanBody}
      </section>
    </>
  );

  return (
    <>
      {/* Mobile: single scrollable timesheet */}
      <div className="mobile-only screen">{timelineContent}</div>

      {/* Tablet / Desktop: Timesheet left + Pinned Live Recipe right */}
      <div className="desktop-only split-view">
        <div className="cook-split-left">{timelineContent}</div>
        <div className="cook-split-right">
          {pinnedRecipe ? (
            <RecipeView
              recipeId={pinnedRecipe.recipeId}
              projectId={activeProjectId}
              inProject={activeProjectRecipeIds.includes(pinnedRecipe.recipeId)}
              focusStepIdx={pinnedRecipe.focusStepIdx}
              cachedRecipe={
                recipeCache?.[
                  recipeCacheKey(
                    pinnedRecipe.recipeId,
                    activeProjectRecipeIds.includes(pinnedRecipe.recipeId)
                      ? activeProjectId
                      : null,
                  )
                ] ?? null
              }
              onCacheRecipe={onCacheRecipe}
              shareToken={shareToken}
              readOnly={Boolean(shareToken)}
              timers={timers}
              nowMs={nowMs}
              onStartTimer={onStartTimer}
              onOpenRecipe={(rid, idx) =>
                setPinnedRecipe({ recipeId: rid, focusStepIdx: idx ?? null })
              }
              onAddToActiveProject={shareToken ? undefined : onAddRecipeToActive}
              activeProjectRecipeIds={activeProjectRecipeIds}
              onRecipeUpdated={onRecipeUpdated}
              onToast={onToast}
              inline
            />
          ) : (
            <div className="sheet-body">
              <div className="kicker">Recipe</div>
              <div className="empty-msg">
                Tap any recipe or step to view its full ingredients, method, inline timers, and notes here.
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

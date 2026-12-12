'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { RecipeView } from '@/components/RecipeView';
import { getRemainingSec } from '@/components/useTimers';
import { fmtClock, fmtDur, fmtWall, computeRecipeIdsHash, recipeCacheKey } from '@/lib/format';
import type { CookPayload, KitchenTimer, RecipeDetail, RecipeSummary } from '@/lib/types';

interface CookViewProps {
  activeProjectId: string;
  projectTitle?: string;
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
  onOpenTimers?: () => void;
  jumpTarget?: { recipeId: number; focusStepIdx: number | null; seq: number } | null;
  onOpenRecipeMobile: (recipeId: number, focusStepIdx?: number | null) => void;
  onAddRecipeToActive?: (recipeId: number) => void;
  onRecipeUpdated?: (recipe: RecipeDetail, projectId?: string | null) => void;
  onToast: (msg: string) => void;
}

export function CookView({
  activeProjectId,
  projectTitle,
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
  onOpenTimers,
  jumpTarget,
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
  const [wakeSupported, setWakeSupported] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const wakeRef = useRef<{
    release: () => Promise<void>;
    addEventListener?: (ev: 'release', cb: () => void) => void;
  } | null>(null);
  const wakeWantedRef = useRef(false);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 860px)');
    setIsDesktop(mq.matches);
    setWakeSupported(typeof navigator !== 'undefined' && 'wakeLock' in navigator);
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (jumpTarget) {
      setPinnedRecipe({ recipeId: jumpTarget.recipeId, focusStepIdx: jumpTarget.focusStepIdx });
    }
  }, [jumpTarget]);

  useEffect(() => {
    setConfirmRebuild(false);
    setShiftOpen(false);
    if (confirmTimerRef.current) {
      clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, [activeProjectId]);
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

  // Release Screen Wake Lock on unmount & re-acquire when returning to tab
  const acquireWake = useCallback(
    async (silent = false) => {
      try {
        const nav = navigator as unknown as {
          wakeLock?: {
            request: (type: 'screen') => Promise<{
              release: () => Promise<void>;
              addEventListener?: (ev: 'release', cb: () => void) => void;
            }>;
          };
        };
        if (!nav.wakeLock) {
          if (!silent) onToast('Keep-on not supported in this browser');
          return;
        }
        const lock = await nav.wakeLock.request('screen');
        wakeRef.current = lock;
        setWakeActive(true);
        lock.addEventListener?.('release', () => {
          wakeRef.current = null;
          setWakeActive(false);
        });
        if (!silent) onToast('Keeping screen on');
      } catch {
        setWakeActive(false);
        if (!silent) onToast('Could not keep screen on');
      }
    },
    [onToast],
  );

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && wakeWantedRef.current && !wakeRef.current) {
        acquireWake(true);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      wakeWantedRef.current = false;
      wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    };
  }, [acquireWake]);

  async function toggleWakeLock() {
    if (wakeActive || wakeWantedRef.current) {
      wakeWantedRef.current = false;
      await wakeRef.current?.release().catch(() => {});
      wakeRef.current = null;
      setWakeActive(false);
      onToast('Screen sleep normal');
      return;
    }
    wakeWantedRef.current = true;
    await acquireWake(false);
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

  const dishIndexById = new Map<number, number>();
  projectRecipes.forEach((r, idx) => {
    dishIndexById.set(r.id, idx % 4);
  });

  const showRecipeStrip = projectRecipes.length > 0 && !(isDesktop && projectRecipes.length === 1);
  const recipesSection = showRecipeStrip ? (
    <div className="cook-recipe-strip-wrap">
      <nav className="cook-recipe-strip" aria-label="Recipes in project">
        {projectRecipes.map((r, idx) => {
          const isPinned = pinnedRecipe?.recipeId === r.id;
          return (
            <button
              key={r.id}
              type="button"
              className={`cook-recipe-pill ${isPinned ? 'is-active' : ''}`}
              onClick={() => handleRecipeClick(r.id)}
              title={r.adjustedSummary || r.title}
            >
              <span className="dish-dot" data-dish={idx % 4} aria-hidden="true" />
              <span className="cook-recipe-pill-label">{r.title}</span>
              {r.adjustedSummary && (
                <span className="adjusted-mark" aria-label="Adjusted">
                  {IC.sparkles}
                </span>
              )}
              <span className="cook-recipe-pill-chev mobile-only" aria-hidden="true">
                ›
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  ) : null;

  const cookingPlanBody = (() => {
    if (activeProjectRecipeIds.length === 0 && projectRecipes.length === 0) {
      return (
        <div className="empty-msg">
          {shareToken
            ? 'No recipes in this project yet.'
            : 'Add recipes in Projects to build a cooking plan.'}
        </div>
      );
    }

    if (loading && !data) {
      return (
        <div>
          <p className="card-meta" style={{ marginBottom: 14 }}>
            Building plan…
          </p>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skel" style={{ height: 78, marginBottom: 10 }} />
          ))}
        </div>
      );
    }

    if (!data) {
      return (
        <div className="empty-msg">
          <div style={{ marginBottom: 10 }}>
            {loadError ? 'Could not load cooking plan.' : 'No cooking plan available.'}
          </div>
          <button type="button" className="btn-small" onClick={() => load(false, false)}>
            {IC.refresh}
            <span>Try again</span>
          </button>
        </div>
      );
    }

    const steps = data.steps;
    const firstUndone = steps.findIndex((s) => !data.doneStepIds.includes(s.id));
    const doneCount = steps.filter((s) => data.doneStepIds.includes(s.id)).length;
    const endOff = steps.length ? steps[steps.length - 1].offset + 5 : 0;

    if (steps.length === 0) {
      return (
        <div className="empty-msg">
          {shareToken ? 'No cooking plan yet.' : 'Add recipes in Projects to build a cooking plan.'}
        </div>
      );
    }

    return (
      <>
        <div className="cook-subbar">
          <div className="cook-subbar-left">
            <button
              type="button"
              className={`cook-window-btn ${shiftOpen ? 'is-open' : ''}`}
              aria-expanded={shiftOpen}
              onClick={() => setShiftOpen((v) => !v)}
              title="Tap to adjust start time"
            >
              <span>
                {fmtWall(data.startHour, data.startMin, 0)} →{' '}
                {fmtWall(data.startHour, data.startMin, endOff)}
              </span>
              <span className={`plan-bar-chev ${shiftOpen ? 'is-open' : ''}`} aria-hidden="true">
                {IC.chev}
              </span>
            </button>
            {shiftOpen && (
              <div className="time-shift">
                <button
                  type="button"
                  className="shift-btn"
                  onClick={() => shiftStart(-30)}
                  aria-label="Start 30 minutes earlier"
                >
                  −30m
                </button>
                <button
                  type="button"
                  className="shift-btn"
                  onClick={() => shiftStart(30)}
                  aria-label="Start 30 minutes later"
                >
                  +30m
                </button>
              </div>
            )}
            <span className={`cook-progress mono ${doneCount === steps.length ? 'is-complete' : ''}`}>
              {doneCount === steps.length ? '✓ All done' : `${doneCount}/${steps.length}`}
            </span>
          </div>

          <div className="cook-subbar-right">
            {!isDesktop && wakeSupported && (
              <button
                type="button"
                className={`btn-small ${wakeActive ? 'yellow' : 'ghost'}`}
                onClick={toggleWakeLock}
              >
                {IC.sun}
                <span>{wakeActive ? 'Screen on' : 'Keep on'}</span>
              </button>
            )}
            {onOpenTimers && timers.length === 0 && (
              <button
                type="button"
                className="btn-small ghost mobile-only"
                onClick={onOpenTimers}
                aria-label="Timers"
              >
                {IC.timer}
                <span>Timers</span>
              </button>
            )}
          </div>
        </div>

        <div className="timeline">
          {steps.map((st, idx) => {
            const done = data.doneStepIds.includes(st.id);
            const curr = idx === firstUndone;
            const inspected =
              isDesktop &&
              pinnedRecipe?.recipeId === st.recipeId &&
              pinnedRecipe?.focusStepIdx === st.stepIdx;
            const clock = fmtWall(data.startHour, data.startMin, st.offset);
            const recipeTitle =
              recipeTitleById.get(st.recipeId) || st.recipeTitle || st.recipeShort;
            const dishIdx = dishIndexById.get(st.recipeId) ?? 0;

            if (done) {
              return (
                <div key={st.id} className={`ts-row is-done ${inspected ? 'is-inspected' : ''}`}>
                  <div className="ts-main">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={true}
                      className="ts-check-hit"
                      onClick={() => toggleStepDone(st.id)}
                      aria-label={`Unmark ${st.title} done`}
                    >
                      <span className="check-box is-checked" aria-hidden="true">
                        {IC.check}
                      </span>
                    </button>
                    <div className="ts-body">
                      <button
                        type="button"
                        className="ts-step-trigger"
                        onClick={() => handleStepClick(st.recipeId, st.stepIdx)}
                      >
                        <span className="ts-title">{st.title}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={st.id}
                className={`ts-row ${curr ? 'is-current' : ''} ${inspected ? 'is-inspected' : ''}`}
              >
                <div className="ts-main">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={false}
                    className="ts-check-hit"
                    onClick={() => toggleStepDone(st.id)}
                    aria-label={`Mark ${st.title} done`}
                  >
                    <span className="check-box" aria-hidden="true" />
                  </button>
                  <div className="ts-body">
                    <button
                      type="button"
                      className="ts-step-trigger"
                      onClick={() => handleStepClick(st.recipeId, st.stepIdx)}
                    >
                      <div className="ts-top">
                        {curr && <span className="ts-now-pill">Now</span>}
                        <span className="ts-clock">{clock}</span>
                        {projectRecipes.length > 1 && (
                          <>
                            <span className="ts-sep" aria-hidden="true">·</span>
                            <span className="ts-dish">
                              <span className="dish-dot" data-dish={dishIdx} aria-hidden="true" />
                              <span>{recipeTitle}</span>
                            </span>
                          </>
                        )}
                      </div>
                      <div className="ts-title">{st.title}</div>
                      {st.desc && <div className="ts-desc">{st.desc}</div>}
                    </button>
                    {st.timers && st.timers.length > 0 && (
                      <div className="ts-timers">
                        {st.timers.map((tm, ti) => {
                          const live =
                            timers.find((x) => x.label === tm.label && x.status !== 'done') ??
                            timers.find((x) => x.label === tm.label);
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
                              {IC.timer} <span suppressHydrationWarning>{txt}</span>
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

        {!shareToken && (
          <div className="cook-footer-actions">
            <button
              type="button"
              className={confirmRebuild ? 'btn-small primary' : 'link-btn'}
              disabled={regenerating}
              onClick={() => {
                if (!confirmRebuild) {
                  setConfirmRebuild(true);
                  if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
                  confirmTimerRef.current = setTimeout(() => setConfirmRebuild(false), 4000);
                  return;
                }
                if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
                setConfirmRebuild(false);
                load(true);
              }}
            >
              {regenerating ? 'Rebuilding…' : confirmRebuild ? 'Confirm rebuild' : 'Rebuild plan'}
            </button>
          </div>
        )}
      </>
    );
  })();

  const timelineContent = (
    <>
      <header className="cook-page-head">
        <h1 className="h1">{projectTitle || 'Cooking Plan'}</h1>
        {recipesSection}
      </header>
      <section>{cookingPlanBody}</section>
    </>
  );

  return (
    <div className="split-view">
      <div className="cook-split-left">{timelineContent}</div>
      <div className="cook-split-right desktop-only">
        {isDesktop ? (
          pinnedRecipe ? (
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
              <div className="empty-msg">Select a recipe or step.</div>
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}

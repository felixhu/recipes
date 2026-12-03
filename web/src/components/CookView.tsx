'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { RecipeView } from '@/components/RecipeView';
import { getRemainingSec } from '@/components/useTimers';
import { fmtClock, fmtDur, fmtWall } from '@/lib/format';
import type { CookPayload, KitchenTimer, RecipeDetail } from '@/lib/types';

interface CookViewProps {
  activeProjectId: string;
  activeProjectRecipeIds: number[];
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
  onRecipeUpdated?: (recipe: RecipeDetail) => void;
  onToast: (msg: string) => void;
}

export function CookView({
  activeProjectId,
  activeProjectRecipeIds,
  shareToken,
  timers,
  nowMs,
  onStartTimer,
  onOpenRecipeMobile,
  onAddRecipeToActive,
  onRecipeUpdated,
  onToast,
}: CookViewProps) {
  const [data, setData] = useState<CookPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [pinnedRecipe, setPinnedRecipe] = useState<{
    recipeId: number;
    focusStepIdx: number | null;
  } | null>(null);
  const [wakeActive, setWakeActive] = useState(false);
  const wakeRef = useRef<{ release: () => Promise<void> } | null>(null);

  const load = useCallback(
    async (force = false, silent = false) => {
      if (force) setRegenerating(true);
      else if (!silent) setLoading(true);
      try {
        const url = shareToken
          ? `/api/share/${encodeURIComponent(shareToken)}/cook`
          : `/api/cook/timesheet?projectId=${encodeURIComponent(activeProjectId)}${
              force ? '&force=1' : ''
            }`;
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) {
          const payload: CookPayload = await res.json();
          setData(payload);
          if (payload.steps.length > 0) {
            const firstUndone =
              payload.steps.find((s) => !payload.doneStepIds.includes(s.id)) ||
              payload.steps[0];
            setPinnedRecipe((prev) =>
              prev && payload.steps.some((s) => s.recipeId === prev.recipeId)
                ? prev
                : { recipeId: firstUndone.recipeId, focusStepIdx: firstUndone.stepIdx },
            );
          } else {
            setPinnedRecipe(null);
          }
          if (force) onToast('Timesheet regenerated');
        }
      } finally {
        if (!silent) setLoading(false);
        setRegenerating(false);
      }
    },
    [activeProjectId, shareToken, onToast],
  );

  useEffect(() => {
    load(false);
    const onFocus = () => load(false, true);
    window.addEventListener('focus', onFocus);
    const poll = setInterval(() => load(false, true), 20000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(poll);
    };
  }, [load, activeProjectRecipeIds.join(',')]);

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
    setData({ ...data, startHour: nextH, startMin: nextM });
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
    setData({ ...data, doneStepIds: nextDoneIds });

    const url = shareToken
      ? `/api/share/${encodeURIComponent(shareToken)}/cook`
      : '/api/cook/timesheet';
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: data.projectId, stepId, done: !isDone }),
    }).catch(() => {});
  }

  function handleStepClick(recipeId: number, stepIdx: number) {
    setPinnedRecipe({ recipeId, focusStepIdx: stepIdx });
    // On mobile (< 860px), also open the Recipe bottom sheet
    if (typeof window !== 'undefined' && window.innerWidth < 860) {
      onOpenRecipeMobile(recipeId, stepIdx);
    }
  }

  const timelineContent = (() => {
    if (loading && !data) {
      return (
        <div>
          <div className="kicker">Cook</div>
          <div className="h1">Building your timesheet…</div>
          <p className="card-meta" style={{ marginBottom: 18 }}>
            Coordinating oven temperatures, parallel simmers, and resting times across your active recipes.
          </p>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skel" style={{ height: 84, marginBottom: 12 }} />
          ))}
        </div>
      );
    }

    if (!data) {
      return <div className="empty-msg">Could not load cooking timesheet.</div>;
    }

    const steps = data.steps;
    const firstUndone = steps.findIndex((s) => !data.doneStepIds.includes(s.id));
    const endOff = steps.length ? steps[steps.length - 1].offset + 5 : 0;

    return (
      <>
        <div className="kicker">Cook</div>
        <h1 className="h1">{data.projectTitle}</h1>

        {steps.length === 0 ? (
          <div className="empty-msg">
            {shareToken
              ? `No recipes in ${data.projectTitle} yet.`
              : 'Add recipes in your active project to synthesize an interleaved cooking timesheet.'}
          </div>
        ) : (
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
                    title="Regenerate timesheet"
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

                if (done) {
                  return (
                    <div key={st.id} className="ts-row is-done">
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
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'baseline',
                            gap: 10,
                          }}
                        >
                          <span className="ts-title">{st.title}</span>
                          <span className="mono muted" style={{ fontSize: 11, flex: 'none' }}>
                            {clock}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={st.id} className={`ts-row ${curr ? 'is-current' : ''}`}>
                    <div className="ts-top">
                      <span className="ts-clock">{clock}</span>
                      <span className="ts-dish">{st.recipeShort}</span>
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
        )}
      </>
    );
  })();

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
              focusStepIdx={pinnedRecipe.focusStepIdx}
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
                Tap any step on the timesheet to view its full ingredients, method, inline timers, and notes here.
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

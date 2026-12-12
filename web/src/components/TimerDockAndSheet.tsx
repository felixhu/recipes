'use client';

import { useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { getRemainingSec } from '@/components/useTimers';
import { fmtClock } from '@/lib/format';
import type { KitchenTimer } from '@/lib/types';

interface TimerDockProps {
  timers: KitchenTimer[];
  nowMs: number;
  inSidebar?: boolean;
  onOpenSheet: () => void;
  onAddMinutes: (id: string, min: number) => void;
  onDelete: (id: string) => void;
}

export function TimerDock({
  timers,
  nowMs,
  inSidebar = false,
  onOpenSheet,
  onAddMinutes,
  onDelete,
}: TimerDockProps) {
  if (!timers.length) return null;

  const ring = timers.find((t) => t.status === 'done');
  const ringingCount = timers.filter((t) => t.status === 'done').length;
  const next =
    ring ||
    timers
      .filter((t) => t.status === 'running')
      .sort((a, b) => getRemainingSec(a, nowMs) - getRemainingSec(b, nowMs))[0] ||
    timers[0];
  const more = timers.length - 1;

  if (ring) {
    return (
      <div className={`timer-dock-wrap ${inSidebar ? 'in-sidebar' : ''}`}>
        <div className="timer-dock is-ringing" role="alert">
          <button type="button" className="timer-dock-left" onClick={onOpenSheet}>
            <span className="live-dot" />
            <span className="timer-dock-label">{ring.label} · Done</span>
            {more > 0 && (
              <span className="timer-more">
                {ringingCount > 1 ? `+${ringingCount - 1} done` : `+${more}`}
              </span>
            )}
          </button>
          <div className="timer-dock-ring-actions">
            <button
              type="button"
              className="timer-ring-btn"
              onClick={() => onAddMinutes(ring.id, 2)}
            >
              +2 min
            </button>
            <button
              type="button"
              className="timer-ring-btn is-dismiss"
              onClick={() => onDelete(ring.id)}
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>
    );
  }

  const rem = getRemainingSec(next, nowMs);

  return (
    <div className={`timer-dock-wrap ${inSidebar ? 'in-sidebar' : ''}`}>
      <button type="button" className="timer-dock" onClick={onOpenSheet}>
        <span className="timer-dock-left">
          <span
            className="live-dot"
            style={
              next.status === 'running'
                ? undefined
                : { background: '#e8b866', animation: 'none' }
            }
          />
          <span className="timer-dock-label">{next.label}</span>
        </span>
        <span className="timer-dock-right">
          <span className="timer-dock-clock" suppressHydrationWarning>
            {fmtClock(rem)}
          </span>
          {more > 0 && <span className="timer-more">+{more}</span>}
        </span>
      </button>
    </div>
  );
}

interface TimerSheetProps {
  timers: KitchenTimer[];
  nowMs: number;
  onClose: () => void;
  onToggle: (id: string) => void;
  onAddMinutes: (id: string, min: number) => void;
  onDelete: (id: string) => void;
  onStartPreset: (label: string, sec: number) => void;
  onJumpToRecipe: (recipeId: number, stepIdx: number | null) => void;
}

export function TimerSheet({
  timers,
  nowMs,
  onClose,
  onToggle,
  onAddMinutes,
  onDelete,
  onStartPreset,
  onJumpToRecipe,
}: TimerSheetProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [customMinutes, setCustomMinutes] = useState('');
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    };
  }, [onClose]);

  const fmtEnd = (sec: number) => {
    const d = new Date(nowMs + sec * 1000);
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  };

  function uniqueLabel(base: string): string {
    const existing = new Set(timers.map((t) => t.label));
    if (!existing.has(base)) return base;
    let n = 2;
    while (existing.has(`${base} #${n}`)) n++;
    return `${base} #${n}`;
  }

  const parsedCustom = customMinutes.trim() ? Number(customMinutes) : NaN;
  const roundedCustom = Number.isFinite(parsedCustom) ? Math.round(parsedCustom) : NaN;
  const customValid = Number.isFinite(roundedCustom) && roundedCustom >= 1 && roundedCustom <= 720;
  const customTooHigh = Number.isFinite(roundedCustom) && roundedCustom > 720;

  function handlePreset(min: number) {
    onStartPreset(uniqueLabel(`${min} min timer`), min * 60);
    bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customValid) return;
    onStartPreset(uniqueLabel(`${roundedCustom} min timer`), roundedCustom * 60);
    setCustomMinutes('');
    customInputRef.current?.blur();
    bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleRequestDelete(id: string) {
    if (confirmDeleteId === id) {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      setConfirmDeleteId(null);
      onDelete(id);
      return;
    }
    setConfirmDeleteId(id);
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = setTimeout(() => setConfirmDeleteId(null), 3500);
  }

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer" role="dialog" aria-modal="true" aria-label="Timers">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div className="h2">Timers</div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
            {IC.close}
          </button>
        </div>

        <div className="sheet-body" ref={bodyRef}>
          {timers.length === 0 ? (
            <div className="empty-msg" style={{ padding: '4px 0 8px' }}>
              No active timers.
            </div>
          ) : (
            <div className="timer-list">
              {timers.map((t) => {
                const rem = getRemainingSec(t, nowMs);
                const pct =
                  t.totalSec > 0
                    ? Math.min(100, Math.max(0, Math.round(((t.totalSec - rem) / t.totalSec) * 100)))
                    : 100;
                const isDone = t.status === 'done';
                const isPaused = t.status === 'paused';
                const cls = isDone ? 'is-ringing' : isPaused ? 'is-paused' : '';
                const statusTxt = isDone
                  ? 'Done'
                  : isPaused
                  ? 'Paused'
                  : `Ends ${fmtEnd(rem)}`;
                const confirming = confirmDeleteId === t.id;

                return (
                  <div key={t.id} className={`timer-card ${cls}`}>
                    <div className="timer-card-head">
                      {t.recipeId ? (
                        <button
                          type="button"
                          className="timer-card-title"
                          onClick={() => onJumpToRecipe(t.recipeId!, t.stepIdx)}
                        >
                          {t.label}{' '}
                          <span style={{ opacity: 0.45, fontWeight: 400 }}>›</span>
                        </button>
                      ) : (
                        <div className="timer-card-title static">{t.label}</div>
                      )}
                      {!isDone && (
                        confirming ? (
                          <button
                            type="button"
                            className="btn-small primary"
                            onClick={() => handleRequestDelete(t.id)}
                          >
                            Cancel?
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="timer-del-btn"
                            onClick={() => handleRequestDelete(t.id)}
                            aria-label="Cancel timer"
                          >
                            {IC.close}
                          </button>
                        )
                      )}
                    </div>

                    <div className="timer-readout">
                      <div className="timer-big" suppressHydrationWarning>
                        {isDone ? '00:00' : fmtClock(rem)}
                      </div>
                      <span className="timer-status-txt" suppressHydrationWarning>
                        {statusTxt}
                      </span>
                    </div>

                    {!isDone && (
                      <div className="timer-bar-track">
                        <div className="timer-bar-fill" style={{ width: `${pct}%` }} />
                      </div>
                    )}

                    <div className="timer-card-foot">
                      {isDone ? (
                        <>
                          <button
                            type="button"
                            className="btn-small ink"
                            onClick={() => onDelete(t.id)}
                          >
                            Dismiss
                          </button>
                          <div className="timer-nudge-group">
                            <button
                              type="button"
                              className="nudge-btn"
                              onClick={() => onAddMinutes(t.id, 2)}
                            >
                              +2 min
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={`btn-small ${isPaused ? 'primary' : ''}`}
                            onClick={() => onToggle(t.id)}
                          >
                            {isPaused ? 'Resume' : 'Pause'}
                          </button>
                          <div className="timer-nudge-group">
                            <button
                              type="button"
                              className="nudge-btn"
                              onClick={() => onAddMinutes(t.id, 1)}
                            >
                              +1m
                            </button>
                            <button
                              type="button"
                              className="nudge-btn"
                              onClick={() => onAddMinutes(t.id, 5)}
                            >
                              +5m
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="new-timer-section">
            <span className="kicker">Start new timer</span>
            <div className="preset-grid">
              {[5, 10, 15, 30].map((min) => (
                <button
                  key={min}
                  type="button"
                  className="preset-btn"
                  onClick={() => handlePreset(min)}
                >
                  {min} min
                </button>
              ))}
            </div>
            <form className="timer-custom-form" onSubmit={handleCustomSubmit}>
              <input
                ref={customInputRef}
                type="number"
                min={1}
                max={720}
                inputMode="numeric"
                className="timer-custom-input mono"
                placeholder="Custom minutes…"
                value={customMinutes}
                onChange={(e) => setCustomMinutes(e.target.value)}
              />
              <button
                type="submit"
                className="btn-small primary"
                disabled={!customValid}
              >
                Start
              </button>
            </form>
            {customTooHigh && (
              <div className="card-meta" style={{ marginTop: 6 }}>
                Max 720 min (12h)
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

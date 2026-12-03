'use client';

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
        <div className="timer-dock is-ringing" onClick={onOpenSheet} role="button" tabIndex={0}>
          <div className="timer-dock-left">
            <span className="live-dot" />
            <span className="timer-dock-label">{ring.label} · Done</span>
          </div>
          <div
            className="timer-dock-right"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn-small"
              onClick={() => onAddMinutes(ring.id, 2)}
            >
              +2m
            </button>
            <button
              type="button"
              className="btn-small ink"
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
      <div className="timer-dock" onClick={onOpenSheet} role="button" tabIndex={0}>
        <div className="timer-dock-left">
          <span
            className="live-dot"
            style={
              next.status === 'running'
                ? undefined
                : { background: 'var(--yellow)', animation: 'none' }
            }
          />
          <span className="timer-dock-label">{next.label}</span>
        </div>
        <div className="timer-dock-right">
          <span className="timer-dock-clock">{fmtClock(rem)}</span>
          {more > 0 && <span className="timer-more">+{more}</span>}
        </div>
      </div>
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
  const fmtEnd = (sec: number) => {
    const d = new Date(nowMs + sec * 1000);
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  };

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div className="h2">Timers</div>
          <button className="sheet-close" onClick={onClose} aria-label="Close">
            {IC.close}
          </button>
        </div>

        <div className="sheet-body">
          {timers.length === 0 ? (
            <div className="empty-msg" style={{ padding: '4px 0 8px' }}>
              No running timers. Tap any cook time on the timesheet, inside a recipe, or start one below.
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
                      <button
                        type="button"
                        className="timer-del-btn"
                        onClick={() => onDelete(t.id)}
                        aria-label="Cancel timer"
                      >
                        {IC.close}
                      </button>
                    </div>

                    <div className="timer-readout">
                      <div className="timer-big">{isDone ? '00:00' : fmtClock(rem)}</div>
                      <span className="timer-status-txt">{statusTxt}</span>
                    </div>

                    <div className="timer-bar-track">
                      <div
                        className="timer-bar-fill"
                        style={{ width: `${isDone ? 100 : pct}%` }}
                      />
                    </div>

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
                              style={{ borderColor: 'var(--ink)', color: 'var(--ink)' }}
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
              <button
                type="button"
                className="preset-btn"
                onClick={() => onStartPreset('5 min timer', 300)}
              >
                5 min
              </button>
              <button
                type="button"
                className="preset-btn"
                onClick={() => onStartPreset('10 min timer', 600)}
              >
                10 min
              </button>
              <button
                type="button"
                className="preset-btn"
                onClick={() => onStartPreset('15 min timer', 900)}
              >
                15 min
              </button>
              <button
                type="button"
                className="preset-btn"
                onClick={() => onStartPreset('30 min timer', 1800)}
              >
                30 min
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

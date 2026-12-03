'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtDur } from '@/lib/format';
import type { KitchenTimer } from '@/lib/types';

export function playChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [880, 1174.66, 1318.5].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const t = ctx.currentTime + i * 0.14;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.48);
    });
  } catch {
    // AudioContext blocked until user gesture
  }
}

export function getRemainingSec(t: KitchenTimer, nowMs: number): number {
  if (t.status === 'done') return 0;
  if (t.status === 'paused') return Math.max(0, t.pausedRemainingSec ?? 0);
  if (!t.endsAt) return Math.max(0, t.totalSec);
  const diff = Math.ceil((new Date(t.endsAt).getTime() - nowMs) / 1000);
  return Math.max(0, diff);
}

interface UseTimersOptions {
  localOnly?: boolean;
  storageKey?: string;
}

export function useTimers(
  initialTimers: KitchenTimer[],
  onToast: (msg: string) => void,
  options?: UseTimersOptions,
) {
  const localOnly = Boolean(options?.localOnly);
  const storageKey = options?.storageKey || '';

  const [timers, setTimers] = useState<KitchenTimer[]>(initialTimers);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const hydratedRef = useRef(!localOnly);
  const rangIdsRef = useRef<Set<string>>(
    new Set(initialTimers.filter((t) => t.status === 'done').map((t) => t.id)),
  );

  // Hydrate local-only timers from localStorage on mount
  useEffect(() => {
    if (!localOnly || !storageKey) return;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const now = Date.now();
          const normalized: KitchenTimer[] = parsed.map((t: KitchenTimer) => {
            if (t.status === 'running' && t.endsAt && new Date(t.endsAt).getTime() <= now) {
              rangIdsRef.current.add(t.id);
              return { ...t, status: 'done', pausedRemainingSec: 0 };
            }
            if (t.status === 'done') rangIdsRef.current.add(t.id);
            return t;
          });
          setTimers(normalized);
        }
      }
    } catch {
      // ignore storage errors
    } finally {
      hydratedRef.current = true;
    }
  }, [localOnly, storageKey]);

  // Persist local-only timers to localStorage whenever they change
  useEffect(() => {
    if (!localOnly || !storageKey || !hydratedRef.current) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(timers));
    } catch {
      // ignore storage errors
    }
  }, [localOnly, storageKey, timers]);

  const syncFromServer = useCallback(async () => {
    if (localOnly) return;
    try {
      const res = await fetch('/api/timers', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.timers)) {
        setTimers(data.timers);
      }
    } catch {
      // ignore transient network errors
    }
  }, [localOnly]);

  // Tick every 500ms based on real wall clock (zero drift on mobile Safari backgrounding)
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      setNowMs(now);

      setTimers((prev) => {
        let changed = false;
        const newlyDone: KitchenTimer[] = [];
        const next = prev.map((t) => {
          if (t.status === 'running' && t.endsAt && new Date(t.endsAt).getTime() <= now) {
            changed = true;
            const doneTimer: KitchenTimer = { ...t, status: 'done', pausedRemainingSec: 0 };
            if (!rangIdsRef.current.has(t.id)) {
              rangIdsRef.current.add(t.id);
              newlyDone.push(doneTimer);
            }
            return doneTimer;
          }
          return t;
        });

        if (newlyDone.length > 0) {
          playChime();
          for (const dt of newlyDone) {
            if (!localOnly) {
              fetch('/api/timers', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: dt.id, action: 'mark_done' }),
              }).catch(() => {});
            }
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              try {
                new Notification('Timer done · Kitchen', {
                  body: dt.label,
                  icon: '/icon.svg',
                });
              } catch {
                // ignore
              }
            }
          }
        }

        return changed ? next : prev;
      });
    }, 500);
    return () => clearInterval(id);
  }, [localOnly]);

  // Cross-device sync on visibility / focus + periodic poll (only when server-synced)
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
        if (!localOnly) syncFromServer();
      }
    };
    window.addEventListener('focus', onVis);
    document.addEventListener('visibilitychange', onVis);
    const poll = localOnly ? null : setInterval(syncFromServer, 15000);
    return () => {
      window.removeEventListener('focus', onVis);
      document.removeEventListener('visibilitychange', onVis);
      if (poll) clearInterval(poll);
    };
  }, [localOnly, syncFromServer]);

  const startTimer = useCallback(
    async (input: { label: string; sec: number; recipeId?: number | null; stepIdx?: number | null }) => {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }

      const now = Date.now();
      const existing = timers.find((t) => t.label === input.label && t.status !== 'done');
      if (existing) {
        if (existing.status === 'paused') {
          const rem = Math.max(1, existing.pausedRemainingSec ?? input.sec);
          const endsAt = new Date(now + rem * 1000).toISOString();
          setTimers((prev) =>
            prev.map((t) =>
              t.id === existing.id
                ? { ...t, status: 'running', endsAt, pausedRemainingSec: null }
                : t,
            ),
          );
        }
        onToast(`Running · ${input.label}`);
      } else {
        const tempId = localOnly
          ? `tmr-local-${now}-${Math.random().toString(36).slice(2, 6)}`
          : `tmr-opt-${now}`;
        const endsAt = new Date(now + input.sec * 1000).toISOString();
        setTimers((prev) => [
          {
            id: tempId,
            label: input.label,
            recipeId: input.recipeId ?? null,
            stepIdx: input.stepIdx ?? null,
            totalSec: input.sec,
            endsAt,
            pausedRemainingSec: null,
            status: 'running',
          },
          ...prev,
        ]);
        onToast(`Timer started · ${fmtDur(input.sec)}`);
      }

      if (localOnly) return;

      try {
        const res = await fetch('/api/timers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.timers)) setTimers(data.timers);
        }
      } catch {
        syncFromServer();
      }
    },
    [timers, localOnly, onToast, syncFromServer],
  );

  const toggleTimer = useCallback(
    async (id: string) => {
      const now = Date.now();
      setTimers((prev) =>
        prev.map((t) => {
          if (t.id !== id || t.status === 'done') return t;
          if (t.status === 'running') {
            return {
              ...t,
              status: 'paused',
              pausedRemainingSec: getRemainingSec(t, now),
              endsAt: null,
            };
          }
          const rem = Math.max(1, t.pausedRemainingSec ?? 60);
          return {
            ...t,
            status: 'running',
            endsAt: new Date(now + rem * 1000).toISOString(),
            pausedRemainingSec: null,
          };
        }),
      );
      if (localOnly) return;
      try {
        const res = await fetch('/api/timers', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, action: 'toggle' }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.timers)) setTimers(data.timers);
        }
      } catch {
        syncFromServer();
      }
    },
    [localOnly, syncFromServer],
  );

  const addMinutes = useCallback(
    async (id: string, minutes: number) => {
      const addSec = minutes * 60;
      const now = Date.now();
      rangIdsRef.current.delete(id);
      setTimers((prev) =>
        prev.map((t) => {
          if (t.id !== id) return t;
          const rem = getRemainingSec(t, now) + addSec;
          return {
            ...t,
            status: 'running',
            totalSec: t.totalSec + addSec,
            endsAt: new Date(now + rem * 1000).toISOString(),
            pausedRemainingSec: null,
          };
        }),
      );
      if (localOnly) return;
      try {
        const res = await fetch('/api/timers', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, action: 'add_minutes', minutes }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.timers)) setTimers(data.timers);
        }
      } catch {
        syncFromServer();
      }
    },
    [localOnly, syncFromServer],
  );

  const deleteTimer = useCallback(
    async (id: string) => {
      rangIdsRef.current.delete(id);
      setTimers((prev) => prev.filter((t) => t.id !== id));
      if (localOnly) return;
      try {
        const res = await fetch(`/api/timers?id=${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.timers)) setTimers(data.timers);
        }
      } catch {
        syncFromServer();
      }
    },
    [localOnly, syncFromServer],
  );

  return { timers, nowMs, startTimer, toggleTimer, addMinutes, deleteTimer, syncFromServer };
}

'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { getRemainingSec } from '@/components/useTimers';
import { fmtClock, fmtMinutes, formatSourceLabel } from '@/lib/format';
import type { KitchenTimer, RecipeDetail, StepTimerAnnotation } from '@/lib/types';

interface RecipeViewProps {
  recipeId: number;
  focusStepIdx?: number | null;
  cachedRecipe?: RecipeDetail | null;
  onCacheRecipe?: (recipe: RecipeDetail) => void;
  shareToken?: string;
  readOnly?: boolean;
  timers: KitchenTimer[];
  nowMs: number;
  onStartTimer: (input: {
    label: string;
    sec: number;
    recipeId?: number | null;
    stepIdx?: number | null;
  }) => void;
  onOpenRecipe: (recipeId: number, focusStepIdx?: number | null) => void;
  onAddToActiveProject?: (recipeId: number) => void;
  activeProjectRecipeIds?: number[];
  onClose?: () => void;
  onRecipeUpdated?: (recipe: RecipeDetail) => void;
  onToast: (msg: string) => void;
  inline?: boolean;
}

function renderStepWithTimers(
  text: string,
  stepIdx: number,
  recipeId: number,
  annotations: StepTimerAnnotation[],
  timers: KitchenTimer[],
  nowMs: number,
  onStartTimer: RecipeViewProps['onStartTimer'],
) {
  const stepAnns = annotations.filter((a) => a.stepIdx === stepIdx && a.match && text.includes(a.match));
  if (stepAnns.length === 0) return text;

  // Locate non-overlapping occurrences in order
  const spans: { start: number; end: number; ann: StepTimerAnnotation }[] = [];
  for (const ann of stepAnns) {
    const idx = text.indexOf(ann.match);
    if (idx === -1) continue;
    const end = idx + ann.match.length;
    if (spans.some((s) => !(end <= s.start || idx >= s.end))) continue;
    spans.push({ start: idx, end, ann });
  }
  spans.sort((a, b) => a.start - b.start);
  if (spans.length === 0) return text;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < spans.length; i++) {
    const { start, end, ann } = spans[i];
    if (start > cursor) {
      nodes.push(<Fragment key={`t-${i}`}>{text.slice(cursor, start)}</Fragment>);
    }
    const live = timers.find((x) => x.label === ann.label);
    const cls = live ? (live.status === 'done' ? 'is-done' : 'is-running') : '';
    const txt = live
      ? live.status === 'done'
        ? 'Done'
        : fmtClock(getRemainingSec(live, nowMs))
      : ann.match;
    nodes.push(
      <button
        key={`c-${i}`}
        type="button"
        className={`timer-chip inline ${cls}`}
        onClick={(e) => {
          e.stopPropagation();
          onStartTimer({ label: ann.label, sec: ann.sec, recipeId, stepIdx });
        }}
      >
        {IC.timer} <span>{txt}</span>
      </button>,
    );
    cursor = end;
  }
  if (cursor < text.length) {
    nodes.push(<Fragment key="t-end">{text.slice(cursor)}</Fragment>);
  }
  return nodes;
}

export function RecipeView({
  recipeId,
  focusStepIdx = null,
  cachedRecipe = null,
  onCacheRecipe,
  shareToken,
  readOnly = false,
  timers,
  nowMs,
  onStartTimer,
  onOpenRecipe,
  onAddToActiveProject,
  activeProjectRecipeIds = [],
  onClose,
  onRecipeUpdated,
  onToast,
  inline = false,
}: RecipeViewProps) {
  const initialCached = cachedRecipe && cachedRecipe.id === recipeId ? cachedRecipe : null;
  const [recipe, setRecipe] = useState<RecipeDetail | null>(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const [extractingTimers, setExtractingTimers] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [checkedIngs, setCheckedIngs] = useState<Record<number, boolean>>({});
  const bodyRef = useRef<HTMLDivElement>(null);
  const cachedRecipeRef = useRef<RecipeDetail | null>(cachedRecipe);
  cachedRecipeRef.current = cachedRecipe;
  const onCacheRecipeRef = useRef(onCacheRecipe);
  onCacheRecipeRef.current = onCacheRecipe;

  useEffect(() => {
    let cancelled = false;
    setNotesOpen(false);
    setCheckedIngs({});
    setExtractingTimers(false);

    async function maybeExtractTimers(rec: RecipeDetail) {
      if (shareToken || rec.stepTimers !== null || !rec.instructions.some((s) => s.steps.length > 0)) {
        return;
      }
      setExtractingTimers(true);
      try {
        const tr = await fetch(`/api/recipes/${rec.id}/timers`, { method: 'POST' });
        if (tr.ok && !cancelled) {
          const td = await tr.json();
          if (Array.isArray(td.stepTimers)) {
            const updated: RecipeDetail = { ...rec, stepTimers: td.stepTimers };
            setRecipe((prev) => (prev && prev.id === rec.id ? { ...prev, stepTimers: td.stepTimers } : prev));
            onCacheRecipeRef.current?.(updated);
          }
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setExtractingTimers(false);
      }
    }

    const hit = cachedRecipeRef.current;
    if (hit && hit.id === recipeId) {
      setRecipe(hit);
      setLoading(false);
      maybeExtractTimers(hit);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);

    const recipeUrl = shareToken
      ? `/api/share/${encodeURIComponent(shareToken)}/recipes/${recipeId}`
      : `/api/recipes/${recipeId}`;

    fetch(recipeUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then(async (data) => {
        if (cancelled || !data?.recipe) {
          if (!cancelled) setLoading(false);
          return;
        }
        const rec: RecipeDetail = data.recipe;
        setRecipe(rec);
        setLoading(false);
        onCacheRecipeRef.current?.(rec);
        await maybeExtractTimers(rec);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [recipeId, shareToken]);

  // If a background prefetch populates the cache while this recipe is still loading, hydrate immediately
  useEffect(() => {
    if (cachedRecipe && cachedRecipe.id === recipeId && (!recipe || recipe.id !== recipeId)) {
      setRecipe(cachedRecipe);
      setLoading(false);
    }
  }, [cachedRecipe, recipe, recipeId]);

  const activeRecipe =
    recipe && recipe.id === recipeId
      ? recipe
      : cachedRecipe && cachedRecipe.id === recipeId
      ? cachedRecipe
      : null;
  const isLoading = !activeRecipe && loading;

  useEffect(() => {
    if (!isLoading && typeof focusStepIdx === 'number') {
      requestAnimationFrame(() => {
        const el = bodyRef.current?.querySelector(`#rstep-${recipeId}-${focusStepIdx}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [isLoading, focusStepIdx, recipeId]);

  async function setStarRating(nextRating: number) {
    if (!activeRecipe) return;
    const value = activeRecipe.rating === nextRating ? null : nextRating;
    setRecipe({ ...activeRecipe, rating: value });
    try {
      const res = await fetch(`/api/recipes/${activeRecipe.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: value }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.recipe) {
          setRecipe(data.recipe);
          onCacheRecipeRef.current?.(data.recipe);
          onRecipeUpdated?.(data.recipe);
        }
        onToast(value ? `Rated ${value}★` : 'Rating cleared');
      }
    } catch {
      // ignore
    }
  }

  async function markCooked() {
    if (!activeRecipe) return;
    setRecipe({ ...activeRecipe, timesCooked: activeRecipe.timesCooked + 1 });
    try {
      const res = await fetch(`/api/recipes/${activeRecipe.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markCooked: true }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.recipe) {
          setRecipe(data.recipe);
          onCacheRecipeRef.current?.(data.recipe);
          onRecipeUpdated?.(data.recipe);
        }
        onToast('Marked cooked');
      }
    } catch {
      // ignore
    }
  }

  async function saveComment() {
    if (!activeRecipe || !commentText.trim() || savingNote) return;
    setSavingNote(true);
    try {
      const res = await fetch(`/api/recipes/${activeRecipe.id}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comment: commentText.trim(), kind: 'note' }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.recipe) {
          setRecipe(data.recipe);
          onCacheRecipeRef.current?.(data.recipe);
          onRecipeUpdated?.(data.recipe);
        }
        setCommentText('');
        onToast('Note saved');
      }
    } finally {
      setSavingNote(false);
    }
  }

  async function deleteComment(feedbackId: number) {
    if (!activeRecipe) return;
    const res = await fetch(`/api/recipes/${activeRecipe.id}/feedback?feedbackId=${feedbackId}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = await res.json();
      if (data.recipe) {
        setRecipe(data.recipe);
        onCacheRecipeRef.current?.(data.recipe);
        onRecipeUpdated?.(data.recipe);
      }
    }
  }

  if (isLoading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div className="sheet-head">
          <div style={{ flex: 1 }}>
            <div className="skel" style={{ height: 22, width: '72%', marginBottom: 8 }} />
            <div className="skel" style={{ height: 13, width: '48%' }} />
          </div>
          {onClose && (
            <button className="sheet-close" onClick={onClose} aria-label="Close">
              {IC.close}
            </button>
          )}
        </div>
        <div className="sheet-body">
          <div className="skel" style={{ height: 14, width: '30%', marginBottom: 14 }} />
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="skel" style={{ height: 18, width: `${85 - i * 8}%`, marginBottom: 12 }} />
          ))}
        </div>
      </div>
    );
  }

  if (!activeRecipe) {
    return (
      <div className="sheet-body">
        <div className="empty-msg">Recipe not found.</div>
      </div>
    );
  }

  const displayRecipe = activeRecipe;

  const metaParts = [
    formatSourceLabel(displayRecipe.author, displayRecipe.sourceSite),
    fmtMinutes(displayRecipe.totalMinutes),
    displayRecipe.yieldText,
    displayRecipe.rating ? `${displayRecipe.rating}★` : null,
    displayRecipe.timesCooked > 0 ? `Cooked ${displayRecipe.timesCooked}×` : null,
  ].filter(Boolean);

  let flatStepCursor = 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="sheet-head">
        <div style={{ minWidth: 0 }}>
          <div className="h2">{displayRecipe.title}</div>
          <div className="card-meta">{metaParts.join(' · ')}</div>
        </div>
        <div className="sheet-head-actions">
          {!readOnly && (
            <button
              type="button"
              className={`btn-small ${notesOpen ? 'ink' : ''}`}
              onClick={() => setNotesOpen((v) => !v)}
              title="Notes & star rating"
            >
              {IC.note}
              <span>Notes</span>
              {displayRecipe.feedback.length > 0 && (
                <span className="badge-count">{displayRecipe.feedback.length}</span>
              )}
            </button>
          )}
          {onClose && !inline && (
            <button className="sheet-close" onClick={onClose} aria-label="Close">
              {IC.close}
            </button>
          )}
        </div>
      </div>

      {/* Expandable Notes & Rating Panel */}
      {!readOnly && notesOpen && (
        <div className="notes-panel">
          <div className="star-row">
            <div className="stars" role="group" aria-label="Star rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`star-btn ${(displayRecipe.rating || 0) >= n ? 'is-on' : ''}`}
                  onClick={() => setStarRating(n)}
                  aria-label={`Rate ${n} stars`}
                >
                  {IC.star((displayRecipe.rating || 0) >= n)}
                </button>
              ))}
            </div>
            <button type="button" className="btn-small" onClick={markCooked}>
              + Mark cooked{displayRecipe.timesCooked > 0 ? ` (${displayRecipe.timesCooked})` : ''}
            </button>
          </div>

          {displayRecipe.feedback.length > 0 ? (
            <div className="note-list">
              {displayRecipe.feedback.map((fb) => (
                <div key={fb.id} className="note-item">
                  <div className="note-item-meta">
                    <span>{new Date(fb.createdAt).toLocaleDateString()}</span>
                    <button
                      type="button"
                      className="link-btn"
                      style={{ fontSize: 10 }}
                      onClick={() => deleteComment(fb.id)}
                    >
                      Remove
                    </button>
                  </div>
                  <div>{fb.comment}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="card-meta" style={{ marginBottom: 10 }}>
              No notes yet — jot down tweaks, timing adjustments, or how it froze.
            </div>
          )}

          <div className="note-form">
            <input
              className="note-input"
              placeholder="Leave a note or tweak…"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  saveComment();
                }
              }}
            />
            <button
              type="button"
              className="btn-small primary"
              onClick={saveComment}
              disabled={savingNote || !commentText.trim()}
            >
              Save
            </button>
          </div>
        </div>
      )}

      <div className="sheet-body" ref={bodyRef}>
        {displayRecipe.chapter && (
          <div className="card-meta" style={{ marginTop: 0, marginBottom: 14 }}>
            {displayRecipe.chapter}
            {displayRecipe.pages && displayRecipe.pages.length > 0 ? ` · p. ${displayRecipe.pages.join(', ')}` : ''}
          </div>
        )}

        <div className="kicker">Ingredients</div>
        <div className="ing-list">
          {displayRecipe.ingredients.map((ing, i) => {
            const chk = !!checkedIngs[i];
            return (
              <div
                key={ing.id}
                className={`ing-row ${chk ? 'checked' : ''}`}
                onClick={() => setCheckedIngs((prev) => ({ ...prev, [i]: !prev[i] }))}
              >
                <span
                  className={`check-box ${chk ? 'is-checked' : ''}`}
                  style={{ width: 18, height: 18, marginTop: 1 }}
                >
                  {chk ? IC.check : null}
                </span>
                <span>
                  {ing.rawText}
                  {ing.preferredBrand && (
                    <span className="staple-pill">{ing.preferredBrand}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
          }}
        >
          <span className="kicker">Method</span>
          {extractingTimers && (
            <span className="mono muted" style={{ fontSize: 11 }}>
              Finding timers…
            </span>
          )}
        </div>

        {displayRecipe.instructions.map((sec, sIdx) => (
          <div key={sIdx}>
            {sec.heading && <div className="step-heading">{sec.heading}</div>}
            {sec.steps.map((st, localIdx) => {
              const globalIdx = flatStepCursor++;
              return (
                <div
                  key={`${sIdx}-${localIdx}`}
                  id={`rstep-${displayRecipe.id}-${globalIdx}`}
                  className={`step-block ${focusStepIdx === globalIdx ? 'is-focus' : ''}`}
                >
                  <div className="step-num">Step {globalIdx + 1}</div>
                  <div className="step-text">
                    {renderStepWithTimers(
                      st,
                      globalIdx,
                      displayRecipe.id,
                      displayRecipe.stepTimers || [],
                      timers,
                      nowMs,
                      onStartTimer,
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}

        {displayRecipe.sourceNotes.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <div className="kicker" style={{ marginBottom: 8 }}>Cook&apos;s notes</div>
            {displayRecipe.sourceNotes.map((n, i) => (
              <p
                key={i}
                style={{
                  fontSize: 13.5,
                  color: 'var(--ink-soft)',
                  lineHeight: 1.55,
                  marginBottom: 8,
                }}
              >
                {n}
              </p>
            ))}
          </div>
        )}

        {displayRecipe.links.length > 0 && (
          <div className="subrec-box">
            <div className="kicker" style={{ marginBottom: 4 }}>Linked recipes</div>
            {displayRecipe.links.map((lk) => {
              const inProj = activeProjectRecipeIds.includes(lk.recipeId);
              return (
                <div key={`${lk.recipeId}-${lk.relation}`} className="subrec-row">
                  <button
                    type="button"
                    style={{ textAlign: 'left', cursor: 'pointer', flex: 1, minWidth: 0 }}
                    onClick={() => onOpenRecipe(lk.recipeId, null)}
                  >
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{lk.title}</div>
                    <div className="plan-item-meta">
                      {lk.relation}
                      {lk.totalMinutes ? ` · ${fmtMinutes(lk.totalMinutes)}` : ''}
                    </div>
                  </button>
                  {onAddToActiveProject && (
                    <button
                      type="button"
                      className={`btn-small ${inProj ? 'ink' : ''}`}
                      onClick={() => onAddToActiveProject(lk.recipeId)}
                    >
                      {inProj ? 'In set' : '+ Add'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {displayRecipe.sourceUrl && (
          <div style={{ marginTop: 20 }}>
            <a
              href={displayRecipe.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="link-btn"
            >
              Original source ↗
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

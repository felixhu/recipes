'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { getRemainingSec } from '@/components/useTimers';
import { fmtClock, fmtMinutes, formatSourceLabel } from '@/lib/format';
import type { KitchenTimer, RecipeDetail, StepTimerAnnotation } from '@/lib/types';

interface RecipeViewProps {
  recipeId: number;
  projectId?: string | null;
  inProject?: boolean;
  focusStepIdx?: number | null;
  cachedRecipe?: RecipeDetail | null;
  onCacheRecipe?: (recipe: RecipeDetail, projectId?: string | null) => void;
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
  onRecipeUpdated?: (recipe: RecipeDetail, projectId?: string | null) => void;
  onToast: (msg: string) => void;
  inline?: boolean;
}

const QUICK_ADJUST_PROMPTS = [
  { label: '½×', prompt: 'Halve this recipe (0.5x)' },
  { label: '1.5×', prompt: 'Scale this recipe to 1.5x' },
  { label: '2×', prompt: 'Double this recipe (2x)' },
];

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
  projectId = null,
  inProject,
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
  const isInProject =
    typeof inProject === 'boolean' ? inProject : activeProjectRecipeIds.includes(recipeId);
  const scopedProjectId = projectId && isInProject ? projectId : null;
  const canAdjust = Boolean(scopedProjectId && !readOnly && !shareToken);

  const initialCached = cachedRecipe && cachedRecipe.id === recipeId ? cachedRecipe : null;
  const [recipe, setRecipe] = useState<RecipeDetail | null>(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const [extractingTimers, setExtractingTimers] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustPrompt, setAdjustPrompt] = useState('');
  const [adjusting, setAdjusting] = useState(false);
  const [resettingAdjust, setResettingAdjust] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [showingOriginal, setShowingOriginal] = useState(false);
  const [checkedIngs, setCheckedIngs] = useState<Record<number, boolean>>({});
  const bodyRef = useRef<HTMLDivElement>(null);
  const adjustInputRef = useRef<HTMLTextAreaElement>(null);
  const cachedRecipeRef = useRef<RecipeDetail | null>(cachedRecipe);
  cachedRecipeRef.current = cachedRecipe;
  const onCacheRecipeRef = useRef(onCacheRecipe);
  onCacheRecipeRef.current = onCacheRecipe;

  useEffect(() => {
    let cancelled = false;
    setNotesOpen(false);
    setAdjustOpen(false);
    setAdjustError(null);
    setShowingOriginal(false);
    setCheckedIngs({});
    setExtractingTimers(false);

    async function maybeExtractTimers(rec: RecipeDetail) {
      if (
        shareToken ||
        rec.adjustment ||
        rec.stepTimers !== null ||
        !rec.instructions.some((s) => s.steps.length > 0)
      ) {
        return;
      }
      setExtractingTimers(true);
      try {
        const tr = await fetch(`/api/recipes/${rec.id}/timers`, { method: 'POST' });
        if (tr.ok && !cancelled) {
          const td = await tr.json();
          if (Array.isArray(td.stepTimers)) {
            const updated: RecipeDetail = { ...rec, stepTimers: td.stepTimers };
            setRecipe((prev) =>
              prev && prev.id === rec.id && !prev.adjustment
                ? { ...prev, stepTimers: td.stepTimers }
                : prev,
            );
            onCacheRecipeRef.current?.(updated, scopedProjectId);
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
      : `/api/recipes/${recipeId}${
          scopedProjectId ? `?projectId=${encodeURIComponent(scopedProjectId)}` : ''
        }`;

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
        onCacheRecipeRef.current?.(rec, scopedProjectId);
        await maybeExtractTimers(rec);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [recipeId, shareToken, scopedProjectId]);

  // If a background prefetch or another view updates the cache for this recipe/project, hydrate immediately
  useEffect(() => {
    if (cachedRecipe && cachedRecipe.id === recipeId) {
      setRecipe((prev) => {
        if (!prev || prev.id !== recipeId) return cachedRecipe;
        if (prev.adjustment?.updatedAt !== cachedRecipe.adjustment?.updatedAt) return cachedRecipe;
        return prev;
      });
      setLoading(false);
    }
  }, [cachedRecipe, recipeId]);

  // Focus prompt textarea when Adjust panel opens
  useEffect(() => {
    if (adjustOpen) {
      requestAnimationFrame(() => adjustInputRef.current?.focus());
    }
  }, [adjustOpen]);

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
        body: JSON.stringify({
          rating: value,
          ...(scopedProjectId ? { projectId: scopedProjectId } : {}),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.recipe) {
          setRecipe(data.recipe);
          onCacheRecipeRef.current?.(data.recipe, scopedProjectId);
          onRecipeUpdated?.(data.recipe, scopedProjectId);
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
        body: JSON.stringify({
          markCooked: true,
          ...(scopedProjectId ? { projectId: scopedProjectId } : {}),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.recipe) {
          setRecipe(data.recipe);
          onCacheRecipeRef.current?.(data.recipe, scopedProjectId);
          onRecipeUpdated?.(data.recipe, scopedProjectId);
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
        body: JSON.stringify({
          comment: commentText.trim(),
          kind: 'note',
          ...(scopedProjectId ? { projectId: scopedProjectId } : {}),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.recipe) {
          setRecipe(data.recipe);
          onCacheRecipeRef.current?.(data.recipe, scopedProjectId);
          onRecipeUpdated?.(data.recipe, scopedProjectId);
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
    const qs = new URLSearchParams({ feedbackId: String(feedbackId) });
    if (scopedProjectId) qs.set('projectId', scopedProjectId);
    const res = await fetch(`/api/recipes/${activeRecipe.id}/feedback?${qs.toString()}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = await res.json();
      if (data.recipe) {
        setRecipe(data.recipe);
        onCacheRecipeRef.current?.(data.recipe, scopedProjectId);
        onRecipeUpdated?.(data.recipe, scopedProjectId);
      }
    }
  }

  async function applyAdjustment() {
    if (!activeRecipe || !scopedProjectId || !adjustPrompt.trim() || adjusting) return;
    setAdjusting(true);
    setAdjustError(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(scopedProjectId)}/recipes/${activeRecipe.id}/adjust`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: adjustPrompt.trim() }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.recipe) {
        setAdjustError(data?.error || 'Could not adjust recipe — try again');
        return;
      }
      const updated: RecipeDetail = data.recipe;
      setRecipe(updated);
      setShowingOriginal(false);
      setCheckedIngs({});
      setAdjustPrompt('');
      setAdjustOpen(false);
      onCacheRecipeRef.current?.(updated, scopedProjectId);
      onRecipeUpdated?.(updated, scopedProjectId);
      onToast(
        updated.adjustment?.summary
          ? `Adjusted · ${updated.adjustment.summary}`
          : 'Recipe adjusted for this project',
      );
    } catch {
      setAdjustError('Network error while adjusting recipe');
    } finally {
      setAdjusting(false);
    }
  }

  async function resetAdjustment() {
    if (!activeRecipe || !scopedProjectId || resettingAdjust || adjusting) return;
    setResettingAdjust(true);
    setAdjustError(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(scopedProjectId)}/recipes/${activeRecipe.id}/adjust`,
        { method: 'DELETE' },
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.recipe) {
        const updated: RecipeDetail = data.recipe;
        setRecipe(updated);
        setShowingOriginal(false);
        setCheckedIngs({});
        onCacheRecipeRef.current?.(updated, scopedProjectId);
        onRecipeUpdated?.(updated, scopedProjectId);
        onToast('Reset to original recipe');
      } else {
        setAdjustError(data?.error || 'Could not reset recipe');
      }
    } catch {
      setAdjustError('Network error while resetting recipe');
    } finally {
      setResettingAdjust(false);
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

  const hasAdjustment = Boolean(activeRecipe.adjustment);
  const useOriginal = Boolean(showingOriginal && activeRecipe.originalSnapshot);
  const viewYieldText = useOriginal
    ? activeRecipe.originalSnapshot!.yieldText
    : activeRecipe.yieldText;
  const viewTotalMinutes = useOriginal
    ? activeRecipe.originalSnapshot!.totalMinutes
    : activeRecipe.totalMinutes;
  const viewIngredients = useOriginal
    ? activeRecipe.originalSnapshot!.ingredients
    : activeRecipe.ingredients;
  const viewInstructions = useOriginal
    ? activeRecipe.originalSnapshot!.instructions
    : activeRecipe.instructions;
  const viewStepTimers = useOriginal
    ? activeRecipe.originalSnapshot!.stepTimers || []
    : activeRecipe.stepTimers || [];

  const metaParts = [
    formatSourceLabel(activeRecipe.author, activeRecipe.sourceSite),
    fmtMinutes(viewTotalMinutes),
    viewYieldText,
    activeRecipe.rating ? `${activeRecipe.rating}★` : null,
    activeRecipe.timesCooked > 0 ? `Cooked ${activeRecipe.timesCooked}×` : null,
  ].filter(Boolean);

  let flatStepCursor = 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="sheet-head">
        <div style={{ minWidth: 0 }}>
          <div className="h2">{activeRecipe.title}</div>
          <div className="card-meta">{metaParts.join(' · ')}</div>
        </div>
        <div className="sheet-head-actions">
          {canAdjust && (
            <button
              type="button"
              className={`btn-small ${adjustOpen ? 'ink' : hasAdjustment ? 'yellow' : ''}`}
              onClick={() => {
                setAdjustOpen((v) => !v);
                setNotesOpen(false);
                setAdjustError(null);
              }}
              title="Adjust ratios, ingredients, or method for this project"
            >
              {IC.sparkles}
              <span>Adjust</span>
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              className={`btn-small ${notesOpen ? 'ink' : ''}`}
              onClick={() => {
                setNotesOpen((v) => !v);
                setAdjustOpen(false);
              }}
              title="Notes & star rating"
            >
              {IC.note}
              <span>Notes</span>
              {activeRecipe.feedback.length > 0 && (
                <span className="badge-count">{activeRecipe.feedback.length}</span>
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

      {/* Expandable Project Instance Adjustment Panel */}
      {canAdjust && adjustOpen && (
        <div className="adjust-panel">
          <div className="adjust-panel-head">
            <span className="kicker">Adjust for this project</span>
            {hasAdjustment && (
              <button
                type="button"
                className="link-btn"
                style={{ fontSize: 10.5 }}
                disabled={resettingAdjust || adjusting}
                onClick={resetAdjustment}
              >
                {resettingAdjust ? 'Resetting…' : 'Reset to original'}
              </button>
            )}
          </div>
          <p className="adjust-panel-hint">
            Scale ratios, swap ingredients, or tweak the method. Only updates this project&apos;s copy — your saved library recipe stays unchanged.
          </p>

          <div className="adjust-form">
            <textarea
              ref={adjustInputRef}
              className="adjust-input"
              rows={2}
              placeholder="e.g. Adapt this for 3 lb of chicken, swap shallots for yellow onion, or make it dairy-free…"
              value={adjustPrompt}
              disabled={adjusting}
              onChange={(e) => setAdjustPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  applyAdjustment();
                }
              }}
            />
            <div className="adjust-form-foot">
              <div className="adjust-chips">
                {QUICK_ADJUST_PROMPTS.map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    className="adjust-chip"
                    disabled={adjusting}
                    onClick={() => {
                      setAdjustPrompt(q.prompt);
                      adjustInputRef.current?.focus();
                    }}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn-small primary"
                disabled={adjusting || !adjustPrompt.trim()}
                onClick={applyAdjustment}
              >
                {adjusting ? 'Adjusting…' : 'Apply'}
              </button>
            </div>
          </div>

          {adjustError && <div className="adjust-error">{adjustError}</div>}

          {activeRecipe.adjustment && activeRecipe.adjustment.history.length > 0 && (
            <div className="adjust-history">
              <div className="adjust-history-label">Applied in this project</div>
              {activeRecipe.adjustment.history.map((item, idx) => (
                <div key={`${item.createdAt}-${idx}`} className="adjust-history-item">
                  <span className="adjust-history-prompt">&ldquo;{item.prompt}&rdquo;</span>
                  {item.summary && (
                    <span className="adjust-history-note">{item.summary}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Expandable Notes & Rating Panel */}
      {!readOnly && notesOpen && (
        <div className="notes-panel">
          <div className="star-row">
            <div className="stars" role="group" aria-label="Star rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`star-btn ${(activeRecipe.rating || 0) >= n ? 'is-on' : ''}`}
                  onClick={() => setStarRating(n)}
                  aria-label={`Rate ${n} stars`}
                >
                  {IC.star((activeRecipe.rating || 0) >= n)}
                </button>
              ))}
            </div>
            <button type="button" className="btn-small" onClick={markCooked}>
              + Mark cooked{activeRecipe.timesCooked > 0 ? ` (${activeRecipe.timesCooked})` : ''}
            </button>
          </div>

          {activeRecipe.feedback.length > 0 ? (
            <div className="note-list">
              {activeRecipe.feedback.map((fb) => (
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
        {hasAdjustment && activeRecipe.adjustment && (
          <div className={`adjust-banner ${useOriginal ? 'is-original' : ''}`}>
            <div className="adjust-banner-main">
              <div className="adjust-banner-kicker">
                {useOriginal ? 'Viewing original recipe' : 'Adjusted for this project'}
              </div>
              <div className="adjust-banner-summary">{activeRecipe.adjustment.summary}</div>
            </div>
            <div className="adjust-banner-actions">
              {activeRecipe.originalSnapshot && (
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 10.5 }}
                  onClick={() => setShowingOriginal((v) => !v)}
                >
                  {useOriginal ? 'Show adjusted' : 'Original'}
                </button>
              )}
              {canAdjust && (
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 10.5 }}
                  disabled={resettingAdjust || adjusting}
                  onClick={resetAdjustment}
                >
                  {resettingAdjust ? 'Resetting…' : 'Reset'}
                </button>
              )}
            </div>
          </div>
        )}

        {activeRecipe.chapter && (
          <div className="card-meta" style={{ marginTop: 0, marginBottom: 14 }}>
            {activeRecipe.chapter}
            {activeRecipe.pages && activeRecipe.pages.length > 0 ? ` · p. ${activeRecipe.pages.join(', ')}` : ''}
          </div>
        )}

        <div className="kicker">Ingredients</div>
        <div className="ing-list">
          {viewIngredients.map((ing, i) => {
            const chk = !!checkedIngs[i];
            return (
              <div
                key={`${useOriginal ? 'orig' : 'adj'}-${ing.id}-${i}`}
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

        {(() => {
          const hasHeadedSections =
            viewInstructions.length > 1 && viewInstructions.some((s) => Boolean(s.heading));
          return viewInstructions.map((sec, sIdx) => (
            <div key={sIdx} className={hasHeadedSections ? 'step-section' : undefined}>
              {sec.heading && (
                <div className="step-heading">
                  <span>{sec.heading}</span>
                  <span className="step-heading-count">
                    {sec.steps.length} {sec.steps.length === 1 ? 'step' : 'steps'}
                  </span>
                </div>
              )}
              {sec.steps.map((st, localIdx) => {
                const globalIdx = flatStepCursor++;
                const displayStepNum = hasHeadedSections ? localIdx + 1 : globalIdx + 1;
                return (
                  <div
                    key={`${sIdx}-${localIdx}`}
                    id={`rstep-${activeRecipe.id}-${globalIdx}`}
                    className={`step-block ${focusStepIdx === globalIdx ? 'is-focus' : ''}`}
                  >
                    <div className="step-num">Step {displayStepNum}</div>
                    <div className="step-text">
                      {renderStepWithTimers(
                        st,
                        globalIdx,
                        activeRecipe.id,
                        viewStepTimers,
                        timers,
                        nowMs,
                        onStartTimer,
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ));
        })()}

        {activeRecipe.sourceNotes.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <div className="kicker" style={{ marginBottom: 8 }}>Cook&apos;s notes</div>
            {activeRecipe.sourceNotes.map((n, i) => (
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

        {activeRecipe.links.length > 0 && (
          <div className="subrec-box">
            <div className="kicker" style={{ marginBottom: 4 }}>Linked recipes</div>
            {activeRecipe.links.map((lk) => {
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

        {activeRecipe.sourceUrl && (
          <div style={{ marginTop: 20 }}>
            <a
              href={activeRecipe.sourceUrl}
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

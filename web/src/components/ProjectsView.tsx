'use client';

import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { IC } from '@/components/Icons';
import { RecipePickerSheet } from '@/components/RecipePickerSheet';
import { ShareProjectSheet } from '@/components/ShareProjectSheet';
import { fmtMinutes, formatSourceLabel } from '@/lib/format';
import type { ProjectItem, ProjectMessage, RecipeDetail, RecipeSummary } from '@/lib/types';

interface ProjectsViewProps {
  projects: ProjectItem[];
  activeProjectId: string;
  openProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  onActivateProject: (id: string) => void;
  onCreateProject: () => void;
  onDeleteProject: (id: string) => void;
  onUpdateTitle: (id: string, title: string) => void;
  onToggleRecipe: (projectId: string, recipeId: number) => void;
  onProjectsRefresh: (projects: ProjectItem[]) => void;
  onCacheRecipes?: (recipes: RecipeDetail[], projectId?: string | null) => void;
  onOpenRecipe: (recipeId: number, projectId?: string | null) => void;
  onToast: (msg: string) => void;
}

const STARTERS = [
  'Have about 2 hours this weekend. Alice Waters / Mediterranean feel — want two dishes that freeze well plus a quick vegetable for tonight.',
  'Quick weeknight dinner under 35 minutes using recipes I have not made yet.',
  'Something cozy by Paula Wolfert or David Lebovitz with chicken and aromatics.',
  'Show me recipes I have rated 4+ stars or notes I loved.',
];

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 10;

function renderChatText(text: string): ReactNode {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }
  return parts.length > 0 ? parts : text;
}

interface ProjectMenuState {
  projectId: string;
  mode: 'popover' | 'sheet';
  x: number;
  y: number;
}

export function ProjectsView({
  projects,
  activeProjectId,
  openProjectId,
  onSelectProject,
  onActivateProject,
  onCreateProject,
  onDeleteProject,
  onUpdateTitle,
  onToggleRecipe,
  onProjectsRefresh,
  onCacheRecipes,
  onOpenRecipe,
  onToast,
}: ProjectsViewProps) {
  const [messagesByProject, setMessagesByProject] = useState<Record<string, ProjectMessage[]>>({});
  const [loadingChat, setLoadingChat] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shareProjectId, setShareProjectId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [streamStatus, setStreamStatus] = useState('');
  const [streamText, setStreamText] = useState('');
  const [streamProposed, setStreamProposed] = useState<RecipeSummary[]>([]);
  const [localTitle, setLocalTitle] = useState('');
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const [pressingProjectId, setPressingProjectId] = useState<string | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const titleDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const isTouchActiveRef = useRef(false);
  const touchResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuOpenedAtRef = useRef(0);

  const activeProj = projects.find((p) => p.id === activeProjectId) || projects[0];
  const others = projects.filter((p) => p.id !== activeProj?.id);

  // On desktop, always show a selected project on the right (fallback to activeProj)
  const effectiveProject =
    (openProjectId ? projects.find((p) => p.id === openProjectId) : null) || activeProj;
  const shareProject = shareProjectId
    ? projects.find((p) => p.id === shareProjectId) || null
    : null;

  useEffect(() => {
    if (!effectiveProject) return;
    setLocalTitle(effectiveProject.title);
    setPlanOpen(false);
    let cancelled = false;
    setLoadingChat(true);
    fetch(`/api/projects/${encodeURIComponent(effectiveProject.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.messages) {
          setMessagesByProject((prev) => ({
            ...prev,
            [effectiveProject.id]: data.messages,
          }));
        }
        if (!cancelled && Array.isArray(data?.recipeDetails) && data.recipeDetails.length > 0) {
          onCacheRecipes?.(data.recipeDetails, effectiveProject.id);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChat(false);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveProject?.id]);

  useEffect(() => {
    const sc = chatScrollRef.current;
    if (sc) {
      requestAnimationFrame(() => {
        sc.scrollTop = sc.scrollHeight;
      });
    }
  }, [effectiveProject?.id, messagesByProject[effectiveProject?.id || '']?.length, streamText, streamStatus]);

  async function sendMessage(raw: string) {
    if (!effectiveProject || sending) return;
    const text = raw.trim();
    if (!text) return;

    const pid = effectiveProject.id;
    setDraft('');
    setSending(true);
    setStreamStatus('Thinking…');
    setStreamText('');
    setStreamProposed([]);

    const optimisticUser: ProjectMessage = {
      id: `opt-${Date.now()}`,
      role: 'user',
      content: text,
      proposedRecipeIds: [],
      createdAt: new Date().toISOString(),
    };
    setMessagesByProject((prev) => ({
      ...prev,
      [pid]: [...(prev[pid] || []), optimisticUser],
    }));

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: pid, message: text }),
      });

      if (!res.ok || !res.body) {
        throw new Error('Could not reach planner');
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let currentEvent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;
            try {
              const data = JSON.parse(payloadStr);
              if (currentEvent === 'status') {
                setStreamStatus(data.text || '');
              } else if (currentEvent === 'token') {
                setStreamStatus('');
                setStreamText((prev) => prev + (data.delta || ''));
              } else if (currentEvent === 'proposed') {
                if (Array.isArray(data.recipes)) setStreamProposed(data.recipes);
                if (Array.isArray(data.recipeDetails) && data.recipeDetails.length > 0) {
                  onCacheRecipes?.(data.recipeDetails);
                }
                if (typeof data.title === 'string' && data.title) setLocalTitle(data.title);
              } else if (currentEvent === 'done') {
                if (data.message) {
                  setMessagesByProject((prev) => ({
                    ...prev,
                    [pid]: [...(prev[pid] || []), data.message],
                  }));
                }
                if (Array.isArray(data.projects)) {
                  onProjectsRefresh(data.projects);
                }
                if (Array.isArray(data.recipeDetails) && data.recipeDetails.length > 0) {
                  onCacheRecipes?.(data.recipeDetails);
                }
                setStreamText('');
                setStreamProposed([]);
                setStreamStatus('');
              } else if (currentEvent === 'error') {
                onToast(data.error || 'Chat error');
              }
            } catch {
              // ignore malformed SSE packet
            }
          }
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chat failed');
    } finally {
      setSending(false);
      setStreamStatus('');
      setStreamText('');
      setStreamProposed([]);
    }
  }

  function handleTitleInput(val: string) {
    setLocalTitle(val);
    if (!effectiveProject) return;
    if (titleDebounceRef.current) clearTimeout(titleDebounceRef.current);
    const pid = effectiveProject.id;
    titleDebounceRef.current = setTimeout(() => {
      onUpdateTitle(pid, val || 'New project');
    }, 500);
  }

  useEffect(() => {
    return () => {
      if (titleDebounceRef.current) clearTimeout(titleDebounceRef.current);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (touchResetTimerRef.current) clearTimeout(touchResetTimerRef.current);
      if (suppressResetTimerRef.current) clearTimeout(suppressResetTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!projectMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProjectMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    if (projectMenu.mode === 'popover') {
      const dismiss = () => setProjectMenu(null);
      window.addEventListener('resize', dismiss);
      window.addEventListener('scroll', dismiss, true);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', dismiss);
        window.removeEventListener('scroll', dismiss, true);
      };
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [projectMenu]);

  function cancelLongPress() {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartPosRef.current = null;
    setPressingProjectId(null);
  }

  function armSuppressClick() {
    suppressNextClickRef.current = true;
    if (suppressResetTimerRef.current) clearTimeout(suppressResetTimerRef.current);
    suppressResetTimerRef.current = setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressResetTimerRef.current = null;
    }, 650);
  }

  function openProjectSheet(projectId: string) {
    cancelLongPress();
    armSuppressClick();
    menuOpenedAtRef.current = Date.now();
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(12);
    }
    setProjectMenu({ projectId, mode: 'sheet', x: 0, y: 0 });
  }

  function openProjectPopover(projectId: string, clientX: number, clientY: number) {
    const pad = 12;
    const estW = 228;
    const estH = 156;
    const maxX = Math.max(pad, window.innerWidth - estW - pad);
    const maxY = Math.max(pad, window.innerHeight - estH - pad);
    const x = Math.min(Math.max(clientX, pad), maxX);
    const y = Math.min(Math.max(clientY, pad), maxY);
    menuOpenedAtRef.current = Date.now();
    setProjectMenu({ projectId, mode: 'popover', x, y });
  }

  function renderProjectCard(p: ProjectItem, isAct: boolean, isSelected: boolean) {
    const maxM = p.recipes.reduce((m, r) => Math.max(m, r.totalMinutes || 0), 0);
    const isMenuTarget = projectMenu?.projectId === p.id;
    const isPressing = pressingProjectId === p.id;
    return (
      <div
        key={p.id}
        className={`card proj-card ${isAct ? 'pop' : ''} ${isSelected ? 'is-selected' : ''} ${
          isPressing ? 'is-pressing' : ''
        } ${isMenuTarget ? 'is-menu-open' : ''}`}
        onClick={() => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            return;
          }
          onSelectProject(p.id);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectProject(p.id);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (isTouchActiveRef.current || suppressNextClickRef.current) {
            if (!projectMenu || projectMenu.projectId !== p.id) {
              openProjectSheet(p.id);
            }
            return;
          }
          let x = e.clientX;
          let y = e.clientY;
          if (x === 0 && y === 0) {
            const rect = e.currentTarget.getBoundingClientRect();
            x = rect.left + rect.width / 2;
            y = rect.top + rect.height / 2;
          }
          openProjectPopover(p.id, x, y);
        }}
        onTouchStart={(e) => {
          if (e.touches.length !== 1) {
            cancelLongPress();
            return;
          }
          if ((e.target as HTMLElement).closest('button')) return;
          isTouchActiveRef.current = true;
          if (touchResetTimerRef.current) {
            clearTimeout(touchResetTimerRef.current);
            touchResetTimerRef.current = null;
          }
          const touch = e.touches[0];
          touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };
          setPressingProjectId(p.id);
          longPressTimerRef.current = setTimeout(() => {
            openProjectSheet(p.id);
          }, LONG_PRESS_MS);
        }}
        onTouchMove={(e) => {
          if (!touchStartPosRef.current || !e.touches[0]) return;
          const dx = e.touches[0].clientX - touchStartPosRef.current.x;
          const dy = e.touches[0].clientY - touchStartPosRef.current.y;
          if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) {
            cancelLongPress();
          }
        }}
        onTouchEnd={() => {
          cancelLongPress();
          if (touchResetTimerRef.current) clearTimeout(touchResetTimerRef.current);
          touchResetTimerRef.current = setTimeout(() => {
            isTouchActiveRef.current = false;
            touchResetTimerRef.current = null;
          }, 120);
        }}
        onTouchCancel={() => {
          cancelLongPress();
          isTouchActiveRef.current = false;
        }}
        role="button"
        tabIndex={0}
      >
        <div className="proj-row-head">
          <div className="card-title">{p.title}</div>
          {isAct ? (
            <span className="active-tag">Active</span>
          ) : (
            <button
              type="button"
              className="link-btn"
              onClick={(e) => {
                e.stopPropagation();
                onActivateProject(p.id);
              }}
            >
              Make active
            </button>
          )}
        </div>
        {p.recipes.length > 0 ? (
          <>
            <div className="proj-dishes">
              {p.recipes.map((r) => r.shortTitle).join(' · ')}
            </div>
            <div className="card-meta">
              {p.recipes.length} {p.recipes.length === 1 ? 'recipe' : 'recipes'}
              {maxM > 0 ? ` · ~${fmtMinutes(maxM)}` : ''}
            </div>
          </>
        ) : (
          <div className="card-meta">No recipes yet</div>
        )}
      </div>
    );
  }

  const listPane = (
    <>
      <h1 className="h1">Projects</h1>

      {activeProj && (
        <div className="proj-list">
          {renderProjectCard(activeProj, true, effectiveProject?.id === activeProj.id)}
        </div>
      )}

      {others.length > 0 && (
        <>
          <div className="section-label">Other projects</div>
          <div className="proj-list">
            {others.map((p) =>
              renderProjectCard(p, false, effectiveProject?.id === p.id),
            )}
          </div>
        </>
      )}

      <button
        type="button"
        className="dashed-btn"
        style={{ marginTop: 16 }}
        onClick={onCreateProject}
      >
        + New project
      </button>
    </>
  );

  const chatPane = effectiveProject ? (
    <div className="screen no-pad" style={{ height: '100%' }}>
      <div className="session-head">
        <div className="session-head-top">
          <button
            type="button"
            className="back-btn mobile-only"
            onClick={() => onSelectProject(null)}
          >
            ← Projects
          </button>
          <span className="kicker desktop-only">Planning session</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className={`btn-small ${effectiveProject.shareToken ? 'yellow' : ''}`}
              onClick={() => setShareProjectId(effectiveProject.id)}
              title="Share Shopping & Cook link"
            >
              {IC.share}
              <span>{effectiveProject.shareToken ? 'Shared' : 'Share'}</span>
            </button>
            {effectiveProject.id === activeProjectId ? (
              <span className="active-tag">Active</span>
            ) : (
              <button
                type="button"
                className="btn-small primary"
                onClick={() => onActivateProject(effectiveProject.id)}
              >
                Make active
              </button>
            )}
            {projects.length > 1 && (
              <button
                type="button"
                className="link-btn"
                style={{ color: 'var(--ink-faint)' }}
                onClick={() => onDeleteProject(effectiveProject.id)}
              >
                Delete
              </button>
            )}
          </div>
        </div>
        <input
          className="session-title-input"
          value={localTitle}
          onChange={(e) => handleTitleInput(e.target.value)}
          aria-label="Project title"
        />
      </div>

      {/* Pinned Latest Recipe Set */}
      <div className="plan-bar">
        <button
          type="button"
          className="plan-bar-btn"
          onClick={() => setPlanOpen((v) => !v)}
        >
          <span className="plan-bar-summary">
            {effectiveProject.recipes.length > 0
              ? `${effectiveProject.recipes.length} ${
                  effectiveProject.recipes.length === 1 ? 'recipe' : 'recipes'
                } · ${effectiveProject.recipes.map((r) => r.shortTitle).join(', ')}`
              : 'No recipes in set yet'}
          </span>
          <span
            style={{
              transform: `rotate(${planOpen ? 180 : 0}deg)`,
              transition: 'transform .15s',
              flex: 'none',
              display: 'inline-flex',
            }}
          >
            {IC.chev}
          </span>
        </button>

        {planOpen && (
          <div className="plan-drawer">
            {effectiveProject.recipes.length > 0 ? (
              effectiveProject.recipes.map((r) => (
                <div
                  key={r.id}
                  className="plan-item-row"
                  onClick={() => onOpenRecipe(r.id, effectiveProject.id)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="plan-item-title">{r.title}</div>
                    <div className="plan-item-meta">
                      {[
                        formatSourceLabel(r.author, r.sourceSite),
                        fmtMinutes(r.totalMinutes),
                        r.rating ? `${r.rating}★` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-x"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleRecipe(effectiveProject.id, r.id);
                    }}
                    aria-label="Remove recipe"
                  >
                    ×
                  </button>
                </div>
              ))
            ) : (
              <div className="card-meta" style={{ padding: '4px 0 8px' }}>
                Recommended recipes appear here as you chat, or add one directly below.
              </div>
            )}

            <button
              type="button"
              className="dashed-btn"
              style={{ marginTop: 8, padding: '9px 12px', fontSize: 13 }}
              onClick={() => setPickerOpen(true)}
            >
              + Add recipe from library
            </button>
          </div>
        )}
      </div>

      {/* Chat Stream */}
      <div className="chat-scroll" ref={chatScrollRef}>
        {loadingChat && !(messagesByProject[effectiveProject.id]?.length) ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="skel" style={{ height: 48, width: '75%', alignSelf: 'flex-end' }} />
            <div className="skel" style={{ height: 72, width: '90%' }} />
          </div>
        ) : (messagesByProject[effectiveProject.id] || []).length === 0 && !sending ? (
          <div className="empty-chat">
            <div className="h2">What are we cooking?</div>
            <p>
              Tell me your time, ingredients on hand, effort level, authors, freezer goals — or ask for untried recipes or past favorites from your 4,720-recipe library.
            </p>
            <div className="starter-list">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="starter-btn"
                  onClick={() => sendMessage(s)}
                >
                  “{s}”
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {(messagesByProject[effectiveProject.id] || []).map((m) => {
              if (m.role === 'user') {
                return (
                  <div key={m.id} className="msg user">
                    {m.content}
                  </div>
                );
              }
              return (
                <div key={m.id} className="msg assistant">
                  <div className="msg-text">{renderChatText(m.content)}</div>
                  {m.proposedRecipes && m.proposedRecipes.length > 0 && (
                    <div className="chat-recipes">
                      {m.proposedRecipes.map((r) => {
                        const inSet = effectiveProject.recipeIds.includes(r.id);
                        const sub = [
                          formatSourceLabel(r.author, r.sourceSite),
                          fmtMinutes(r.totalMinutes),
                          r.rating ? `${r.rating}★` : null,
                          r.timesCooked > 0 ? `Cooked ${r.timesCooked}×` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <div
                            key={r.id}
                            className="chat-rec-row"
                            onClick={() => onOpenRecipe(r.id, effectiveProject.id)}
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
                                onToggleRecipe(effectiveProject.id, r.id);
                              }}
                              aria-label={inSet ? 'Remove from set' : 'Add to set'}
                            >
                              {inSet ? IC.check : IC.plus}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {sending && (
              <div className="msg assistant">
                {streamStatus && (
                  <div className="tool-status">
                    <span className="tool-status-dot" />
                    <span>{streamStatus}</span>
                  </div>
                )}
                {streamText && <div className="msg-text">{renderChatText(streamText)}</div>}
                {streamProposed.length > 0 && (
                  <div className="chat-recipes">
                    {streamProposed.map((r) => (
                      <div
                        key={r.id}
                        className="chat-rec-row"
                        onClick={() => onOpenRecipe(r.id, effectiveProject.id)}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="chat-rec-title">{r.title}</div>
                          <div className="chat-rec-sub">
                            {[formatSourceLabel(r.author, r.sourceSite), fmtMinutes(r.totalMinutes)]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                        <span className="toggle-circle in-set">{IC.check}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Composer */}
      <div className="composer">
        <textarea
          className="composer-input"
          rows={1}
          placeholder="Time, ingredients, author, untried, favorites…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage(draft);
            }
          }}
        />
        <button
          type="button"
          className="composer-send"
          disabled={sending || !draft.trim()}
          onClick={() => sendMessage(draft)}
        >
          {sending ? '…' : 'Send'}
        </button>
      </div>

      {pickerOpen && (
        <RecipePickerSheet
          projectRecipeIds={effectiveProject.recipeIds}
          onToggleRecipe={(rid) => onToggleRecipe(effectiveProject.id, rid)}
          onOpenRecipe={(rid) => onOpenRecipe(rid)}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  ) : null;

  const menuProject = projectMenu
    ? projects.find((p) => p.id === projectMenu.projectId) || null
    : null;
  const canDeleteProject = projects.length > 1;

  return (
    <>
      {/* Mobile: either Projects list OR Open Project Chat */}
      <div className="mobile-only" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {openProjectId ? chatPane : <div className="screen">{listPane}</div>}
      </div>

      {/* Tablet / Desktop: Split pane */}
      <div className="desktop-only split-view">
        <div className="split-left">{listPane}</div>
        <div className="split-right">{chatPane}</div>
      </div>

      {/* Desktop Right-Click Context Menu */}
      {projectMenu && projectMenu.mode === 'popover' && menuProject && (
        <>
          <div
            className="ctx-backdrop"
            onClick={() => setProjectMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setProjectMenu(null);
            }}
          />
          <div
            className="ctx-menu"
            role="menu"
            aria-label={`Actions for ${menuProject.title}`}
            style={{ left: projectMenu.x, top: projectMenu.y }}
          >
            <div className="ctx-menu-head">{menuProject.title}</div>
            {menuProject.id !== activeProjectId && (
              <button
                type="button"
                role="menuitem"
                className="ctx-menu-item"
                onClick={() => {
                  setProjectMenu(null);
                  onActivateProject(menuProject.id);
                }}
              >
                {IC.check}
                <span>Make active</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="ctx-menu-item"
              onClick={() => {
                setProjectMenu(null);
                setShareProjectId(menuProject.id);
              }}
            >
              {IC.share}
              <span>{menuProject.shareToken ? 'Manage share link' : 'Share project'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="ctx-menu-item is-danger"
              disabled={!canDeleteProject}
              onClick={() => {
                setProjectMenu(null);
                onDeleteProject(menuProject.id);
              }}
            >
              {IC.trash}
              <span>
                {canDeleteProject ? 'Delete project' : 'Keep at least one project'}
              </span>
            </button>
          </div>
        </>
      )}

      {/* Mobile Long-Hold Action Sheet */}
      {projectMenu && projectMenu.mode === 'sheet' && menuProject && (
        <div className="sheet-root">
          <div
            className="sheet-dim"
            onClick={() => {
              if (Date.now() - menuOpenedAtRef.current < 350) return;
              setProjectMenu(null);
            }}
          />
          <div
            className="sheet proj-action-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={`Actions for ${menuProject.title}`}
          >
            <div className="sheet-grip" onClick={() => setProjectMenu(null)}>
              <div />
            </div>
            <div className="sheet-head">
              <div style={{ minWidth: 0 }}>
                <div className="kicker">Project</div>
                <div className="h2 proj-action-title">{menuProject.title}</div>
              </div>
              <button
                type="button"
                className="sheet-close"
                onClick={() => setProjectMenu(null)}
                aria-label="Close"
              >
                {IC.close}
              </button>
            </div>
            <div className="proj-action-list">
              {menuProject.id !== activeProjectId && (
                <button
                  type="button"
                  className="proj-action-btn"
                  onClick={() => {
                    setProjectMenu(null);
                    onActivateProject(menuProject.id);
                  }}
                >
                  {IC.check}
                  <span>Make active</span>
                </button>
              )}
              <button
                type="button"
                className="proj-action-btn"
                onClick={() => {
                  setProjectMenu(null);
                  setShareProjectId(menuProject.id);
                }}
              >
                {IC.share}
                <span>{menuProject.shareToken ? 'Manage share link' : 'Share project'}</span>
              </button>
              <button
                type="button"
                className="proj-action-btn is-danger"
                disabled={!canDeleteProject}
                onClick={() => {
                  setProjectMenu(null);
                  onDeleteProject(menuProject.id);
                }}
              >
                {IC.trash}
                <span>
                  {canDeleteProject ? 'Delete project' : 'Keep at least one project'}
                </span>
              </button>
              <button
                type="button"
                className="proj-action-btn is-cancel"
                onClick={() => setProjectMenu(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {shareProject && (
        <ShareProjectSheet
          project={shareProject}
          onProjectsRefresh={onProjectsRefresh}
          onClose={() => setShareProjectId(null)}
          onToast={onToast}
        />
      )}
    </>
  );
}

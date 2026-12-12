'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { IC } from '@/components/Icons';
import { CookView } from '@/components/CookView';
import { ProjectsView } from '@/components/ProjectsView';
import { RecipeView } from '@/components/RecipeView';
import { ShoppingView } from '@/components/ShoppingView';
import { TimerDock, TimerSheet } from '@/components/TimerDockAndSheet';
import { useTimers } from '@/components/useTimers';
import { recipeCacheKey } from '@/lib/format';
import type { CookPayload, KitchenTimer, ProjectItem, RecipeDetail } from '@/lib/types';

interface CambridgeAppProps {
  initialProjects: ProjectItem[];
  initialTimers: KitchenTimer[];
  initialCook?: CookPayload | null;
  initialRecipes?: RecipeDetail[];
}

export function CambridgeApp({
  initialProjects,
  initialTimers,
  initialCook = null,
  initialRecipes = [],
}: CambridgeAppProps) {
  const router = useRouter();
  const [tab, setTab] = useState<'projects' | 'cook' | 'shopping'>('cook');
  const [projects, setProjects] = useState<ProjectItem[]>(initialProjects);
  const [cookCache, setCookCache] = useState<Record<string, CookPayload>>(() =>
    initialCook ? { [initialCook.projectId]: initialCook } : {},
  );
  const initialActiveProjectId =
    (initialProjects.find((p) => p.isActive) || initialProjects[0])?.id || null;
  const [recipeCache, setRecipeCache] = useState<Record<string, RecipeDetail>>(() => {
    const map: Record<string, RecipeDetail> = {};
    for (const r of initialRecipes) {
      map[recipeCacheKey(r.id, initialActiveProjectId)] = r;
    }
    return map;
  });
  const recipeCacheRef = useRef<Record<string, RecipeDetail>>(recipeCache);
  recipeCacheRef.current = recipeCache;
  const inFlightRecipesRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const [recipeSheet, setRecipeSheet] = useState<{
    recipeId: number;
    focusStepIdx: number | null;
    projectId?: string | null;
  } | null>(null);
  const [timerSheetOpen, setTimerSheetOpen] = useState(false);
  const [cookJumpTarget, setCookJumpTarget] = useState<{
    recipeId: number;
    focusStepIdx: number | null;
    seq: number;
  } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Close mobile recipe sheet when resizing onto desktop Cook split view
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 860px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches && tab === 'cook') setRecipeSheet(null);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [tab]);

  // Escape dismisses open recipe sheet (unless TimerSheet is open above it)
  useEffect(() => {
    if (!recipeSheet || timerSheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setRecipeSheet(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recipeSheet, timerSheetOpen]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2200);
  }, []);

  const { timers, nowMs, startTimer, toggleTimer, addMinutes, deleteTimer } = useTimers(
    initialTimers,
    showToast,
  );

  const cacheRecipes = useCallback((list: RecipeDetail[], projectId?: string | null) => {
    if (!list || list.length === 0) return;
    setRecipeCache((prev) => {
      const next = { ...prev };
      for (const r of list) {
        next[recipeCacheKey(r.id, projectId)] = r;
      }
      return next;
    });
  }, []);

  const cacheRecipe = useCallback((rec: RecipeDetail, projectId?: string | null) => {
    setRecipeCache((prev) => ({ ...prev, [recipeCacheKey(rec.id, projectId)]: rec }));
  }, []);

  const activeProj = projects.find((p) => p.isActive) || projects[0];
  const activeProjectId = activeProj?.id || '';
  const openProj = openProjectId ? projects.find((p) => p.id === openProjectId) || null : null;

  // Quietly prefetch any recipes in the active or open project that aren't cached yet
  const activePrefetchKey = activeProj
    ? `${activeProj.id}:${[...activeProj.recipeIds].sort((a, b) => a - b).join(',')}`
    : '';
  const openPrefetchKey =
    openProj && openProj.id !== activeProj?.id
      ? `${openProj.id}:${[...openProj.recipeIds].sort((a, b) => a - b).join(',')}`
      : '';

  useEffect(() => {
    const targets = [activePrefetchKey, openPrefetchKey].filter(Boolean);
    for (const entry of targets) {
      const colonIdx = entry.indexOf(':');
      const pid = entry.slice(0, colonIdx);
      const ids = entry
        .slice(colonIdx + 1)
        .split(',')
        .map(Number)
        .filter(Boolean);
      const missing = ids.filter((id) => {
        const k = recipeCacheKey(id, pid);
        return !recipeCacheRef.current[k] && !inFlightRecipesRef.current.has(k);
      });
      if (missing.length === 0) continue;

      missing.forEach((id) => inFlightRecipesRef.current.add(recipeCacheKey(id, pid)));
      fetch(`/api/recipes?ids=${missing.join(',')}&projectId=${encodeURIComponent(pid)}`)
        .then((res) => (res.ok ? (res.json() as Promise<{ recipes?: RecipeDetail[] }>) : null))
        .then((data) => {
          if (mountedRef.current && Array.isArray(data?.recipes) && data.recipes.length > 0) {
            cacheRecipes(data.recipes, pid);
          }
        })
        .catch(() => {})
        .finally(() => {
          missing.forEach((id) => inFlightRecipesRef.current.delete(recipeCacheKey(id, pid)));
        });
    }
  }, [activePrefetchKey, openPrefetchKey, cacheRecipes]);

  async function handleCreateProject() {
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'New project', isActive: false }),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.projects)) setProjects(data.projects);
      if (Array.isArray(data.recipeDetails) && data.recipeDetails.length > 0) {
        cacheRecipes(data.recipeDetails, data.project?.id ?? null);
      }
      if (data.project?.id) setOpenProjectId(data.project.id);
    }
  }

  async function handleActivateProject(id: string) {
    const target = projects.find((p) => p.id === id);
    setProjects((prev) => prev.map((p) => ({ ...p, isActive: p.id === id })));
    if (target) showToast(`Active · ${target.title}`);
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: true }),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.projects)) setProjects(data.projects);
      if (Array.isArray(data.recipeDetails) && data.recipeDetails.length > 0) {
        cacheRecipes(data.recipeDetails, data.project?.id ?? null);
      }
    }
  }

  async function handleDeleteProject(id: string) {
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.projects)) setProjects(data.projects);
      if (openProjectId === id) setOpenProjectId(null);
      showToast('Project deleted');
    } else {
      showToast('Could not delete project');
    }
  }

  async function handleUpdateTitle(id: string, title: string) {
    setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, title } : p)));
    await fetch(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
  }

  async function handleToggleRecipe(projectId: string, recipeId: number) {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toggleRecipeId: recipeId }),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.projects)) setProjects(data.projects);
      if (Array.isArray(data.recipeDetails) && data.recipeDetails.length > 0) {
        cacheRecipes(data.recipeDetails, data.project?.id ?? null);
      }
    }
  }

  function handleRecipeUpdated(updated: RecipeDetail, scopedProjectId?: string | null) {
    const primaryKey = recipeCacheKey(updated.id, scopedProjectId);
    setRecipeCache((prev) => {
      const next = { ...prev, [primaryKey]: updated };
      for (const [k, existing] of Object.entries(prev)) {
        if (existing.id === updated.id && k !== primaryKey) {
          next[k] = {
            ...existing,
            rating: updated.rating,
            timesCooked: updated.timesCooked,
            lastCookedAt: updated.lastCookedAt,
            feedback: updated.feedback,
            feedbackCount: updated.feedback.length,
          };
        }
      }
      return next;
    });

    setProjects((prev) =>
      prev.map((p) => ({
        ...p,
        recipes: p.recipes.map((r) => {
          if (r.id !== updated.id) return r;
          const isScoped = Boolean(scopedProjectId && p.id === scopedProjectId);
          return {
            ...r,
            rating: updated.rating,
            timesCooked: updated.timesCooked,
            feedbackCount: updated.feedback.length,
            ...(isScoped
              ? {
                  adjustedSummary: updated.adjustedSummary ?? null,
                  totalMinutes: updated.totalMinutes,
                  yieldText: updated.yieldText,
                }
              : {}),
          };
        }),
      })),
    );

    if (scopedProjectId) {
      setCookCache((prev) => {
        const existing = prev[scopedProjectId];
        if (!existing || !existing.recipes) return prev;
        return {
          ...prev,
          [scopedProjectId]: {
            ...existing,
            recipes: existing.recipes.map((r) =>
              r.id === updated.id
                ? {
                    ...r,
                    adjustedSummary: updated.adjustedSummary ?? null,
                    totalMinutes: updated.totalMinutes,
                    yieldText: updated.yieldText,
                    rating: updated.rating,
                    timesCooked: updated.timesCooked,
                    feedbackCount: updated.feedback.length,
                  }
                : r,
            ),
          },
        };
      });
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login');
    router.refresh();
  }

  return (
    <div className="app-shell">
      {/* Desktop / Tablet Left Sidebar */}
      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <div className="sidebar-wordmark">
            <span className="sidebar-mark" aria-hidden="true">K</span>
            <div className="sidebar-title">Kitchen</div>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Primary">
          <button
            type="button"
            className={`sidebar-link ${tab === 'projects' ? 'is-active' : ''}`}
            onClick={() => setTab('projects')}
          >
            {IC.projects}
            <span>Projects</span>
          </button>
          <button
            type="button"
            className={`sidebar-link ${tab === 'cook' ? 'is-active' : ''}`}
            onClick={() => setTab('cook')}
          >
            {IC.cook}
            <span>Cook</span>
          </button>
          <button
            type="button"
            className={`sidebar-link ${tab === 'shopping' ? 'is-active' : ''}`}
            onClick={() => setTab('shopping')}
          >
            {IC.shopping}
            <span>Shopping</span>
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
          {timers.length === 0 && (
            <button
              type="button"
              className="link-btn"
              onClick={() => setTimerSheetOpen(true)}
            >
              Timers
            </button>
          )}
          <button
            type="button"
            className="link-btn"
            onClick={handleLogout}
          >
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="app-main">
        {tab === 'projects' && (
          <ProjectsView
            projects={projects}
            activeProjectId={activeProjectId}
            openProjectId={openProjectId}
            onSelectProject={setOpenProjectId}
            onActivateProject={handleActivateProject}
            onCreateProject={handleCreateProject}
            onDeleteProject={handleDeleteProject}
            onUpdateTitle={handleUpdateTitle}
            onToggleRecipe={handleToggleRecipe}
            onProjectsRefresh={setProjects}
            onCacheRecipes={cacheRecipes}
            onOpenRecipe={(rid, pid) =>
              setRecipeSheet({ recipeId: rid, focusStepIdx: null, projectId: pid ?? null })
            }
            onLogout={handleLogout}
            onToast={showToast}
          />
        )}

        {tab === 'cook' && (
          activeProjectId ? (
            <CookView
              activeProjectId={activeProjectId}
              projectTitle={activeProj?.title}
              activeProjectRecipeIds={activeProj?.recipeIds || []}
              activeProjectRecipes={activeProj?.recipes || []}
              initialData={cookCache[activeProjectId] ?? null}
              onDataChange={(payload) =>
                setCookCache((prev) => ({ ...prev, [payload.projectId]: payload }))
              }
              recipeCache={recipeCache}
              onCacheRecipe={cacheRecipe}
              timers={timers}
              nowMs={nowMs}
              onStartTimer={startTimer}
              onOpenTimers={() => setTimerSheetOpen(true)}
              jumpTarget={cookJumpTarget}
              onOpenRecipeMobile={(rid, stepIdx) =>
                setRecipeSheet({
                  recipeId: rid,
                  focusStepIdx: stepIdx ?? null,
                  projectId: activeProjectId,
                })
              }
              onAddRecipeToActive={(rid) => handleToggleRecipe(activeProjectId, rid)}
              onRecipeUpdated={handleRecipeUpdated}
              onToast={showToast}
            />
          ) : (
            <div className="screen">
              <h1 className="h1">Cook</h1>
              <div className="empty-msg">No active project yet.</div>
              <button type="button" className="btn-small primary lg" onClick={handleCreateProject}>
                + New project
              </button>
            </div>
          )
        )}

        {tab === 'shopping' && (
          activeProjectId ? (
            <ShoppingView
              activeProjectId={activeProjectId}
              onOpenRecipe={(rid) =>
                setRecipeSheet({
                  recipeId: rid,
                  focusStepIdx: null,
                  projectId: activeProjectId,
                })
              }
              onToast={showToast}
            />
          ) : (
            <div className="screen">
              <h1 className="h1">Shopping</h1>
              <div className="empty-msg">No active project yet.</div>
              <button type="button" className="btn-small primary lg" onClick={handleCreateProject}>
                + New project
              </button>
            </div>
          )
        )}

        {/* Mobile Timer Dock + Bottom Tab Bar */}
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
              className={`tab-link ${tab === 'projects' ? 'is-active' : ''}`}
              onClick={() => {
                if (tab === 'projects') setOpenProjectId(null);
                setTab('projects');
              }}
            >
              {IC.projects}
              <span className="tab-label">Projects</span>
            </button>
            <button
              type="button"
              className={`tab-link ${tab === 'cook' ? 'is-active' : ''}`}
              onClick={() => setTab('cook')}
            >
              {IC.cook}
              <span className="tab-label">Cook</span>
            </button>
            <button
              type="button"
              className={`tab-link ${tab === 'shopping' ? 'is-active' : ''}`}
              onClick={() => setTab('shopping')}
            >
              {IC.shopping}
              <span className="tab-label">Shopping</span>
            </button>
          </nav>
        </div>
      </main>

      {/* Universal Recipe Sheet (bottom sheet on mobile, right drawer on desktop) */}
      {recipeSheet && (() => {
        const sheetProj = recipeSheet.projectId
          ? projects.find((p) => p.id === recipeSheet.projectId) || null
          : null;
        const sheetInProj = Boolean(
          sheetProj && sheetProj.recipeIds.includes(recipeSheet.recipeId),
        );
        const effectiveSheetProjId = sheetInProj && sheetProj ? sheetProj.id : null;
        return (
          <div className="sheet-root">
            <div className="sheet-dim" onClick={() => setRecipeSheet(null)} />
            <div className="sheet as-drawer" role="dialog" aria-modal="true" aria-label="Recipe">
              <div className="sheet-grip" onClick={() => setRecipeSheet(null)}>
                <div />
              </div>
              <RecipeView
                recipeId={recipeSheet.recipeId}
                projectId={effectiveSheetProjId}
                inProject={sheetInProj}
                focusStepIdx={recipeSheet.focusStepIdx}
                cachedRecipe={
                  recipeCache[recipeCacheKey(recipeSheet.recipeId, effectiveSheetProjId)] ?? null
                }
                onCacheRecipe={cacheRecipe}
                timers={timers}
                nowMs={nowMs}
                onStartTimer={startTimer}
                onOpenRecipe={(rid, idx) =>
                  setRecipeSheet({
                    recipeId: rid,
                    focusStepIdx: idx ?? null,
                    projectId: recipeSheet.projectId ?? null,
                  })
                }
                onAddToActiveProject={
                  activeProjectId
                    ? (rid) => handleToggleRecipe(activeProjectId, rid)
                    : undefined
                }
                activeProjectRecipeIds={activeProj?.recipeIds || []}
                onClose={() => setRecipeSheet(null)}
                onRecipeUpdated={handleRecipeUpdated}
                onToast={showToast}
              />
            </div>
          </div>
        );
      })()}

      {/* Timers Manager Sheet */}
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
            if (tab === 'cook' && typeof window !== 'undefined' && window.innerWidth >= 860) {
              setCookJumpTarget({ recipeId: rid, focusStepIdx: stepIdx, seq: Date.now() });
              return;
            }
            setRecipeSheet({
              recipeId: rid,
              focusStepIdx: stepIdx,
              projectId: activeProjectId || null,
            });
          }}
        />
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

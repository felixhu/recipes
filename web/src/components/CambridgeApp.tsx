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
  const [tab, setTab] = useState<'projects' | 'shopping' | 'cook'>('projects');
  const [projects, setProjects] = useState<ProjectItem[]>(initialProjects);
  const [cookCache, setCookCache] = useState<Record<string, CookPayload>>(() =>
    initialCook ? { [initialCook.projectId]: initialCook } : {},
  );
  const [recipeCache, setRecipeCache] = useState<Record<number, RecipeDetail>>(() => {
    const map: Record<number, RecipeDetail> = {};
    for (const r of initialRecipes) {
      map[r.id] = r;
    }
    return map;
  });
  const recipeCacheRef = useRef<Record<number, RecipeDetail>>(recipeCache);
  recipeCacheRef.current = recipeCache;
  const inFlightRecipesRef = useRef<Set<number>>(new Set());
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
  } | null>(null);
  const [timerSheetOpen, setTimerSheetOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2200);
  }, []);

  const { timers, nowMs, startTimer, toggleTimer, addMinutes, deleteTimer } = useTimers(
    initialTimers,
    showToast,
  );

  const cacheRecipes = useCallback((list: RecipeDetail[]) => {
    if (!list || list.length === 0) return;
    setRecipeCache((prev) => {
      const next = { ...prev };
      for (const r of list) {
        next[r.id] = r;
      }
      return next;
    });
  }, []);

  const cacheRecipe = useCallback((rec: RecipeDetail) => {
    setRecipeCache((prev) => ({ ...prev, [rec.id]: rec }));
  }, []);

  const activeProj = projects.find((p) => p.isActive) || projects[0];
  const activeProjectId = activeProj?.id || '';
  const openProj = openProjectId ? projects.find((p) => p.id === openProjectId) || null : null;

  // Quietly prefetch any recipes in the active or open project that aren't cached yet
  const targetRecipeIdsKey = Array.from(
    new Set([...(activeProj?.recipeIds || []), ...(openProj?.recipeIds || [])]),
  )
    .sort((a, b) => a - b)
    .join(',');

  useEffect(() => {
    if (!targetRecipeIdsKey) return;
    const ids = targetRecipeIdsKey.split(',').map(Number).filter(Boolean);
    const missing = ids.filter(
      (id) => !recipeCacheRef.current[id] && !inFlightRecipesRef.current.has(id),
    );
    if (missing.length === 0) return;

    missing.forEach((id) => inFlightRecipesRef.current.add(id));
    fetch(`/api/recipes?ids=${missing.join(',')}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ recipes?: RecipeDetail[] }>) : null))
      .then((data) => {
        if (mountedRef.current && Array.isArray(data?.recipes) && data.recipes.length > 0) {
          cacheRecipes(data.recipes);
        }
      })
      .catch(() => {})
      .finally(() => {
        missing.forEach((id) => inFlightRecipesRef.current.delete(id));
      });
  }, [targetRecipeIdsKey, cacheRecipes]);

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
        cacheRecipes(data.recipeDetails);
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
        cacheRecipes(data.recipeDetails);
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
        cacheRecipes(data.recipeDetails);
      }
    }
  }

  function handleRecipeUpdated(updated: RecipeDetail) {
    cacheRecipe(updated);
    setProjects((prev) =>
      prev.map((p) => ({
        ...p,
        recipes: p.recipes.map((r) =>
          r.id === updated.id
            ? {
                ...r,
                rating: updated.rating,
                timesCooked: updated.timesCooked,
                feedbackCount: updated.feedback.length,
              }
            : r,
        ),
      })),
    );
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
          <div className="sidebar-title">Kitchen</div>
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
            className={`sidebar-link ${tab === 'shopping' ? 'is-active' : ''}`}
            onClick={() => setTab('shopping')}
          >
            {IC.shopping}
            <span>Shopping</span>
          </button>
          <button
            type="button"
            className={`sidebar-link ${tab === 'cook' ? 'is-active' : ''}`}
            onClick={() => setTab('cook')}
          >
            {IC.cook}
            <span>Cook</span>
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
          <button
            type="button"
            className="link-btn"
            style={{ color: 'var(--ink-faint)' }}
            onClick={() => setTimerSheetOpen(true)}
          >
            Timers{timers.length ? ` (${timers.length})` : ''}
          </button>
          <button
            type="button"
            className="link-btn"
            style={{ color: 'var(--ink-faint)' }}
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
            onOpenRecipe={(rid) => setRecipeSheet({ recipeId: rid, focusStepIdx: null })}
            onToast={showToast}
          />
        )}

        {tab === 'shopping' && activeProjectId && (
          <ShoppingView
            activeProjectId={activeProjectId}
            onOpenRecipe={(rid) => setRecipeSheet({ recipeId: rid, focusStepIdx: null })}
            onToast={showToast}
          />
        )}

        {tab === 'cook' && activeProjectId && (
          <CookView
            activeProjectId={activeProjectId}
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
            onOpenRecipeMobile={(rid, stepIdx) =>
              setRecipeSheet({ recipeId: rid, focusStepIdx: stepIdx ?? null })
            }
            onAddRecipeToActive={(rid) => handleToggleRecipe(activeProjectId, rid)}
            onRecipeUpdated={handleRecipeUpdated}
            onToast={showToast}
          />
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
              className={`tab-link ${tab === 'shopping' ? 'is-active' : ''}`}
              onClick={() => setTab('shopping')}
            >
              {IC.shopping}
              <span className="tab-label">Shopping</span>
            </button>
            <button
              type="button"
              className={`tab-link ${tab === 'cook' ? 'is-active' : ''}`}
              onClick={() => setTab('cook')}
            >
              {IC.cook}
              <span className="tab-label">Cook</span>
            </button>
          </nav>
        </div>
      </main>

      {/* Universal Recipe Sheet (bottom sheet on mobile, right drawer on desktop) */}
      {recipeSheet && (
        <div className="sheet-root">
          <div className="sheet-dim" onClick={() => setRecipeSheet(null)} />
          <div className="sheet as-drawer">
            <div className="sheet-grip" onClick={() => setRecipeSheet(null)}>
              <div />
            </div>
            <RecipeView
              recipeId={recipeSheet.recipeId}
              focusStepIdx={recipeSheet.focusStepIdx}
              cachedRecipe={recipeCache[recipeSheet.recipeId] ?? null}
              onCacheRecipe={cacheRecipe}
              timers={timers}
              nowMs={nowMs}
              onStartTimer={startTimer}
              onOpenRecipe={(rid, idx) =>
                setRecipeSheet({ recipeId: rid, focusStepIdx: idx ?? null })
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
      )}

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
            setRecipeSheet({ recipeId: rid, focusStepIdx: stepIdx });
          }}
        />
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

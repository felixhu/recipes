import type { Metadata } from 'next';
import { after } from 'next/server';
import { SharedProjectApp } from '@/components/SharedProjectApp';
import { getCachedCookPayload, warmCookTimesheet } from '@/lib/cook';
import { getRecipeDetailsByIds } from '@/lib/queries';
import { getProjectByShareToken } from '@/lib/share';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const project = await getProjectByShareToken(token);
  if (!project) {
    return { title: 'Link unavailable · Kitchen' };
  }
  return {
    title: `${project.title} · Kitchen`,
    description: `Shopping list and cooking timesheet for ${project.title}.`,
  };
}

export default async function SharedProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  const project = await getProjectByShareToken(token);

  if (!project) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <div className="kicker">Kitchen</div>
          <h1 className="h1" style={{ marginBottom: 10 }}>
            Link unavailable
          </h1>
          <p style={{ fontSize: 14.5, color: 'var(--ink-soft)', lineHeight: 1.55 }}>
            This shared project link has been revoked or does not exist. Ask the host for a fresh
            share link.
          </p>
        </div>
      </div>
    );
  }

  const initialTab = query.tab === 'shopping' ? 'shopping' : 'cook';
  const [initialCook, initialRecipes] = await Promise.all([
    getCachedCookPayload(project),
    getRecipeDetailsByIds(project.recipeIds, { stripPrivate: true, projectId: project.id }),
  ]);
  const needsWarm =
    project.recipeIds.length > 0 &&
    (!initialCook || initialRecipes.some((r) => r.stepTimers === null));
  if (needsWarm) {
    after(() => warmCookTimesheet(project));
  }

  return (
    <SharedProjectApp
      project={project}
      shareToken={token}
      initialTab={initialTab}
      initialCook={initialCook}
      initialRecipes={initialRecipes}
    />
  );
}

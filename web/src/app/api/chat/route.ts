import { NextRequest, after } from 'next/server';
import { warmCookTimesheetByProjectId } from '@/lib/cook';
import { getSql } from '@/lib/db';
import {
  getProjectMessages,
  getRecipeDetailsByIds,
  getRecipeSummariesByIds,
  listProjects,
  searchRecipes,
} from '@/lib/queries';
import {
  getChatModel,
  openRouterComplete,
  openRouterStream,
  type ORMessage,
  type ORToolDef,
} from '@/lib/openrouter';
import { formatSourceLabel, fmtMinutes } from '@/lib/format';
import type { RecipeSummary } from '@/lib/types';

export const maxDuration = 60;

const TOOLS: ORToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'search_recipes',
      description:
        'Search the household database of 4,720 real recipes using hybrid semantic + keyword search and structured filters (author, time, effort, ingredients, rating, cooked history, personal notes). Always call this before recommending recipes.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Natural language search query or dish/vibe keywords (e.g. "cozy braised lamb", "bright spring vegetable side", "tomato pasta").',
          },
          author: {
            type: 'string',
            description: 'Filter by author or source name (e.g. "Alice Waters", "Paula Wolfert", "David Lebovitz", "Fallow", "Giuliano Hazan", "Smitten Kitchen", "Ottolenghi").',
          },
          max_minutes: {
            type: 'number',
            description: 'Maximum total cook + prep time in minutes.',
          },
          effort: {
            type: 'string',
            enum: ['easy', 'medium', 'project'],
            description: 'Effort level filter.',
          },
          role: {
            type: 'string',
            enum: ['dish', 'component', 'both'],
            description: 'Filter by full dish vs component sub-recipe.',
          },
          include_ingredients: {
            type: 'array',
            items: { type: 'string' },
            description: 'Ingredients that MUST appear in the recipe (e.g. ["chicken", "fennel"]).',
          },
          exclude_ingredients: {
            type: 'array',
            items: { type: 'string' },
            description: 'Ingredients to exclude (e.g. ["pork", "shellfish", "dairy", "chile", "jalapeno", "cayenne"]).',
          },
          exclude_recipe_ids: {
            type: 'array',
            items: { type: 'number' },
            description:
              'Additional recipe IDs to exclude from results (recipes already shown in this project are excluded automatically by default).',
          },
          include_already_shown: {
            type: 'boolean',
            description:
              'Set true ONLY if the user explicitly asks to search for or revisit a recipe already shown earlier in this project.',
          },
          untried_only: {
            type: 'boolean',
            description: 'Set true when user asks for new recipes they have not made yet (times_cooked = 0).',
          },
          cooked_before: {
            type: 'boolean',
            description: 'Set true when user asks for recipes they have made before.',
          },
          min_rating: {
            type: 'number',
            description: 'Minimum star rating 1-5 (e.g. 4 when user asks for favorites / recipes they love).',
          },
          feedback_query: {
            type: 'string',
            description: 'Search text inside the household personal notes/comments on recipes.',
          },
          limit: {
            type: 'number',
            description: 'Max results to return (default 20, max 50). Use 30–50 when the user asks for many recipes or a specific larger count.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recipe_details',
      description:
        'Fetch exact ingredients, method steps, timing, linked sub-recipes, star rating, and past household comments for up to 6 recipe IDs. Use this to verify freezer-friendliness, oven temperatures, parallel timing, and ingredient overlap before proposing a final set.',
      parameters: {
        type: 'object',
        properties: {
          recipe_ids: {
            type: 'array',
            items: { type: 'number' },
            description: 'Up to 6 real recipe IDs returned by search_recipes.',
          },
        },
        required: ['recipe_ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_recipes',
      description:
        'Attach NEW verified real recipe cards to your response and optionally update the project pinned recipe set and title.',
      parameters: {
        type: 'object',
        properties: {
          recipe_ids: {
            type: 'array',
            items: { type: 'number' },
            description:
              'Ordered list of ONLY NEW real recipe IDs to show as cards in this reply (default 5; up to 30 when the user asks for more or a specific count). Do NOT repeat recipes already proposed earlier in this project unless the user explicitly asks for them by name.',
          },
          set_action: {
            type: 'string',
            enum: ['replace', 'swap', 'add', 'none'],
            description:
              'How to update the project pinned recipe set: "replace" replaces the entire pinned set with recipe_ids (initial plan or full refresh); "swap" removes remove_recipe_ids from the pinned set and adds recipe_ids (keeps unchanged pinned dishes without re-showing their cards); "add" appends recipe_ids to the pinned set; "none" shows recipe_ids as browsable options without changing the pinned set.',
          },
          remove_recipe_ids: {
            type: 'array',
            items: { type: 'number' },
            description:
              'Recipe IDs to remove from the project pinned set (used with set_action="swap" or when dropping non-compliant/unwanted dishes).',
          },
          update_project_set: {
            type: 'boolean',
            description:
              'Deprecated alias for set_action (true="replace", false="none"). Prefer set_action.',
          },
          allow_previously_shown: {
            type: 'boolean',
            description:
              'Set true ONLY if the user explicitly asked by name to bring back a recipe already shown earlier in this project.',
          },
          suggested_title: {
            type: 'string',
            description: 'Short 2-4 word title for the cooking project if currently "New project".',
          },
        },
        required: ['recipe_ids'],
      },
    },
  },
];

function summarizeForLLM(r: RecipeSummary) {
  return {
    id: r.id,
    title: r.title,
    author: formatSourceLabel(r.author, r.sourceSite),
    source: r.sourceSite,
    kind: r.kind,
    minutes: r.totalMinutes,
    effort: r.effort,
    yield: r.yieldText,
    rating: r.rating,
    times_cooked: r.timesCooked,
    notes_count: r.feedbackCount,
    role: r.role,
  };
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const projectId = typeof body?.projectId === 'string' ? body.projectId : '';
  const userText = typeof body?.message === 'string' ? body.message.trim() : '';

  if (!projectId || !userText) {
    return new Response(JSON.stringify({ error: 'projectId and message required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const sql = getSql();
  const projects = await listProjects();
  const project = projects.find((p) => p.id === projectId);
  if (!project) {
    return new Response(JSON.stringify({ error: 'Project not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Persist user message immediately
  const userMsgId = `m-${Date.now()}-u`;
  await sql`
    INSERT INTO project_messages (id, project_id, role, content, proposed_recipe_ids)
    VALUES (${userMsgId}, ${projectId}, 'user', ${userText}, '{}'::bigint[])
  `;
  await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;

  const history = await getProjectMessages(projectId);

  let warmPromise: Promise<void> | null = null;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      try {
        const pinnedIdSet = new Set<number>(project.recipeIds);
        const previouslyProposedMap = new Map<number, RecipeSummary>();
        for (const m of history) {
          if (m.role === 'assistant' && m.proposedRecipes) {
            for (const r of m.proposedRecipes) {
              previouslyProposedMap.set(r.id, r);
            }
          }
        }
        const previouslyProposedIds = new Set<number>(previouslyProposedMap.keys());
        const alreadyInProjectIds = new Set<number>([
          ...previouslyProposedIds,
          ...pinnedIdSet,
        ]);
        const dismissedRecipes = Array.from(previouslyProposedMap.values()).filter(
          (r) => !pinnedIdSet.has(r.id),
        );

        const currentSetDesc = project.recipes.length
          ? project.recipes
              .map(
                (r) =>
                  `- [${r.id}] ${r.title} (${formatSourceLabel(r.author, r.sourceSite)}${
                    r.totalMinutes ? `, ${fmtMinutes(r.totalMinutes)}` : ''
                  })`,
              )
              .join('\n')
          : '(none yet)';

        const dismissedDesc = dismissedRecipes.length
          ? `\nPreviously shown in this project and NOT pinned (user skipped or removed — DO NOT recommend again unless explicitly asked by name):\n${dismissedRecipes
              .map((r) => `- [${r.id}] ${r.title}`)
              .join('\n')}`
          : '';

        const systemPrompt = `You are a culinary meal-planning assistant for a home cook's private library of 4,720 real recipes (Alice Waters / Chez Panisse, Paula Wolfert, David Lebovitz, Fallow, The Guardian, Great British Chefs, Smitten Kitchen, King Arthur Baking, RecipeTin Eats, House Favorites, and more).

CRITICAL RULES:
1. REAL RECIPES ONLY: Never invent a recipe, never fabricate a recipe ID, never rewrite or modify recipe amounts/steps. Every dish you recommend MUST come from search_recipes in this conversation.
2. ALWAYS call search_recipes first when the user wants ideas, swaps, additions, or answers about their library. Use get_recipe_details on your top candidates to verify oven temps, parallel cookability, freezer suitability, shared ingredients, or past personal notes.
3. NO REPEAT RECIPES OR DUPLICATE DISH TYPES:
   - Never re-serve recipes already proposed in earlier turns of this project (whether currently pinned or previously skipped/removed) unless the user explicitly asks by name to revisit one. search_recipes automatically excludes already-shown recipes.
   - Also diversify dish types and formats across turns: if the project already has a porridge and granola bars, do NOT suggest another porridge or another granola unless the user explicitly asks for variations of that dish—branch into genuinely different formats, textures, and flavors.
4. RECIPE COUNT & SWAPPING VS REPLACING:
   - ALWAYS call propose_recipes before writing your final reply whenever recommending, swapping, or updating dishes.
   - COUNT: Default to **5** recipes per reply unless the user specifies a different count (e.g. a 3-dish dinner, "give me 15 more", "show me 25") or uses a fuzzy request for more ("give me a lot", "show me plenty", "big list" → aim for **12–20** diverse recipes; max **30**). When the user asks for more than 5, pass a larger limit (30–50) to search_recipes (or run multiple targeted searches) so you have enough strong, varied matches.
   - When returning a large browsing list (e.g. >6 options like "give me a lot" or "give me 15 more"), use set_action="none" so the user can tap + on the ones they want without flooding their pinned set.
   - When keeping some currently pinned recipes and swapping out others, use set_action="swap" with remove_recipe_ids=[ids to remove] and recipe_ids=[ONLY the brand-new replacement IDs]. Never re-list unchanged pinned recipes in recipe_ids — they remain pinned automatically.
   - When creating an initial compact plan (e.g. 2–6 dishes) or replacing the whole plan, use set_action="replace" with all-new recipe_ids.
   - When adding dishes to the current set, use set_action="add". When just offering extra options to browse, use set_action="none".
5. STRICT DIETARY & CONSTRAINT COMPLIANCE: When the user adds or changes constraints (e.g. kosher-style / no pork or shellfish, nut-free, dairy-free, vegetarian, not spicy), ALWAYS pass exclude_ingredients to search_recipes AND call get_recipe_details on any currently pinned recipes you plan to keep to verify their actual ingredient list has zero violations. If a pinned recipe violates the constraint (e.g. contains pork or red pepper flakes), remove it via remove_recipe_ids and replace it with a real compliant recipe — NEVER tell the user to keep a non-compliant recipe by modifying it.
6. CONCISE EDITORIAL PROSE (NO REDUNDANT BULLET LISTS): Interactive recipe cards showing each recipe's full title, author, and cook time render directly beneath your message. Do NOT write a bulleted list repeating every recipe title, author, and duration, and do NOT open with generic filler like "Here are four great options:". Instead, write 1 brief, warm, editorial paragraph (2–4 sentences max, plain prose with no markdown bullets or **asterisks**) highlighting the overall vibe, how the dishes work together or broaden what's already pinned (timing, oven temps, make-ahead storage, flavor balance), and let the cards below carry the titles and metadata.
7. If the user asks for "new recipes I haven't made", use untried_only=true. If they ask for "favorites" or "recipes I love", use min_rating=4 (and if none are rated yet, tell them gently and search normally).

Current project: "${project.title}"
Current pinned recipe set:
${currentSetDesc}${dismissedDesc}`;

        const messages: ORMessage[] = [{ role: 'system', content: systemPrompt }];
        const recent = history.slice(-14);
        for (const m of recent) {
          let content = m.content;
          if (m.role === 'assistant' && m.proposedRecipes && m.proposedRecipes.length > 0) {
            const idsStr = m.proposedRecipes
              .map((r) => `[${r.id}] ${r.title}`)
              .join(', ');
            content += `\n(Proposed recipes: ${idsStr})`;
          }
          messages.push({ role: m.role, content });
        }

        let proposedIds: number[] = [];
        let updatedTitle: string | undefined;
        let finalReply = '';

        // Tool-calling loop (up to 5 rounds)
        for (let step = 0; step < 5; step++) {
          const resp = await openRouterComplete({
            model: getChatModel(),
            messages,
            tools: TOOLS,
            temperature: 0.35,
            reasoning: { effort: 'low' },
            timeoutMs: 35_000,
          });
          const choice = resp?.choices?.[0];
          const msg = choice?.message;
          const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];

          if (toolCalls.length === 0) {
            // No more tool calls — stream or emit the reply text cleanly
            finalReply = (msg?.content || '').trim();
            if (finalReply) {
              // Stream in crisp chunks for responsive feel
              const chunkSize = 24;
              for (let i = 0; i < finalReply.length; i += chunkSize) {
                send('token', { delta: finalReply.slice(i, i + chunkSize) });
              }
            }
            break;
          }

          messages.push({
            role: 'assistant',
            content: msg?.content || null,
            tool_calls: toolCalls,
          });

          let calledProposeThisTurn = false;
          for (const tc of toolCalls) {
            const fnName = tc.function?.name;
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(tc.function?.arguments || '{}');
            } catch {
              args = {};
            }

            if (fnName === 'search_recipes') {
              const qLabel = typeof args.query === 'string' && args.query
                ? `Searching "${args.query}"…`
                : args.author
                ? `Searching ${String(args.author)}…`
                : 'Searching 4,720 recipes…';
              send('status', { text: qLabel });

              const explicitExcludeIds = Array.isArray(args.exclude_recipe_ids)
                ? args.exclude_recipe_ids
                    .map(Number)
                    .filter((n) => Number.isInteger(n) && n > 0)
                : [];
              const autoExclude = args.include_already_shown !== true && alreadyInProjectIds.size > 0;
              const combinedExcludeIds = autoExclude
                ? Array.from(new Set([...explicitExcludeIds, ...alreadyInProjectIds]))
                : explicitExcludeIds;

              const baseSearchParams = {
                query: typeof args.query === 'string' ? args.query : undefined,
                author: typeof args.author === 'string' ? args.author : undefined,
                maxMinutes: typeof args.max_minutes === 'number' ? args.max_minutes : undefined,
                effort:
                  args.effort === 'easy' || args.effort === 'medium' || args.effort === 'project'
                    ? (args.effort as 'easy' | 'medium' | 'project')
                    : undefined,
                role:
                  args.role === 'dish' || args.role === 'component' || args.role === 'both'
                    ? (args.role as 'dish' | 'component' | 'both')
                    : undefined,
                includeIngredients: Array.isArray(args.include_ingredients)
                  ? args.include_ingredients.map(String)
                  : undefined,
                excludeIngredients: Array.isArray(args.exclude_ingredients)
                  ? args.exclude_ingredients.map(String)
                  : undefined,
                untriedOnly: Boolean(args.untried_only),
                cookedBefore: Boolean(args.cooked_before),
                minRating: typeof args.min_rating === 'number' ? args.min_rating : undefined,
                feedbackQuery:
                  typeof args.feedback_query === 'string' ? args.feedback_query : undefined,
                limit: typeof args.limit === 'number' ? Math.min(Math.max(Math.round(args.limit), 1), 50) : 20,
              };

              let results = await searchRecipes({
                ...baseSearchParams,
                excludeRecipeIds: combinedExcludeIds,
              });
              let fellBackToAlreadyShown = false;
              if (results.length === 0 && autoExclude) {
                results = await searchRecipes({
                  ...baseSearchParams,
                  excludeRecipeIds: explicitExcludeIds,
                });
                fellBackToAlreadyShown = results.length > 0;
              }

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: 'search_recipes',
                content: JSON.stringify({
                  count: results.length,
                  excluded_previously_shown: autoExclude && !fellBackToAlreadyShown,
                  recipes: results.map((r) => ({
                    ...summarizeForLLM(r),
                    ...(alreadyInProjectIds.has(r.id)
                      ? { already_shown_in_project: true }
                      : {}),
                  })),
                }),
              });
            } else if (fnName === 'get_recipe_details') {
              send('status', { text: 'Inspecting candidate recipes…' });
              const ids = Array.isArray(args.recipe_ids)
                ? args.recipe_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 6)
                : [];
              const details = await getRecipeDetailsByIds(ids);
              const compact = details
                .map((d) => ({
                  id: d.id,
                  title: d.title,
                  author: formatSourceLabel(d.author, d.sourceSite),
                  total_minutes: d.totalMinutes,
                  yield: d.yieldText,
                  effort: d.effort,
                  rating: d.rating,
                  times_cooked: d.timesCooked,
                  ingredients: d.ingredients.map((i) => i.rawText).slice(0, 28),
                  steps_summary: d.instructions
                    .flatMap((s) => s.steps)
                    .join(' ')
                    .slice(0, 900),
                  personal_notes: d.feedback.map((f) => f.comment).slice(0, 5),
                  linked_subrecipes: d.links.map((l) => ({
                    id: l.recipeId,
                    title: l.title,
                    relation: l.relation,
                  })),
                }));

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: 'get_recipe_details',
                content: JSON.stringify({ recipes: compact }),
              });
            } else if (fnName === 'propose_recipes') {
              const rawIds = Array.isArray(args.recipe_ids)
                ? args.recipe_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
                : [];
              const removeIds = Array.isArray(args.remove_recipe_ids)
                ? Array.from(
                    new Set(
                      args.remove_recipe_ids
                        .map(Number)
                        .filter((n) => Number.isInteger(n) && n > 0),
                    ),
                  )
                : [];
              const uniqueIds = Array.from(new Set(rawIds)).slice(0, 30);
              const allowPreviouslyShown = Boolean(args.allow_previously_shown);

              const [verified, proposedDetails] = await Promise.all([
                getRecipeSummariesByIds(uniqueIds),
                getRecipeDetailsByIds(uniqueIds.slice(0, 10)),
              ]);
              const verifiedIds = verified.map((r) => r.id);
              const freshIds = verifiedIds.filter((id) => !previouslyProposedIds.has(id));
              const repeatedIds = verifiedIds.filter((id) => previouslyProposedIds.has(id));

              // Guard: reject proposals that ONLY repeat recipes already shown in this project
              if (
                previouslyProposedIds.size > 0 &&
                verifiedIds.length > 0 &&
                freshIds.length === 0 &&
                !allowPreviouslyShown &&
                step < 4
              ) {
                messages.push({
                  role: 'tool',
                  tool_call_id: tc.id,
                  name: 'propose_recipes',
                  content: JSON.stringify({
                    ok: false,
                    error:
                      'All recipe_ids were already shown in earlier turns of this project. Call search_recipes to pick fresh recipes from the library (already-shown recipes are filtered out automatically). If keeping some pinned dishes and swapping others, use set_action="swap" with remove_recipe_ids and pass ONLY the new replacement recipe IDs in recipe_ids. Set allow_previously_shown=true only if the user explicitly requested those exact dishes by name.',
                    repeated_ids: repeatedIds,
                  }),
                });
                continue;
              }

              calledProposeThisTurn = true;

              const rawAction = typeof args.set_action === 'string' ? args.set_action : '';
              const setAction: 'replace' | 'swap' | 'add' | 'none' =
                rawAction === 'replace' ||
                rawAction === 'swap' ||
                rawAction === 'add' ||
                rawAction === 'none'
                  ? rawAction
                  : removeIds.length > 0
                  ? 'swap'
                  : args.update_project_set === false || verifiedIds.length > 8
                  ? 'none'
                  : 'replace';

              // Only render fresh cards when the model mixed already-shown dishes into a replace/swap call
              const cardIds =
                !allowPreviouslyShown && freshIds.length > 0 && repeatedIds.length > 0
                  ? freshIds
                  : verifiedIds;
              const cardIdSet = new Set(cardIds);
              const cardSummaries = verified.filter((r) => cardIdSet.has(r.id));
              const cardDetails = proposedDetails.filter((r) => cardIdSet.has(r.id));
              proposedIds = cardIds;

              // Compute updated pinned recipe set cleanly
              let nextPinnedIds: number[] | null = null;
              if (setAction === 'replace' && verifiedIds.length > 0) {
                const removeSet = new Set(removeIds);
                nextPinnedIds = verifiedIds.filter((id) => !removeSet.has(id));
              } else if (setAction === 'swap') {
                const removeSet = new Set(removeIds);
                const kept = project.recipeIds.filter((id) => !removeSet.has(id));
                nextPinnedIds = Array.from(new Set([...kept, ...verifiedIds]));
              } else if (setAction === 'add' && verifiedIds.length > 0) {
                nextPinnedIds = Array.from(new Set([...project.recipeIds, ...verifiedIds]));
              } else if (setAction === 'none' && removeIds.length > 0) {
                const removeSet = new Set(removeIds);
                nextPinnedIds = project.recipeIds.filter((id) => !removeSet.has(id));
              }

              const updatedSet = nextPinnedIds !== null;
              if (nextPinnedIds !== null) {
                await sql`DELETE FROM project_recipes WHERE project_id = ${projectId}`;
                for (let i = 0; i < nextPinnedIds.length; i++) {
                  await sql`
                    INSERT INTO project_recipes (project_id, recipe_id, position)
                    VALUES (${projectId}, ${nextPinnedIds[i]}, ${i})
                    ON CONFLICT DO NOTHING
                  `;
                }
                // Warm the cook timesheet cache in parallel while the reply streams
                warmPromise = warmCookTimesheetByProjectId(projectId);
              }

              if (
                typeof args.suggested_title === 'string' &&
                args.suggested_title.trim() &&
                (project.title === 'New project' || project.title === 'Weekend Cook')
              ) {
                updatedTitle = args.suggested_title.trim().slice(0, 80);
                await sql`
                  UPDATE projects SET title = ${updatedTitle}, updated_at = NOW()
                  WHERE id = ${projectId}
                `;
              } else {
                await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
              }

              send('proposed', {
                recipes: cardSummaries,
                recipeDetails: cardDetails,
                title: updatedTitle,
                updatedSet,
              });

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: 'propose_recipes',
                content: JSON.stringify({
                  ok: true,
                  attached_ids: proposedIds,
                  ...(nextPinnedIds ? { pinned_set_ids: nextPinnedIds } : {}),
                  ...(repeatedIds.length > 0 && cardIds.length !== verifiedIds.length
                    ? { omitted_already_shown_cards: repeatedIds }
                    : {}),
                }),
              });
            } else {
              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: fnName || 'unknown',
                content: JSON.stringify({ error: 'Unknown tool' }),
              });
            }
          }

          // After propose_recipes has run (or on the final tool round), stream the final reply directly!
          if (calledProposeThisTurn || step === 4) {
            send('status', { text: '' });
            const streamRes = await openRouterStream({
              model: getChatModel(),
              messages,
              temperature: 0.4,
              reasoning: { effort: 'low' },
              timeoutMs: 30_000,
            });
            const reader = streamRes.body?.getReader();
            if (reader) {
              const dec = new TextDecoder();
              let buf = '';
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() || '';
                for (const line of lines) {
                  const trimmed = line.trim();
                  if (!trimmed.startsWith('data:')) continue;
                  const payload = trimmed.slice(5).trim();
                  if (payload === '[DONE]') continue;
                  try {
                    const parsed = JSON.parse(payload);
                    const delta = parsed?.choices?.[0]?.delta?.content;
                    if (typeof delta === 'string' && delta.length > 0) {
                      finalReply += delta;
                      send('token', { delta });
                    }
                  } catch {
                    // ignore partial SSE JSON
                  }
                }
              }
            }
            break;
          }
        }

        if (!finalReply) {
          finalReply = proposedIds.length
            ? 'Here are matching real recipes from your library — tap any title to view the full recipe, or ask to swap anything.'
            : 'I could not find an exact match for that in the library. Try loosening one of the constraints or naming an ingredient or author.';
          send('token', { delta: finalReply });
        }

        const assistantMsgId = `m-${Date.now()}-a`;
        await sql`
          INSERT INTO project_messages (id, project_id, role, content, proposed_recipe_ids)
          VALUES (${assistantMsgId}, ${projectId}, 'assistant', ${finalReply}, ${proposedIds}::bigint[])
        `;

        const updatedProjects = await listProjects();
        const updatedProject = updatedProjects.find((p) => p.id === projectId);
        const detailIds = Array.from(
          new Set([...(updatedProject?.recipeIds || []), ...proposedIds.slice(0, 10)]),
        );
        const [proposedSummaries, recipeDetails] = await Promise.all([
          getRecipeSummariesByIds(proposedIds),
          detailIds.length > 0 ? getRecipeDetailsByIds(detailIds) : Promise.resolve([]),
        ]);

        send('done', {
          message: {
            id: assistantMsgId,
            role: 'assistant',
            content: finalReply,
            proposedRecipeIds: proposedIds,
            proposedRecipes: proposedSummaries,
            createdAt: new Date().toISOString(),
          },
          project: updatedProject,
          projects: updatedProjects,
          recipeDetails,
        });
      } catch (err) {
        console.error('POST /api/chat stream error:', err);
        send('error', {
          error: err instanceof Error ? err.message : 'Chat failed',
        });
      } finally {
        controller.close();
      }
    },
  });

  after(async () => {
    if (warmPromise) {
      await warmPromise;
    }
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}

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
            description: 'Ingredients to exclude (e.g. ["dairy", "peanuts"]).',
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
            description: 'Max results to return (default 18, max 30).',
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
        'Attach verified real recipe cards to your response and optionally update the project pinned recipe set and title.',
      parameters: {
        type: 'object',
        properties: {
          recipe_ids: {
            type: 'array',
            items: { type: 'number' },
            description: 'Ordered list of real recipe IDs to show as cards in this reply.',
          },
          update_project_set: {
            type: 'boolean',
            description:
              'If true, sets the project active recipe set to these recipe_ids (use true when building or swapping a meal plan; false when just offering extra side options to browse).',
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

        const systemPrompt = `You are a culinary meal-planning assistant for a home cook's private library of 4,720 real recipes (Alice Waters / Chez Panisse, Paula Wolfert, David Lebovitz, Fallow, The Guardian, Great British Chefs, Smitten Kitchen, King Arthur Baking, RecipeTin Eats, House Favorites, and more).

CRITICAL RULES:
1. REAL RECIPES ONLY: Never invent a recipe, never fabricate a recipe ID, never rewrite or modify recipe amounts/steps. Every dish you recommend MUST come from search_recipes in this conversation.
2. ALWAYS call search_recipes first when the user wants ideas, swaps, additions, or answers about their library. Use get_recipe_details on your top candidates to verify oven temps, parallel cookability, freezer suitability, shared ingredients, or past personal notes.
3. ALWAYS call propose_recipes before writing your final reply whenever recommending or updating a set of dishes, so interactive recipe cards render beneath your message.
4. Keep replies warm, crisp, editorial, and concise (2–4 sentences). Explain *why* the dishes work together (timing, oven temps, freezer friendliness, shared ingredients) without listing out full ingredient lists (the user taps the recipe cards to read them).
5. If the user asks for "new recipes I haven't made", use untried_only=true. If they ask for "favorites" or "recipes I love", use min_rating=4 (and if none are rated yet, tell them gently and search normally).

Current project: "${project.title}"
Current pinned recipe set:
${currentSetDesc}`;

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
            if (fnName === 'propose_recipes') calledProposeThisTurn = true;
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

              const results = await searchRecipes({
                query: typeof args.query === 'string' ? args.query : undefined,
                author: typeof args.author === 'string' ? args.author : undefined,
                maxMinutes: typeof args.max_minutes === 'number' ? args.max_minutes : undefined,
                effort:
                  args.effort === 'easy' || args.effort === 'medium' || args.effort === 'project'
                    ? args.effort
                    : undefined,
                role:
                  args.role === 'dish' || args.role === 'component' || args.role === 'both'
                    ? args.role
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
                limit: typeof args.limit === 'number' ? Math.min(args.limit, 28) : 18,
              });

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: 'search_recipes',
                content: JSON.stringify({
                  count: results.length,
                  recipes: results.map(summarizeForLLM),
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
              const uniqueIds = Array.from(new Set(rawIds)).slice(0, 8);
              const [verified, proposedDetails] = await Promise.all([
                getRecipeSummariesByIds(uniqueIds),
                getRecipeDetailsByIds(uniqueIds),
              ]);
              proposedIds = verified.map((r) => r.id);

              if (args.update_project_set !== false && proposedIds.length > 0) {
                await sql`DELETE FROM project_recipes WHERE project_id = ${projectId}`;
                for (let i = 0; i < proposedIds.length; i++) {
                  await sql`
                    INSERT INTO project_recipes (project_id, recipe_id, position)
                    VALUES (${projectId}, ${proposedIds[i]}, ${i})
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
                recipes: verified,
                recipeDetails: proposedDetails,
                title: updatedTitle,
                updatedSet: args.update_project_set !== false && proposedIds.length > 0,
              });

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: 'propose_recipes',
                content: JSON.stringify({
                  ok: true,
                  attached_ids: proposedIds,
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

          // After propose_recipes has run, stream the final natural-language explanation directly!
          if (calledProposeThisTurn) {
            send('status', { text: '' });
            const streamRes = await openRouterStream({
              model: getChatModel(),
              messages,
              temperature: 0.4,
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
          new Set([...proposedIds, ...(updatedProject?.recipeIds || [])]),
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

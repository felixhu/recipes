import { NextRequest, NextResponse } from 'next/server';
import { fmtMinutes, formatSourceLabel } from '@/lib/format';
import {
  FAST_FALLBACK_MODEL,
  getFastModel,
  getRecipeChatModel,
  openRouterStream,
  type ORMessage,
} from '@/lib/openrouter';
import { getRecipeDetail } from '@/lib/queries';
import {
  appendRecipeChatMessage,
  clearRecipeChatMessages,
  getRecipeChatMessages,
} from '@/lib/recipeChat';
import type { InstructionSection, RecipeDetail } from '@/lib/types';

export const maxDuration = 60;

function formatInstructions(sections: InstructionSection[]): string {
  const lines: string[] = [];
  let num = 1;
  for (const sec of sections) {
    if (sec.heading) {
      lines.push(`\n### ${sec.heading}`);
    }
    for (const step of sec.steps) {
      lines.push(`${num}. ${step}`);
      num++;
    }
  }
  return lines.join('\n').trim();
}

function buildRecipeSystemPrompt(recipe: RecipeDetail): string {
  const source = formatSourceLabel(recipe.author, recipe.sourceSite);
  const metaParts = [
    source ? `Source: ${source}` : null,
    recipe.yieldText ? `Yield: ${recipe.yieldText}` : null,
    recipe.totalMinutes ? `Total time: ${fmtMinutes(recipe.totalMinutes)}` : null,
    recipe.effort ? `Effort: ${recipe.effort}` : null,
    recipe.rating ? `Household rating: ${recipe.rating}/5` : null,
    recipe.timesCooked > 0 ? `Times cooked: ${recipe.timesCooked}` : null,
  ].filter(Boolean);

  const blocks: string[] = [
    `You are a sharp, thoughtful culinary partner and food-science expert helping a home cook talk through a specific recipe from their kitchen library.`,
    `The user might ask why a dish didn't turn out right (troubleshooting technique, pan size, heat, batter/dough ratios, moisture, leavening, timing, oven behavior), how to rescue something in progress, ingredient substitutions, prep-ahead/storage/reheating, or how to improve it next time.`,
    `Guidelines:
- Ground every answer in THIS exact recipe's ingredients, ratios, temperatures, pan sizes, and steps (including any active project adjustment and the household's personal notes below).
- When troubleshooting, identify the most likely root causes clearly and practically — explain the brief "why" behind them and give concrete fixes for next time or right now.
- Be warm, direct, and concise. Use short paragraphs or crisp bullets when helpful; skip generic filler and unnecessary disclaimers.
- If key diagnostic details are missing (e.g. what pan they used, how it failed, oven behavior), give your best initial read and ask 1–2 pointed follow-up questions.`,
    `=== RECIPE ===
Title: ${recipe.title}${metaParts.length ? `\n${metaParts.join(' · ')}` : ''}${
      recipe.description ? `\nDescription: ${recipe.description}` : ''
    }`,
  ];

  if (recipe.adjustment) {
    const histLines = recipe.adjustment.history
      .map((h) => `- "${h.prompt}" → ${h.summary}`)
      .join('\n');
    blocks.push(
      `=== ACTIVE PROJECT ADJUSTMENT ===\nSummary: ${recipe.adjustment.summary}${
        histLines ? `\nAdjustment history:\n${histLines}` : ''
      }\n(The ingredients and method below reflect this adjusted version.)`,
    );
  }

  if (recipe.ingredients.length > 0) {
    blocks.push(
      `=== INGREDIENTS ===\n${recipe.ingredients.map((i) => `- ${i.rawText}`).join('\n')}`,
    );
  }

  if (recipe.instructions.length > 0) {
    blocks.push(`=== METHOD ===\n${formatInstructions(recipe.instructions)}`);
  }

  if (recipe.originalSnapshot) {
    const origIngs = recipe.originalSnapshot.ingredients.map((i) => `- ${i.rawText}`).join('\n');
    const origMeta = [
      recipe.originalSnapshot.yieldText ? `Yield: ${recipe.originalSnapshot.yieldText}` : null,
      recipe.originalSnapshot.totalMinutes
        ? `Total time: ${fmtMinutes(recipe.originalSnapshot.totalMinutes)}`
        : null,
    ]
      .filter(Boolean)
      .join(' · ');
    blocks.push(
      `=== ORIGINAL (UNADJUSTED) RECIPE ===${origMeta ? `\n${origMeta}` : ''}\n${origIngs}`,
    );
  }

  if (recipe.sourceNotes.length > 0) {
    blocks.push(`=== AUTHOR'S COOK'S NOTES ===\n${recipe.sourceNotes.map((n) => `- ${n}`).join('\n')}`);
  }

  if (recipe.feedback.length > 0) {
    const notes = recipe.feedback
      .map((fb) => `- (${new Date(fb.createdAt).toLocaleDateString()}) ${fb.comment}`)
      .join('\n');
    blocks.push(`=== HOUSEHOLD PERSONAL NOTES ===\n${notes}`);
  }

  if (recipe.links.length > 0) {
    const links = recipe.links
      .map((l) => `- ${l.title} (${l.relation}${l.totalMinutes ? `, ${fmtMinutes(l.totalMinutes)}` : ''})`)
      .join('\n');
    blocks.push(`=== LINKED SUB-RECIPES ===\n${links}`);
  }

  return blocks.join('\n\n');
}

function parseRecipeId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const recipeId = parseRecipeId(id);
    if (!recipeId) {
      return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
    }
    const messages = await getRecipeChatMessages(recipeId);
    return NextResponse.json({ messages, model: getRecipeChatModel() });
  } catch (err) {
    console.error('GET /api/recipes/[id]/chat error:', err);
    return NextResponse.json({ error: 'Failed to load recipe chat' }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const recipeId = parseRecipeId(id);
    if (!recipeId) {
      return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
    }
    await clearRecipeChatMessages(recipeId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/recipes/[id]/chat error:', err);
    return NextResponse.json({ error: 'Failed to clear recipe chat' }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const recipeId = parseRecipeId(id);
  if (!recipeId) {
    return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const userText = typeof body?.message === 'string' ? body.message.trim().slice(0, 4000) : '';
  const projectId = typeof body?.projectId === 'string' && body.projectId ? body.projectId : null;

  if (!userText) {
    return NextResponse.json({ error: 'Message is required' }, { status: 400 });
  }

  const recipe = await getRecipeDetail(recipeId, { projectId });
  if (!recipe) {
    return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
  }

  const userMessage = await appendRecipeChatMessage(recipeId, 'user', userText);
  const history = await getRecipeChatMessages(recipeId);

  const systemPrompt = buildRecipeSystemPrompt(recipe);
  const orMessages: ORMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-30).map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    })),
  ];

  const primaryModel = getRecipeChatModel();
  const fallbackModel = getFastModel() !== primaryModel ? getFastModel() : FAST_FALLBACK_MODEL;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // stream already closed
        }
      };

      let hasEmittedToken = false;

      async function pumpStream(model: string, reasoningEffort: 'medium' | 'low'): Promise<string> {
        const res = await openRouterStream({
          model,
          messages: orMessages,
          temperature: 0.5,
          reasoning: { effort: reasoningEffort },
          timeoutMs: 52_000,
          signal: req.signal,
        });
        const reader = res.body?.getReader();
        if (!reader) return '';
        const dec = new TextDecoder();
        let buf = '';
        let reply = '';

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
            if (!payload || payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload);
              const delta = parsed?.choices?.[0]?.delta?.content;
              if (typeof delta === 'string' && delta.length > 0) {
                hasEmittedToken = true;
                reply += delta;
                send('token', { delta });
              }
            } catch {
              // ignore partial SSE JSON
            }
          }
        }
        return reply;
      }

      try {
        let finalReply = '';
        try {
          finalReply = await pumpStream(primaryModel, 'medium');
        } catch (err) {
          if (req.signal.aborted || hasEmittedToken || fallbackModel === primaryModel) {
            throw err;
          }
          console.warn(
            `Recipe chat primary model (${primaryModel}) failed for recipe ${recipeId}, falling back to ${fallbackModel}:`,
            err instanceof Error ? err.message : err,
          );
          finalReply = await pumpStream(fallbackModel, 'low');
        }

        if (req.signal.aborted) {
          return;
        }

        const trimmedReply = finalReply.trim();
        if (!trimmedReply) {
          send('error', { error: 'Model returned an empty reply — please try again' });
          return;
        }

        const assistantMessage = await appendRecipeChatMessage(
          recipeId,
          'assistant',
          trimmedReply,
        );

        send('done', {
          userMessage,
          assistantMessage,
        });
      } catch (err) {
        if (!req.signal.aborted) {
          console.error('POST /api/recipes/[id]/chat stream error:', err);
          send('error', {
            error: err instanceof Error ? err.message : 'Chat failed',
          });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}

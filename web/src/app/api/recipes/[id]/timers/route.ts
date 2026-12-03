import { NextRequest, NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getRecipeDetail } from '@/lib/queries';
import { extractJsonObject, getFastModel, openRouterComplete } from '@/lib/openrouter';
import { shortTitle } from '@/lib/format';
import type { StepTimerAnnotation } from '@/lib/types';

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      return NextResponse.json({ error: 'Invalid recipe id' }, { status: 400 });
    }

    const recipe = await getRecipeDetail(numId);
    if (!recipe) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    // Already cached in Postgres!
    if (recipe.stepTimers !== null) {
      return NextResponse.json({ stepTimers: recipe.stepTimers, cached: true });
    }

    // Flatten steps with 0-based global index matching the UI
    const flatSteps: { stepIdx: number; text: string }[] = [];
    for (const sec of recipe.instructions) {
      for (const st of sec.steps) {
        flatSteps.push({ stepIdx: flatSteps.length, text: st });
      }
    }

    if (flatSteps.length === 0) {
      const sql = getSql();
      await sql`UPDATE recipes SET step_timers = '[]'::jsonb WHERE id = ${numId}`;
      return NextResponse.json({ stepTimers: [], cached: false });
    }

    const rShort = shortTitle(recipe.title);
    const stepsPayload = flatSteps.map((s) => `[${s.stepIdx}] ${s.text}`).join('\n');

    const res = await openRouterComplete({
      model: getFastModel(),
      temperature: 0,
      responseFormat: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `You extract actionable kitchen timer durations from recipe steps.
Return ONLY JSON: {"timers": [{"stepIdx": number, "match": string, "sec": number, "label": string}]}

Rules:
- Only include active cooking, baking, simmering, roasting, resting, chilling, steeping, marinating, rising, or boiling durations that a cook would actually set a timer for.
- EXCLUDE storage/shelf-life durations ("keeps 3 days in the fridge"), advance-notice references ("at least 2 hours before serving" unless it's an active marinate/chill), or vague non-numeric phrases.
- "match" MUST be an exact, verbatim, case-sensitive substring of that step's text (e.g. "10 to 12 minutes", "1½ hours", "45 minutes").
- For ranges like "10 to 12 minutes", set "sec" to the lower bound (600) so the cook checks early before burning.
- "label" should be concise (2–4 words), e.g. "${rShort} · Simmer", "${rShort} · Bake", "${rShort} · Rest".
- If a step has no actionable timer, omit it. If none exist in the whole recipe, return {"timers": []}.`,
        },
        {
          role: 'user',
          content: `Recipe: ${recipe.title}\n\nSteps:\n${stepsPayload}`,
        },
      ],
    });

    const content = res?.choices?.[0]?.message?.content || '{"timers":[]}';
    const parsed = extractJsonObject<{ timers?: unknown[] }>(content);
    const rawTimers = Array.isArray(parsed?.timers) ? parsed.timers : [];

    // Strictly validate every extracted match against the real step text
    const verified: StepTimerAnnotation[] = [];
    for (const item of rawTimers) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const stepIdx = Number(obj.stepIdx);
      const match = typeof obj.match === 'string' ? obj.match : '';
      const sec = Math.round(Number(obj.sec));
      const label =
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim().slice(0, 60)
          : `${rShort} · Timer`;

      if (!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx >= flatSteps.length) continue;
      if (!match || !flatSteps[stepIdx].text.includes(match)) continue;
      if (!Number.isFinite(sec) || sec < 10 || sec > 86400 * 3) continue;

      // Avoid duplicate exact matches on the same step
      if (verified.some((v) => v.stepIdx === stepIdx && v.match === match)) continue;
      verified.push({ stepIdx, match, sec, label });
    }

    const sql = getSql();
    await sql`
      UPDATE recipes
      SET step_timers = ${JSON.stringify(verified)}::jsonb
      WHERE id = ${numId}
    `;

    return NextResponse.json({ stepTimers: verified, cached: false });
  } catch (err) {
    console.error('POST /api/recipes/[id]/timers error:', err);
    return NextResponse.json({ stepTimers: [], error: 'Timer extraction failed' }, { status: 500 });
  }
}

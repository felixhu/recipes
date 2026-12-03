const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

function getApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY is not configured');
  return key;
}

export function getChatModel(): string {
  return process.env.OPENROUTER_CHAT_MODEL || 'google/gemini-4-neon';
}

export function getFastModel(): string {
  return process.env.OPENROUTER_FAST_MODEL || 'google/gemini-4-neon';
}

export function getEmbedModel(): string {
  return process.env.OPENROUTER_EMBED_MODEL || 'openai/text-embedding-3-small';
}

function commonHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${getApiKey()}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : 'http://localhost:3000',
    'X-Title': 'Kitchen',
  };
}

export async function embedText(text: string): Promise<number[] | null> {
  try {
    const res = await fetch(`${OPENROUTER_BASE}/embeddings`, {
      method: 'POST',
      headers: commonHeaders(),
      body: JSON.stringify({
        model: getEmbedModel(),
        input: text.slice(0, 6000),
      }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const vec = json?.data?.[0]?.embedding;
    return Array.isArray(vec) ? vec : null;
  } catch {
    return null;
  }
}

export interface ORMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface ORToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export async function openRouterComplete(params: {
  model?: string;
  messages: ORMessage[];
  tools?: ORToolDef[];
  temperature?: number;
  responseFormat?: { type: 'json_object' };
}) {
  const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: commonHeaders(),
    body: JSON.stringify({
      model: params.model || getChatModel(),
      messages: params.messages,
      ...(params.tools ? { tools: params.tools, tool_choice: 'auto' } : {}),
      ...(params.responseFormat ? { response_format: params.responseFormat } : {}),
      temperature: params.temperature ?? 0.3,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenRouter ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

export async function openRouterStream(params: {
  model?: string;
  messages: ORMessage[];
  tools?: ORToolDef[];
  temperature?: number;
}): Promise<Response> {
  const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: commonHeaders(),
    body: JSON.stringify({
      model: params.model || getChatModel(),
      messages: params.messages,
      ...(params.tools ? { tools: params.tools, tool_choice: 'auto' } : {}),
      temperature: params.temperature ?? 0.4,
      stream: true,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenRouter stream ${res.status}: ${body.slice(0, 300)}`);
  }
  return res;
}

export function extractJsonObject<T>(raw: string): T {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const slice = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
  return JSON.parse(slice) as T;
}

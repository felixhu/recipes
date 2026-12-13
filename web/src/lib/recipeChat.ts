import { getSql } from '@/lib/db';
import type { RecipeChatMessage } from '@/lib/types';

let _recipeChatTablePromise: Promise<void> | null = null;

/**
 * Ensures `recipe_chat_messages` table and index exist.
 * Memoized per process so it runs at most once per cold start.
 */
export function ensureRecipeChatTable(): Promise<void> {
  if (!_recipeChatTablePromise) {
    _recipeChatTablePromise = (async () => {
      const sql = getSql();
      await sql`
        CREATE TABLE IF NOT EXISTS recipe_chat_messages (
          id          TEXT PRIMARY KEY,
          recipe_id   BIGINT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
          role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
          content     TEXT NOT NULL,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_recipe_chat_messages_recipe
          ON recipe_chat_messages (recipe_id, created_at)
      `;
    })().catch((err) => {
      _recipeChatTablePromise = null;
      throw err;
    });
  }
  return _recipeChatTablePromise;
}

function rowToMessage(r: Record<string, unknown>): RecipeChatMessage {
  const createdAt =
    r.created_at instanceof Date
      ? r.created_at.toISOString()
      : String(r.created_at || new Date().toISOString());
  return {
    id: String(r.id),
    recipeId: Number(r.recipe_id),
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: String(r.content || ''),
    createdAt,
  };
}

export async function getRecipeChatMessages(recipeId: number): Promise<RecipeChatMessage[]> {
  await ensureRecipeChatTable();
  const sql = getSql();
  const rows = (await sql`
    SELECT id, recipe_id, role, content, created_at
    FROM recipe_chat_messages
    WHERE recipe_id = ${recipeId}
    ORDER BY created_at ASC, id ASC
  `) as Record<string, unknown>[];
  return rows.map(rowToMessage);
}

export async function appendRecipeChatMessage(
  recipeId: number,
  role: 'user' | 'assistant',
  content: string,
): Promise<RecipeChatMessage> {
  await ensureRecipeChatTable();
  const sql = getSql();
  const id = `rc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${role === 'user' ? 'u' : 'a'}`;
  const rows = (await sql`
    INSERT INTO recipe_chat_messages (id, recipe_id, role, content)
    VALUES (${id}, ${recipeId}, ${role}, ${content})
    RETURNING id, recipe_id, role, content, created_at
  `) as Record<string, unknown>[];
  if (rows[0]) {
    return rowToMessage(rows[0]);
  }
  return {
    id,
    recipeId,
    role,
    content,
    createdAt: new Date().toISOString(),
  };
}

export async function clearRecipeChatMessages(recipeId: number): Promise<void> {
  await ensureRecipeChatTable();
  const sql = getSql();
  await sql`DELETE FROM recipe_chat_messages WHERE recipe_id = ${recipeId}`;
}

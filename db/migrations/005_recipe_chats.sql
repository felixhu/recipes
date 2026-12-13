-- Per-recipe persistent chat history for Kitchen.
-- Idempotent: safe to re-run on an existing database.

CREATE TABLE IF NOT EXISTS recipe_chat_messages (
    id          TEXT PRIMARY KEY,
    recipe_id   BIGINT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content     TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recipe_chat_messages_recipe
    ON recipe_chat_messages (recipe_id, created_at);

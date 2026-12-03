-- Project share links migration for Kitchen.
-- Idempotent: safe to re-run on an existing database.

ALTER TABLE projects ADD COLUMN IF NOT EXISTS share_token TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_share_token
    ON projects (share_token)
    WHERE share_token IS NOT NULL;

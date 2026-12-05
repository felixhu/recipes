-- Per-project recipe instance adjustments for Kitchen.
-- Idempotent: safe to re-run on an existing database.

ALTER TABLE project_recipes ADD COLUMN IF NOT EXISTS adjustment JSONB;
ALTER TABLE project_recipes ADD COLUMN IF NOT EXISTS adjusted_at TIMESTAMPTZ;

-- Migration: Add display_name to users and archive columns to preorders
-- Date: 2026-08-04

-- 1. Add display_name to users table
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name VARCHAR(100);

-- 2. Add archive columns to preorders table
ALTER TABLE preorders ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE preorders ADD COLUMN IF NOT EXISTS archived_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE preorders ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
ALTER TABLE preorders ADD COLUMN IF NOT EXISTS archive_reason TEXT;

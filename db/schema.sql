-- Campus Resource Hub PostgreSQL + pgvector schema
-- Designed to stay comfortably under Supabase's 500 MB free-tier database limit.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Students, teachers, and guests authenticated via Google Sign-In
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'faculty', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Independent sync state per configured Drive account
CREATE TABLE IF NOT EXISTS drive_sync_state (
  account_name TEXT PRIMARY KEY,
  start_page_token TEXT,
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Folder hierarchy per Drive account (shown as top-level sections on the site)
CREATE TABLE IF NOT EXISTS drive_folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_name TEXT NOT NULL,
  drive_folder_id TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_drive_id TEXT,
  root_folder_id TEXT NOT NULL,
  folder_path TEXT NOT NULL DEFAULT '',
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_name, drive_folder_id)
);

CREATE INDEX IF NOT EXISTS idx_drive_folders_account_parent
  ON drive_folders (account_name, parent_drive_id)
  WHERE is_deleted = FALSE;

-- 4. Resource files synced from or uploaded to Google Drive
-- extracted_text is capped (default 12,000 chars) and file_embedding is 768 dims
-- to keep database storage small.
CREATE TABLE IF NOT EXISTS resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_name TEXT NOT NULL,
  drive_file_id TEXT NOT NULL,
  root_folder_id TEXT NOT NULL,
  parent_drive_id TEXT NOT NULL,
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  web_view_link TEXT,
  uploaded_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  extracted_text TEXT NOT NULL DEFAULT '',
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(file_name, '') || ' ' || coalesce(extracted_text, ''))
  ) STORED,
  file_embedding VECTOR(768),
  md5_checksum TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  drive_modified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_name, drive_file_id)
);

CREATE INDEX IF NOT EXISTS idx_resources_account_parent
  ON resources (account_name, parent_drive_id)
  WHERE is_deleted = FALSE;

ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS md5_checksum TEXT;

CREATE INDEX IF NOT EXISTS idx_resources_md5_checksum
  ON resources (md5_checksum)
  WHERE is_deleted = FALSE AND md5_checksum IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_resources_search_vector
  ON resources USING GIN (search_vector);

CREATE INDEX IF NOT EXISTS idx_resources_file_embedding
  ON resources USING hnsw (file_embedding vector_cosine_ops);

-- 5. Small bounded set of chunk embeddings per file (max 4 chunks per file)
CREATE TABLE IF NOT EXISTS resource_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  chunk_index SMALLINT NOT NULL,
  content TEXT NOT NULL,
  embedding VECTOR(768),
  UNIQUE (resource_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_resource_chunks_embedding
  ON resource_chunks USING hnsw (embedding vector_cosine_ops);

-- 6. Community votes (not stored in Drive; backed up weekly)
CREATE TABLE IF NOT EXISTS votes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  value SMALLINT NOT NULL CHECK (value IN (-1, 1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (resource_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_votes_resource ON votes (resource_id);

-- 7. Community comments (not stored in Drive; backed up weekly)
CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_comments_resource_created
  ON comments (resource_id, created_at ASC);

-- 8. Student note requests (fulfilled via file upload)
CREATE TABLE IF NOT EXISTS note_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_folder_id TEXT,
  target_folder_path TEXT,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 1000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled')),
  fulfilled_resource_id UUID REFERENCES resources (id) ON DELETE SET NULL,
  fulfilled_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  fulfilled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_note_requests_status_created
  ON note_requests (status, created_at DESC);

-- Campus Resource Hub PostgreSQL + pgvector schema
-- Designed to stay comfortably under Supabase's 500 MB free-tier database limit.
-- All statements are strictly idempotent and preserve existing rows.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Authenticated users with hierarchical RBAC roles
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'contributor' CHECK (role IN ('viewer', 'contributor', 'moderator', 'admin')),
  reputation_score INT NOT NULL DEFAULT 0,
  bio TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS reputation_score INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bio TEXT;

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT IF EXISTS %I', c.conname);
  END LOOP;

  UPDATE users
  SET role = 'contributor'
  WHERE role IN ('student', 'faculty')
     OR role IS NULL
     OR role NOT IN ('viewer', 'contributor', 'moderator', 'admin');

  ALTER TABLE users
    ALTER COLUMN role SET DEFAULT 'contributor';

  ALTER TABLE users
    ADD CONSTRAINT users_role_check
    CHECK (role IN ('viewer', 'contributor', 'moderator', 'admin'));
END $$;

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
  requires_moderation BOOLEAN NOT NULL DEFAULT FALSE,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  deleted_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_name, drive_folder_id)
);

ALTER TABLE drive_folders
  ADD COLUMN IF NOT EXISTS requires_moderation BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_drive_folders_account_parent
  ON drive_folders (account_name, parent_drive_id)
  WHERE is_deleted = FALSE;

CREATE INDEX IF NOT EXISTS idx_drive_folders_deleted_at
  ON drive_folders (is_deleted, deleted_at DESC)
  WHERE is_deleted = TRUE;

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
  subject_code TEXT,
  semester TEXT,
  resource_type TEXT NOT NULL DEFAULT 'other' CHECK (resource_type IN ('notes', 'pyq', 'assignment', 'solutions', 'book', 'syllabus', 'other')),
  academic_year TEXT,
  exam_type TEXT CHECK (exam_type IS NULL OR exam_type IN ('mid-sem', 'end-sem', 'quiz')),
  tags TEXT[] NOT NULL DEFAULT '{}',
  download_count INT NOT NULL DEFAULT 0,
  page_count INT,
  moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'pending', 'rejected')),
  version_number INT NOT NULL DEFAULT 1,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  deleted_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  content_simhash TEXT,
  indexed_at TIMESTAMPTZ,
  drive_modified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_name, drive_file_id)
);

ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS md5_checksum TEXT,
  ADD COLUMN IF NOT EXISTS subject_code TEXT,
  ADD COLUMN IF NOT EXISTS semester TEXT,
  ADD COLUMN IF NOT EXISTS resource_type TEXT NOT NULL DEFAULT 'other' CHECK (resource_type IN ('notes', 'pyq', 'assignment', 'solutions', 'book', 'syllabus', 'other')),
  ADD COLUMN IF NOT EXISTS academic_year TEXT,
  ADD COLUMN IF NOT EXISTS exam_type TEXT CHECK (exam_type IS NULL OR exam_type IN ('mid-sem', 'end-sem', 'quiz')),
  ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS download_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS page_count INT,
  ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'pending', 'rejected')),
  ADD COLUMN IF NOT EXISTS version_number INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS content_simhash TEXT,
  ADD COLUMN IF NOT EXISTS indexed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_resources_account_parent
  ON resources (account_name, parent_drive_id)
  WHERE is_deleted = FALSE;

CREATE INDEX IF NOT EXISTS idx_resources_md5_checksum
  ON resources (md5_checksum)
  WHERE is_deleted = FALSE AND md5_checksum IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_resources_deleted_at
  ON resources (is_deleted, deleted_at DESC)
  WHERE is_deleted = TRUE;

CREATE INDEX IF NOT EXISTS idx_resources_search_vector
  ON resources USING GIN (search_vector);

CREATE INDEX IF NOT EXISTS idx_resources_tags
  ON resources USING GIN (tags);

CREATE INDEX IF NOT EXISTS idx_resources_title_trgm
  ON resources USING GIN (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_resources_file_name_trgm
  ON resources USING GIN (file_name gin_trgm_ops);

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

-- 7. Community comments & Q&A replies (not stored in Drive; backed up weekly)
CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_comment_id UUID REFERENCES comments (id) ON DELETE CASCADE,
  is_accepted_answer BOOLEAN NOT NULL DEFAULT FALSE,
  is_qa BOOLEAN NOT NULL DEFAULT FALSE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE comments
  ADD COLUMN IF NOT EXISTS parent_comment_id UUID REFERENCES comments (id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS is_accepted_answer BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_qa BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_comments_resource_created
  ON comments (resource_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_comments_parent
  ON comments (parent_comment_id)
  WHERE parent_comment_id IS NOT NULL;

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

-- ==============================================================================
-- Additive Multi-Campus, Curation, Learning, Moderation & Observability Tables
-- ==============================================================================

-- 9. Multi-institute configuration
CREATE TABLE IF NOT EXISTS institutes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  allowed_domains TEXT[] NOT NULL DEFAULT '{}',
  logo_url TEXT,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. File revision history
CREATE TABLE IF NOT EXISTS resource_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  version_number INT NOT NULL,
  drive_file_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  md5_checksum TEXT,
  uploaded_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  change_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (resource_id, version_number)
);

-- 11. Peer-contributed quality labels (e.g. "handwritten", "clear-scan", "complete")
CREATE TABLE IF NOT EXISTS resource_quality_tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tag TEXT NOT NULL CHECK (char_length(tag) BETWEEN 1 AND 64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (resource_id, user_id, tag)
);

-- 12. Personal bookmarks
CREATE TABLE IF NOT EXISTS bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, resource_id)
);

-- 13. Curated study collections / playlists
CREATE TABLE IF NOT EXISTS collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '',
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. Items inside a study collection
CREATE TABLE IF NOT EXISTS collection_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id UUID NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  position INT NOT NULL DEFAULT 0,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, resource_id)
);

-- 15. Recently viewed resources per user
CREATE TABLE IF NOT EXISTS recently_viewed (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, resource_id)
);

-- 16. Per-user document reading progress
CREATE TABLE IF NOT EXISTS reading_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  current_page INT NOT NULL DEFAULT 1,
  total_pages INT,
  progress_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, resource_id)
);

-- 17. Academic courses catalog
CREATE TABLE IF NOT EXISTS courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institute_id UUID REFERENCES institutes (id) ON DELETE SET NULL,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  semester TEXT,
  department TEXT,
  credits INT,
  drive_folder_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 18. Syllabus units inside a course
CREATE TABLE IF NOT EXISTS syllabus_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  unit_number INT NOT NULL,
  title TEXT NOT NULL,
  topics TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (course_id, unit_number)
);

-- 19. Mapping between courses/units and Drive resources
CREATE TABLE IF NOT EXISTS course_resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  syllabus_unit_id UUID REFERENCES syllabus_units (id) ON DELETE SET NULL,
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (course_id, resource_id)
);

-- 20. Exam / PYQ recurring topics tracker
CREATE TABLE IF NOT EXISTS pyq_topics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID REFERENCES courses (id) ON DELETE CASCADE,
  resource_id UUID REFERENCES resources (id) ON DELETE CASCADE,
  topic_name TEXT NOT NULL,
  exam_year TEXT,
  exam_type TEXT,
  frequency_count INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 21. User-submitted moderation reports on resources
CREATE TABLE IF NOT EXISTS resource_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
  reporter_user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 1000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  resolved_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_resource_reports_status_created
  ON resource_reports (status, created_at DESC);

-- 22. In-app notifications
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications (user_id, is_read, created_at DESC);

-- 23. Course / folder study group discussion messages
CREATE TABLE IF NOT EXISTS study_group_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID REFERENCES courses (id) ON DELETE CASCADE,
  folder_id TEXT,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 24. Immutable admin & moderator audit log
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  target_label TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor
  ON admin_audit_logs (actor_user_id, created_at DESC);

-- 25. Search query analytics
CREATE TABLE IF NOT EXISTS search_analytics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  query_text TEXT NOT NULL,
  result_count INT NOT NULL DEFAULT 0,
  search_mode TEXT NOT NULL DEFAULT 'fulltext',
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_search_analytics_created
  ON search_analytics (created_at DESC);

-- 26. Outbox email previews (local email template inspection without SMTP)
CREATE TABLE IF NOT EXISTS email_outbox_previews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  template_name TEXT,
  status TEXT NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'sent', 'failed')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 27. Contributor achievement badges
CREATE TABLE IF NOT EXISTS user_badges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  badge_key TEXT NOT NULL,
  badge_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, badge_key)
);

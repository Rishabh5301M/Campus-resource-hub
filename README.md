# Campus Resource Hub

An open-source academic resource portal for **any college, university, or organization** backed by **Google Drive**, **PostgreSQL / Supabase**, and **Google Sign-In**. Configure branding, allowed email domains, admins, and your root Google Drive folder link entirely via environment variables.

---

## Features

- **Google Drive–Style Collapsible Folder Explorer:** Nested course/semester folder tree with lazy loading, full-text search across file titles and folder paths, upvotes/downvotes, and discussions.
- **Multi-File & Multi-Folder Uploads:** Drag & drop or pick multiple files and nested folders at once; automatically creates missing subfolders in Drive + Supabase, validates file types/MIME/size (`MAX_UPLOAD_SIZE_MB=25`), and prevents duplicates via **MD5 checksum** deduplication.
- **Note Requests:** Public `Requests (n)` section where anyone can request missing notes and fulfill open requests by uploading.
- **Admin Dashboard (`ADMIN_EMAILS`):** Recent Uploads feed, collapsible All Uploads moderation tree, Comments Feed moderation, direct Rename (files & folders synced with Drive), and optimistic Delete (files & folders).
- **Privacy-First Sign-In:** Requests only `openid email profile` scopes from users (never Drive access) and displays email IDs instead of full names.

---

## Google Cloud & OAuth Setup

### 1. Create OAuth Credentials
1. Open [Google Cloud Console](https://console.cloud.google.com/) and enable the **Google Drive API**.
2. Under **APIs & Services → Credentials**, create an **OAuth client ID** (`Web application`):
   - **Authorized redirect URIs**:
     - `http://localhost:3000/api/auth/callback` (plus your production `https://<domain>/api/auth/callback`)
     - `http://127.0.0.1:43123/oauth2callback` (one-time owner Drive auth script)

### 2. CRITICAL: Set OAuth Consent Screen to "In production"
> **WARNING — 7-Day Token Expiry in Testing Mode**
>
> Under **APIs & Services → OAuth consent screen**, set **Publishing status** to **"In production"** (click **Publish App**).
>
> If you leave the app in **"Testing"** mode, Google automatically expires OAuth refresh tokens after **7 days**, which will break Drive sync and uploads.

### 3. Owner Login & Clicking Through the "Unverified App" Warning
Because the owner login requests the full `https://www.googleapis.com/auth/drive` scope (required because `drive.file` cannot see files you add manually in Drive) without submitting the app for public Google verification, Google will display an **"unverified app"** warning when you run `npm run drive:auth`:

1. Sign in with your Drive owner Gmail account when prompted.
2. When you see **"Google hasn't verified this app"**, click **Advanced** (bottom-left).
3. Click **Go to \<Your App Name\> (unsafe)**.
4. Review the Drive permission prompt and click **Continue / Allow**.
5. Regular users signing in on `/login` only request `openid email profile` (non-sensitive scopes) and will **not** see this warning.

---

## Quickstart

### 1. Install dependencies & configure `.env.local`
```bash
npm install
cp .env.example .env.local
```
Set your branding and access rules in `.env.local`:
- `NEXT_PUBLIC_APP_NAME` (e.g. `"Campus Resource Hub"`)
- `NEXT_PUBLIC_INSTITUTE_NAME` (e.g. `"Your University"`)
- `ALLOWED_EMAIL_DOMAINS` (e.g. `"university.edu,alumni.edu"`, or `"*"` to allow any Google account)
- `ADMIN_EMAILS` (comma-separated admin emails — always allowed to sign in)
- `DATABASE_URL`, `SESSION_SECRET`, `SYNC_API_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`

### 2. Initialize PostgreSQL / Supabase Schema
```bash
npm run db:init
```

### 3. Authorize Drive Owner Account (One-Time Script)
```bash
npm run drive:auth
```
Sign in with your Drive owner Gmail account, enter a display name, and paste your root Google Drive folder URL (e.g., `https://drive.google.com/drive/folders/1AbC...?usp=sharing`) or raw folder ID. The script automatically extracts the folder ID and saves the refresh token into `.env.local`.

Alternatively, for single-account deployments, set `GOOGLE_DRIVE_FOLDER_URL` (or `GOOGLE_DRIVE_ROOT_FOLDER_ID`) and `GOOGLE_DRIVE_REFRESH_TOKEN` directly in `.env.local`.

### 4. Run Initial Drive Sync
```bash
npm run drive:sync
```
You can also trigger incremental `changes.list` sync on a schedule via `POST /api/sync` with header `Authorization: Bearer <SYNC_API_SECRET>`.

### 5. Start the App
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

---

## Weekly Backup of Community Data (Votes, Comments, Users)

Votes, comments, and user accounts live in PostgreSQL (not in Google Drive). Run the weekly backup script to export them to a compressed `.json.gz` file with a `.sha256` checksum in `backups/`:

```bash
npm run backup:weekly
```

### Scheduling Weekly Backups
- **Linux/macOS (`crontab -e`)** — every Sunday at 02:00:
  ```cron
  0 2 * * 0 cd /path/to/campus-resource-hub && npm run backup:weekly >> backups/backup.log 2>&1
  ```
- **Windows Task Scheduler**: Create a weekly task running `npm run backup:weekly` with **Start in** set to the project root directory.

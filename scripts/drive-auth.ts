import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { google } from "googleapis";
import { loadLocalEnv } from "./_env-loader";
import { extractDriveFolderId } from "../src/lib/env";

loadLocalEnv();

const REDIRECT_PORT = 43123;
const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/oauth2callback`;

// Full "drive" scope is required because "drive.file" only sees files created
// by this app and CANNOT see files the owner adds manually in Google Drive.
const DRIVE_OWNER_SCOPES = ["https://www.googleapis.com/auth/drive"];

function upsertEnvVar(filePath: string, key: string, value: string) {
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  const nextLine = `${key}=${value}`;
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) {
    lines[idx] = nextLine;
  } else {
    lines.push(nextLine);
  }
  fs.writeFileSync(filePath, lines.filter((l, i) => !(i === lines.length - 1 && l === "")).join("\n") + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
}

async function waitForAuthCode(authUrl: string): Promise<string> {
  console.log("\nOpen this URL in your browser and sign in with your Drive owner Gmail account:\n");
  console.log(authUrl);
  console.log(
    "\n(If you see 'Google hasn't verified this app', click Advanced -> Go to app (unsafe) -> Continue.)\n"
  );

  return new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (!req.url) return;
      const url = new URL(req.url, `http://127.0.0.1:${REDIRECT_PORT}`);
      if (url.pathname !== "/oauth2callback") {
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");

      if (error || !code) {
        res.writeHead(400, { "Content-Type": "text/html" });
        res.end("<h2>Authorization failed</h2><p>You can close this tab and check your terminal.</p>");
        server.close();
        reject(new Error(`OAuth authorization failed: ${error || "missing code"}`));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<h2>Drive authorization complete</h2><p>You can close this browser tab and return to the terminal.</p>"
      );
      server.close();
      resolve(code);
    });

    server.listen(REDIRECT_PORT, "127.0.0.1", () => {
      console.log(`Waiting for OAuth callback on ${REDIRECT_URI} ...`);
    });

    server.on("error", reject);
  });
}

async function main() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error(
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in .env.local before running drive:auth."
    );
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: DRIVE_OWNER_SCOPES,
  });

  const code = await waitForAuthCode(authUrl);
  const { tokens } = await oauth2Client.getToken(code);

  if (!tokens.refresh_token) {
    throw new Error(
      "Google did not return a refresh_token. Revoke previous app access in Google Account permissions and re-run with prompt=consent."
    );
  }

  oauth2Client.setCredentials(tokens);
  const drive = google.drive({ version: "v3", auth: oauth2Client });
  const about = await drive.about.get({ fields: "user(emailAddress,displayName)" });
  const ownerEmail = about.data.user?.emailAddress || "unknown";

  console.log(`\nAuthenticated Google Drive owner: ${ownerEmail}`);

  const rl = readline.createInterface({ input, output });
  try {
    const defaultName = `Archive (${ownerEmail})`;
    const nameAnswer = await rl.question(
      `Account display name [${defaultName}]: `
    );
    const accountName = nameAnswer.trim() || defaultName;

    const foldersAnswer = await rl.question(
      "Comma-separated root Google Drive folder URLs or IDs to sync & allow uploads into: "
    );
    const rootFolderIds = foldersAnswer
      .split(",")
      .map((s) => extractDriveFolderId(s))
      .filter(Boolean);

    if (rootFolderIds.length === 0) {
      throw new Error("At least one rootFolderId is required.");
    }

    let currentAccounts: Array<{
      name: string;
      refreshToken: string;
      rootFolderIds: string[];
    }> = [];

    if (process.env.DRIVE_ACCOUNTS) {
      try {
        currentAccounts = JSON.parse(process.env.DRIVE_ACCOUNTS);
      } catch {
        currentAccounts = [];
      }
    }

    const idx = currentAccounts.findIndex((a) => a.name === accountName);
    const nextEntry = {
      name: accountName,
      refreshToken: tokens.refresh_token,
      rootFolderIds,
    };

    if (idx >= 0) {
      currentAccounts[idx] = nextEntry;
    } else {
      currentAccounts.push(nextEntry);
    }

    const envLocalPath = path.join(process.cwd(), ".env.local");
    upsertEnvVar(envLocalPath, "DRIVE_ACCOUNTS", JSON.stringify(currentAccounts));

    console.log(`\nSaved refresh token securely into server-side ${envLocalPath}`);
    console.log("IMPORTANT: Never commit .env.local to git and ensure OAuth Consent Screen is 'In production' so this token does not expire in 7 days.");
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error("drive:auth failed:", err);
  process.exit(1);
});

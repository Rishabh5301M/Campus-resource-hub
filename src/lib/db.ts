import { Pool, type QueryResultRow } from "pg";
import { getEnv } from "./env";

declare global {
  // eslint-disable-next-line no-var
  var __resourceHubPgPool: Pool | undefined;
}

export function getPool(): Pool {
  if (!globalThis.__resourceHubPgPool) {
    const { databaseUrl } = getEnv();
    if (!databaseUrl) {
      throw new Error("DATABASE_URL environment variable is not set");
    }
    globalThis.__resourceHubPgPool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30000,
    });
  }
  return globalThis.__resourceHubPgPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
) {
  const pool = getPool();
  return pool.query<T>(text, params);
}

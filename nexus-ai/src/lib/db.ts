import postgres from "postgres";
import { env } from "./env";

type Sql = postgres.Sql<{}>;
export type Tx = postgres.TransactionSql<{}>;

const globalForDb = globalThis as unknown as { __nexusSql?: Sql };

/** Owner connection. Only used for auth tables, the job queue and cross-user maintenance. */
export function sqlAdmin(): Sql {
  if (!globalForDb.__nexusSql) {
    if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not set. See .env.example.");
    globalForDb.__nexusSql = postgres(env.DATABASE_URL, {
      max: Number(process.env.DB_POOL_SIZE || 5),
      idle_timeout: 30,
      prepare: !env.DATABASE_URL.includes("pooler.supabase.com:6543"), // Supabase transaction pooler disallows prepared statements
      transform: { undefined: null },
      onnotice: () => {},
    });
  }
  return globalForDb.__nexusSql;
}

/**
 * Runs fn inside a transaction as the restricted role nexus_app with app.user_id set.
 * Row-level security then guarantees every query only touches this user's rows.
 */
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error("invalid user id");
  return (await sqlAdmin().begin(async (tx) => {
    await tx`select set_config('app.user_id', ${userId}, true)`;
    await tx.unsafe("set local role nexus_app");
    return fn(tx);
  })) as T;
}

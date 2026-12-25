import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema.js";

function isConnectionFailure(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code?.startsWith("08") === true ||
    ["57P01", "57P02", "57P03", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT"].includes(code ?? "");
}

export function createDatabase(connectionString: string, applicationName = "stajz") {
  const pool = new Pool({ connectionString, max: 8, application_name: applicationName });
  const brokenClients = new WeakSet<PoolClient>();
  pool.on("error", (error: NodeJS.ErrnoException) => {
    console.error(JSON.stringify({ event: "postgres_pool_error", errorName: error.name || "Error", errorCode: error.code ?? "unknown" }));
  });
  pool.on("connect", (client) => {
    // pg-pool removes its idle error listener while a client is checked out.
    // Keep a client listener attached for the whole lifetime so a socket loss
    // rejects the active query instead of becoming an unhandled EventEmitter error.
    // A 57P01 error can arrive before the socket closes, so pg-pool may still consider the client healthy.
    client.on("error", (error: NodeJS.ErrnoException) => {
      brokenClients.add(client);
      console.error(JSON.stringify({ event: "postgres_client_error", errorName: error.name || "Error", errorCode: error.code ?? "unknown" }));
    });

    const originalQuery = client.query.bind(client);
    client.query = ((...args: unknown[]) => {
      const lastIndex = args.length - 1;
      const callback = args[lastIndex];
      if (typeof callback === "function") {
        args[lastIndex] = (...callbackArgs: unknown[]) => {
          if (isConnectionFailure(callbackArgs[0])) brokenClients.add(client);
          return callback(...callbackArgs);
        };
      }
      const result = originalQuery(...args as Parameters<typeof client.query>);
      if (result !== null && typeof result === "object" && "then" in result) {
        return (result as Promise<unknown>).catch((error: unknown) => {
          if (isConnectionFailure(error)) brokenClients.add(client);
          throw error;
        });
      }
      return result;
    }) as typeof client.query;
  });
  pool.on("acquire", (client) => {
    // pg-pool assigns release after emitting acquire, so wrap it in the next microtask.
    queueMicrotask(() => {
      const release = client.release;
      client.release = (error?: Error | boolean) => {
        release(error ?? (brokenClients.has(client) ? true : undefined));
      };
    });
  });
  return { pool, db: drizzle(pool, { schema }) };
}

export function assertOwnedDatabaseName(databaseName: string): void {
  if (!databaseName.startsWith("stajz_")) {
    throw new Error("Veritabanı komutları yalnızca stajz_ önekli veritabanında çalıştırılabilir.");
  }
}

export async function assertOwnedDatabase(pool: Pool): Promise<string> {
  const result = await pool.query<{ databaseName: string }>("SELECT current_database() AS \"databaseName\"");
  const databaseName = result.rows[0]?.databaseName;
  if (databaseName === undefined) throw new Error("Veritabanı adı okunamadı.");
  assertOwnedDatabaseName(databaseName);
  return databaseName;
}

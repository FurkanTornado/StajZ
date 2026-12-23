import type { Pool } from "pg";

/** A checked-out connection must handle idle errors while it holds a session lock. */
export async function connectAnalysisLease(pool: Pool) {
  const client = await pool.connect();
  let failure: Error | undefined;
  const onError = (error: Error) => { failure = error; };
  client.on("error", onError);
  return {
    client,
    async release(lockKey?: string) {
      if (lockKey && !failure) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[lockKey])
          .catch((error: Error) => { failure = error; });
      }
      client.release(failure);
      client.removeListener("error", onError);
    },
  };
}

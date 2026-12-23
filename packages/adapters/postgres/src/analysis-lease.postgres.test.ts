import { describe, expect, it } from "vitest";
import { createDatabase } from "./database.js";
import { connectAnalysisLease } from "./analysis-lease.js";

describe.skipIf(!process.env.TEST_DATABASE_URL)("analiz bağlantısı", () => {
  it("kopan kilit bağlantısını havuza geri vermez", async () => {
    const { pool } = createDatabase(process.env.TEST_DATABASE_URL!);
    const name = (await pool.query("SELECT current_database() AS name")).rows[0].name;
    if (!name.startsWith("stajz_test_")) { await pool.end(); throw Error("Test veritabanı gerekli."); }
    const lease = await connectAnalysisLease(pool);
    try {
      const pid = (await lease.client.query("SELECT pg_backend_pid() AS pid, pg_advisory_lock(91234567)")).rows[0].pid;
      const disconnected = new Promise<void>(resolve => lease.client.once("error", () => resolve()));
      await pool.query("SELECT pg_terminate_backend($1)",[pid]);
      await disconnected;
      await lease.release("unused");
      const replacement = (await pool.query("SELECT pg_backend_pid() AS pid, pg_try_advisory_lock(91234567) AS locked")).rows[0];
      expect(replacement.pid).not.toBe(pid);
      expect(replacement.locked).toBe(true);
      await pool.query("SELECT pg_advisory_unlock(91234567)");
    } finally { await pool.end(); }
  }, 10000);
});

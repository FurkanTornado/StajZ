import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createDatabase } from "./database.js";
import { applyMigrations, readMigrationFiles, type MigrationFile } from "./migration-runner.js";
import { TestDatabaseHelper, type DatabaseCommandRunner } from "../../../testkit/src/db/test-database.js";

const execFileAsync = promisify(execFile);
const baseDatabaseUrl = process.env.TEST_DATABASE_URL;
const suite = describe.skipIf(baseDatabaseUrl === undefined)("EK-1 calendar version seed (PostgreSQL)", () => {
  const baseUrl = new URL(baseDatabaseUrl ?? "postgresql://localhost/stajz_test_ek1fix");
  const password = decodeURIComponent(baseUrl.password);
  const runner: DatabaseCommandRunner = {
    async run(command, args) {
      const { stdout, stderr } = await execFileAsync(command, [...args], {
        env: {
          ...process.env,
          ...(baseUrl.hostname ? { PGHOST: baseUrl.hostname } : {}),
          ...(baseUrl.port ? { PGPORT: baseUrl.port } : {}),
          ...(baseUrl.username ? { PGUSER: decodeURIComponent(baseUrl.username) } : {}),
          ...(password ? { PGPASSWORD: password } : {}),
        },
      });
      return { stdout, stderr };
    },
  };
  const databases = new TestDatabaseHelper({
    ...(baseUrl.hostname ? { host: baseUrl.hostname } : {}),
    ...(baseUrl.port ? { port: Number(baseUrl.port) } : {}),
    ...(baseUrl.username ? { user: decodeURIComponent(baseUrl.username) } : {}),
    runner,
  });
  const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
  const seedsDirectory = fileURLToPath(new URL("../seeds/", import.meta.url));
  const newSeedName = "0006_ek1_calendar_rule_set.sql";

  afterAll(async () => {
    await databases.dropAllCreated();
  });

  async function openDatabase(suffix: string) {
    const handle = await databases.create(`ek1fix_seed_${suffix}`);
    const databaseUrl = new URL(baseDatabaseUrl!);
    databaseUrl.pathname = `/${handle.name}`;
    const database = createDatabase(databaseUrl.toString(), "stajz_ek1_seed_test");
    return { handle, database };
  }

  async function seedFile(pool: ReturnType<typeof createDatabase>["pool"], seed: MigrationFile) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(seed.sql);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function seedThrough(pool: ReturnType<typeof createDatabase>["pool"], seeds: readonly MigrationFile[], lastName?: string) {
    for (const seed of seeds) {
      if (lastName !== undefined && seed.name > lastName) continue;
      await seedFile(pool, seed);
    }
  }

  async function state(pool: ReturnType<typeof createDatabase>["pool"]) {
    const versions = await pool.query(`SELECT id, department_id, version, status, revision FROM rule_set_versions
      WHERE department_id IN ('00000000-0000-4000-8000-000000000611','00000000-0000-4000-8000-000000000612')
      ORDER BY department_id, version`);
    const types = await pool.query(`SELECT rule_set_version_id, application_document_type, required, accepted_formats
      FROM rule_set_document_types ORDER BY rule_set_version_id, application_document_type`);
    const rules = await pool.query(`SELECT rule_set_version_id, parameter_key, value, unit
      FROM calendar_rules WHERE rule_set_version_id IN (SELECT id FROM rule_set_versions WHERE department_id IN
        ('00000000-0000-4000-8000-000000000611','00000000-0000-4000-8000-000000000612'))
      ORDER BY rule_set_version_id, parameter_key`);
    return { versions: versions.rows, types: types.rows, rules: rules.rows };
  }

  async function prepareBase(pool: ReturnType<typeof createDatabase>["pool"], migrations: MigrationFile[], seeds: MigrationFile[]) {
    await applyMigrations(pool, migrations);
    await pool.query(`INSERT INTO institutions(id, code, name)
      VALUES('00000000-0000-4000-8000-000000000601','STAJZ-SYNTHETIC','Sentetik StajZ Kurumu')`);
    await pool.query(`INSERT INTO departments(id, institution_id, code, name) VALUES
      ('00000000-0000-4000-8000-000000000611','00000000-0000-4000-8000-000000000601','SYN-A','Sentetik Bölüm A'),
      ('00000000-0000-4000-8000-000000000612','00000000-0000-4000-8000-000000000601','SYN-B','Sentetik Bölüm B')`);
    await pool.query(`INSERT INTO users(id, account_handle, display_name, is_synthetic) VALUES
      ('00000000-0000-4000-8000-000000000621','student-a','Öğrenci A',true),
      ('00000000-0000-4000-8000-000000000622','commission-a','Komisyon A',true),
      ('00000000-0000-4000-8000-000000000623','student-b','Öğrenci B',true),
      ('00000000-0000-4000-8000-000000000624','commission-b','Komisyon B',true),
      ('00000000-0000-4000-8000-000000000625','demo-admin','Yönetici',true)`);
    await seedThrough(pool, seeds, newSeedName);
  }

  it("upgrades both v1 records on an empty database and is unchanged on two repeats", async () => {
    const { database } = await openDatabase("empty");
    try {
      const migrations = await readMigrationFiles(migrationsDirectory);
      const seeds = await readMigrationFiles(seedsDirectory);
      await prepareBase(database.pool, migrations, seeds);
      await seedFile(database.pool, seeds.find((seed) => seed.name === newSeedName)!);
      const before = await state(database.pool);
      await seedFile(database.pool, seeds.find((seed) => seed.name === newSeedName)!);
      const afterOne = await state(database.pool);
      await seedFile(database.pool, seeds.find((seed) => seed.name === newSeedName)!);
      const afterTwo = await state(database.pool);
      expect(afterOne).toEqual(before);
      expect(afterTwo).toEqual(before);
      expect(afterTwo.versions.filter((version) => version.status === "active").map((version) => version.id)).toEqual([
        "00000000-0000-4000-8000-000000000733",
        "00000000-0000-4000-8000-000000000734",
      ]);
      for (const ruleSetVersionId of ["00000000-0000-4000-8000-000000000733", "00000000-0000-4000-8000-000000000734"]) {
        expect(afterTwo.types.filter((type) => type.rule_set_version_id === ruleSetVersionId)).toHaveLength(2);
        expect(afterTwo.rules.filter((rule) => rule.rule_set_version_id === ruleSetVersionId).map((rule) => rule.parameter_key)).toEqual([
          "EK1-01:student_number_code",
          "EK1-01:student_number_first_year",
          "EK1-21",
          "EK1-26",
          "EK1-26:calendar:2023",
          "EK1-26:calendar:2024",
          "EK1-26:calendar:2025",
          "EK1-26:calendar:2026",
          "EK1-26:calendar:2027",
        ]);
      }
    } finally {
      await database.pool.end();
    }
  });

  it("preserves an application bound to v1 when upgrading an ee90f7f seeded database", async () => {
    const { database } = await openDatabase("old_application");
    try {
      const migrations = await readMigrationFiles(migrationsDirectory);
      const seeds = (await readMigrationFiles(seedsDirectory)).filter((seed) => seed.name !== newSeedName);
      await prepareBase(database.pool, migrations, seeds);
      const userId = randomUUID();
      const applicationId = randomUUID();
      await database.pool.query("INSERT INTO users(id, account_handle, display_name, is_synthetic) VALUES($1,$2,'Seed test student',true)", [userId, `seed-${userId}`]);
      await database.pool.query(`INSERT INTO student_profiles(user_id, department_id, student_number, contact_email)
        VALUES($1,'00000000-0000-4000-8000-000000000611',$2,'seed@example.invalid')`, [userId, `SEED-${userId}`]);
      await database.pool.query(`INSERT INTO internship_applications(id, student_id, department_id, term_id, policy_version_id,
        rule_set_version_id, internship_type, status) VALUES($1,$2,'00000000-0000-4000-8000-000000000611',
        '00000000-0000-4000-8000-000000000701','00000000-0000-4000-8000-000000000721',
        '00000000-0000-4000-8000-000000000731','zorunlu_yaz','TASLAK')`, [applicationId, userId]);
      const oldProfileBefore = await database.pool.query(`SELECT id, policy_version_id, department_id, term_id, internship_type,
        version, status, accepted_document_types, is_institution_verified, source_ref, revision, created_at::text AS created_at
        FROM rule_set_versions WHERE id='00000000-0000-4000-8000-000000000731'`);
      const oldRulesBefore = await database.pool.query(`SELECT parameter_key, value, unit FROM calendar_rules
        WHERE rule_set_version_id='00000000-0000-4000-8000-000000000731' ORDER BY parameter_key`);
      const oldTypesBefore = await database.pool.query(`SELECT application_document_type, required, accepted_formats
        FROM rule_set_document_types WHERE rule_set_version_id='00000000-0000-4000-8000-000000000731' ORDER BY application_document_type`);
      const newSeed = (await readMigrationFiles(seedsDirectory)).find((seed) => seed.name === newSeedName)!;
      await seedFile(database.pool, newSeed);
      const before = await state(database.pool);
      await seedFile(database.pool, newSeed);
      expect(await state(database.pool)).toEqual(before);
      const application = await database.pool.query("SELECT rule_set_version_id FROM internship_applications WHERE id=$1", [applicationId]);
      expect(application.rows[0]?.rule_set_version_id).toBe("00000000-0000-4000-8000-000000000731");
      expect(before.versions.find((version) => version.id === "00000000-0000-4000-8000-000000000731")?.status).toBe("archived");
      expect(before.versions.find((version) => version.id === "00000000-0000-4000-8000-000000000733")?.status).toBe("active");
      const oldProfileAfter = await database.pool.query(`SELECT id, policy_version_id, department_id, term_id, internship_type,
        version, status, accepted_document_types, is_institution_verified, source_ref, revision, created_at::text AS created_at
        FROM rule_set_versions WHERE id='00000000-0000-4000-8000-000000000731'`);
      const oldRulesAfter = await database.pool.query(`SELECT parameter_key, value, unit FROM calendar_rules
        WHERE rule_set_version_id='00000000-0000-4000-8000-000000000731' ORDER BY parameter_key`);
      const oldTypesAfter = await database.pool.query(`SELECT application_document_type, required, accepted_formats
        FROM rule_set_document_types WHERE rule_set_version_id='00000000-0000-4000-8000-000000000731' ORDER BY application_document_type`);
      expect(oldRulesAfter.rows).toEqual(oldRulesBefore.rows);
      expect(oldTypesAfter.rows).toEqual(oldTypesBefore.rows);
      expect({ ...oldProfileAfter.rows[0], status: oldProfileBefore.rows[0]?.status, revision: oldProfileBefore.rows[0]?.revision })
        .toEqual(oldProfileBefore.rows[0]);
      expect(oldProfileAfter.rows[0]?.status).toBe("archived");
      expect(oldProfileAfter.rows[0]?.revision).toBe(2);
    } finally {
      await database.pool.end();
    }
  });

  it("leaves an administrator's newer active version intact and upgrades only the other department", async () => {
    const { database } = await openDatabase("manager_version");
    try {
      const migrations = await readMigrationFiles(migrationsDirectory);
      const seeds = (await readMigrationFiles(seedsDirectory)).filter((seed) => seed.name !== newSeedName);
      await prepareBase(database.pool, migrations, seeds);
      const client = await database.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE rule_set_versions SET status='archived', revision=revision+1 WHERE id='00000000-0000-4000-8000-000000000731'");
        await client.query(`INSERT INTO rule_set_versions(id, policy_version_id, department_id, term_id, internship_type, version,
          status, accepted_document_types, source_ref) VALUES('00000000-0000-4000-8000-000000000991',
          '00000000-0000-4000-8000-000000000721','00000000-0000-4000-8000-000000000611',
          '00000000-0000-4000-8000-000000000701','zorunlu_yaz',2,'active','{pdf,jpeg,png,docx,xlsx}','Administrator version')`);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      const adminVersionBefore = await database.pool.query("SELECT * FROM rule_set_versions WHERE id='00000000-0000-4000-8000-000000000991'");
      const newSeed = (await readMigrationFiles(seedsDirectory)).find((seed) => seed.name === newSeedName)!;
      await seedFile(database.pool, newSeed);
      const before = await state(database.pool);
      await seedFile(database.pool, newSeed);
      expect(await state(database.pool)).toEqual(before);
      expect(before.versions.find((version) => version.id === "00000000-0000-4000-8000-000000000991")?.status).toBe("active");
      expect(before.versions.some((version) => version.id === "00000000-0000-4000-8000-000000000733")).toBe(false);
      expect(before.versions.find((version) => version.id === "00000000-0000-4000-8000-000000000734")?.status).toBe("active");
      expect((await database.pool.query("SELECT * FROM rule_set_versions WHERE id='00000000-0000-4000-8000-000000000991'")).rows)
        .toEqual(adminVersionBefore.rows);
    } finally {
      await database.pool.end();
    }
  });
});

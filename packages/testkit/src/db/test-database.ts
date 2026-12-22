import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const TEST_DB_PREFIX = "stajz_test_";
const VALID_DB_NAME_PATTERN = /^stajz_test_[a-z0-9_]{1,48}$/;

export class TestDatabaseGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestDatabaseGuardError";
  }
}

export type DatabaseCliCommand = "createdb" | "dropdb" | "psql";

export interface DatabaseCommandOutput {
  readonly stdout: string;
  readonly stderr: string;
}

export interface DatabaseCommandRunner {
  run(command: DatabaseCliCommand, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<DatabaseCommandOutput>;
}

export interface TestDatabaseConnection {
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly database: string;
}

export interface TestDatabaseHandle {
  readonly name: string;
  readonly connection: TestDatabaseConnection;
  query(sql: string): Promise<DatabaseCommandOutput>;
  drop(): Promise<void>;
}

export interface TestDatabaseHelperOptions {
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly runner?: DatabaseCommandRunner;
}

const defaultRunner: DatabaseCommandRunner = {
  async run(command, args, env) {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      env: env ?? process.env,
    });
    return { stdout, stderr };
  },
};

export function buildTestDatabaseName(suffix: string): string {
  const name = `${TEST_DB_PREFIX}${suffix}`;
  assertValidTestDatabaseName(name);
  return name;
}

export function assertValidTestDatabaseName(name: string): void {
  if (!name.startsWith(TEST_DB_PREFIX) || !VALID_DB_NAME_PATTERN.test(name)) {
    throw new TestDatabaseGuardError(
      `Invalid test database name "${name}". Must match ${VALID_DB_NAME_PATTERN.source}.`,
    );
  }
}

function connectionArgs(options: { readonly host?: string; readonly port?: number; readonly user?: string }): string[] {
  const args: string[] = [];
  if (options.host !== undefined) args.push("-h", options.host);
  if (options.port !== undefined) args.push("-p", String(options.port));
  if (options.user !== undefined) args.push("-U", options.user);
  return args;
}

/**
 * Creates isolated PostgreSQL test databases prefixed with `stajz_test_` and
 * refuses to drop any database not created by the same helper instance.
 */
export class TestDatabaseHelper {
  private readonly host: string | undefined;
  private readonly port: number | undefined;
  private readonly user: string | undefined;
  private readonly runner: DatabaseCommandRunner;
  private readonly createdDatabases = new Set<string>();

  constructor(options?: TestDatabaseHelperOptions) {
    this.host = options?.host;
    this.port = options?.port;
    this.user = options?.user;
    this.runner = options?.runner ?? defaultRunner;
  }

  getCreatedDatabases(): readonly string[] {
    return [...this.createdDatabases].sort();
  }

  async create(suffix: string): Promise<TestDatabaseHandle> {
    const name = buildTestDatabaseName(suffix);
    if (this.createdDatabases.has(name)) {
      throw new TestDatabaseGuardError(`Database "${name}" was already created by this helper instance.`);
    }

    const connArgs = connectionArgs(this.connectionBase());
    // Track ownership only after createdb succeeds so pre-existing databases are never adopted.
    await this.runner.run("createdb", [...connArgs, "--template=template0", "--encoding=UTF8", name]);
    this.createdDatabases.add(name);

    const connection: TestDatabaseConnection = {
      ...this.connectionBase(),
      database: name,
    };

    return {
      name,
      connection,
      query: (sql: string) => this.query(name, sql),
      drop: () => this.drop(name),
    };
  }

  async query(name: string, sql: string): Promise<DatabaseCommandOutput> {
    this.assertOwnedDatabase(name);
    const connArgs = connectionArgs(this.connectionBase());
    return this.runner.run("psql", [...connArgs, "-v", "ON_ERROR_STOP=1", "-At", "-d", name, "-c", sql]);
  }

  async drop(name: string): Promise<void> {
    this.assertOwnedDatabase(name);
    const connArgs = connectionArgs(this.connectionBase());
    await this.runner.run("dropdb", [...connArgs, "--if-exists", name]);
    this.createdDatabases.delete(name);
  }

  async dropAllCreated(): Promise<void> {
    const names = this.getCreatedDatabases();
    let firstError: unknown;
    for (const name of names) {
      try {
        await this.drop(name);
      } catch (err) {
        if (firstError === undefined) firstError = err;
      }
    }
    if (firstError !== undefined) throw firstError;
  }

  private assertOwnedDatabase(name: string): void {
    assertValidTestDatabaseName(name);
    if (!this.createdDatabases.has(name)) {
      throw new TestDatabaseGuardError(
        `Refusing to touch database "${name}" because it was not created by this helper instance.`,
      );
    }
  }

  private connectionBase(): { readonly host?: string; readonly port?: number; readonly user?: string } {
    return {
      ...(this.host === undefined ? {} : { host: this.host }),
      ...(this.port === undefined ? {} : { port: this.port }),
      ...(this.user === undefined ? {} : { user: this.user }),
    };
  }
}

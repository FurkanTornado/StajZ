import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.E2E_DATABASE_URL;
if (!databaseUrl) throw new Error("Set TEST_DATABASE_URL to the dedicated stajz_test_ E2E database before running pnpm test:e2e.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/^stajz_test_[a-z0-9_]{1,48}$/.test(databaseName)) {
  throw new Error("E2E refuses to use a database without the stajz_test_ prefix.");
}

const apiPort = process.env.API_PORT ?? "3213";
const webPort = process.env.WEB_PORT ?? "5213";
const appOrigin = `http://127.0.0.1:${webPort}`;
const apiUrl = `http://127.0.0.1:${apiPort}/api/v1/auth/scenario-accounts`;
const webUrl = `${appOrigin}/`;
const baseEnvironment = {
  ...process.env,
  NODE_ENV: "development",
  API_HOST: "127.0.0.1",
  API_PORT: apiPort,
  WEB_PORT: webPort,
  APP_ORIGIN: appOrigin,
  DATABASE_URL: databaseUrl,
  TEST_DATABASE_URL: databaseUrl,
  DEMO_SCENARIOS_ENABLED: "true",
  DOCUMENT_SCAN_MODE: "mock",
  DOCUMENT_STORAGE_DRIVER: "local",
  LOG_LEVEL: "warn",
};

function runPnpm(args, env = baseEnvironment) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["pnpm@10.25.0", ...args], { cwd: root, env, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`pnpm ${args.join(" ")} exited with ${signal ?? code}.`));
    });
  });
}

async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", () => reject(new Error(`Port ${port} is already in use; E2E will not stop an existing process.`)));
    server.listen(Number(port), "127.0.0.1", () => server.close((error) => error ? reject(error) : resolve()));
  });
}

function startProcess(label, args, env) {
  const child = spawn("npx", ["pnpm@10.25.0", ...args], {
    cwd: root,
    env,
    stdio: "inherit",
    detached: process.platform !== "win32",
  });
  child.once("error", (error) => process.stderr.write(`${label} failed to start: ${error.message}\n`));
  return { label, child };
}

async function stopProcess(entry) {
  const { child, label } = entry;
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const signalGroup = (signal) => {
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
    }
  };
  signalGroup("SIGTERM");
  const graceful = await Promise.race([exited.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 5_000))]);
  if (!graceful) {
    signalGroup("SIGKILL");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  }
  process.stdout.write(`Stopped E2E ${label}.\n`);
}

async function waitForService(url, stack, label) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const exited = stack.find(({ child }) => child.exitCode !== null || child.signalCode !== null);
    if (exited) throw new Error(`${exited.label} exited before ${label} became ready.`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Poll the service readiness state until it responds or the deadline expires.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label} did not become ready at ${url}.`);
}

async function startStack(mode) {
  const env = {
    ...baseEnvironment,
    AI_PROVIDER_MODE: mode,
    DOCUMENT_STORAGE_DIR: join(root, ".local-storage", `g13p01-${mode}`),
  };
  const stack = [
    startProcess(`${mode} worker`, ["--filter", "@stajz/worker", "start"], env),
    startProcess(`${mode} API`, ["--filter", "@stajz/api", "start"], env),
    startProcess(`${mode} web`, ["--filter", "@stajz/web", "dev"], env),
  ];
  try {
    await Promise.all([waitForService(apiUrl, stack, `${mode} API`), waitForService(webUrl, stack, `${mode} web`)]);
    return stack;
  } catch (error) {
    await stopStack(stack);
    throw error;
  }
}

async function stopStack(stack) {
  for (const entry of [...stack].reverse()) await stopProcess(entry);
}

async function main() {
  await assertPortFree(apiPort);
  await assertPortFree(webPort);
  process.stdout.write(`Preparing ${databaseName} and synthetic demo data.\n`);
  await runPnpm(["--filter", "@stajz/postgres", "db:migrate"]);
  await runPnpm(["--filter", "@stajz/postgres", "db:seed"]);

  let mockStack = [];
  try {
    mockStack = await startStack("mock");
    await runPnpm(["--filter", "@stajz/tests", "exec", "playwright", "test", "-c", "playwright.config.ts", "--grep-invert", "AC-07-S2"]);
  } finally {
    await stopStack(mockStack);
  }

  await assertPortFree(apiPort);
  await assertPortFree(webPort);
  let disabledStack = [];
  try {
    disabledStack = await startStack("disabled");
    await runPnpm(["--filter", "@stajz/tests", "exec", "playwright", "test", "-c", "playwright.config.ts", "--grep", "AC-07-S2"]);
  } finally {
    await stopStack(disabledStack);
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

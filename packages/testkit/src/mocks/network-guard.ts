import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export interface NetworkAttempt {
  readonly api: "fetch" | "http.request" | "http.get" | "https.request" | "https.get" | "net.connect" | "dns.lookup";
  readonly target: string;
}

export class NetworkAccessBlockedError extends Error {
  readonly attempt: NetworkAttempt;

  constructor(attempt: NetworkAttempt) {
    super(`Blocked outbound network access via ${attempt.api} (${attempt.target}).`);
    this.name = "NetworkAccessBlockedError";
    this.attempt = attempt;
  }
}

export interface NetworkGuardHandle {
  getAttempts(): readonly NetworkAttempt[];
  restore(): void;
}

function describeFetchTarget(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function describeHttpTarget(args: readonly unknown[]): string {
  const first = args[0];
  if (typeof first === "string") return first;
  if (first instanceof URL) return first.toString();
  if (typeof first === "object" && first !== null) {
    const opts = first as { hostname?: unknown; host?: unknown; port?: unknown; path?: unknown };
    const host = String(opts.hostname ?? opts.host ?? "unknown");
    const port = opts.port === undefined ? "" : `:${String(opts.port)}`;
    const path = opts.path === undefined ? "" : String(opts.path);
    return `${host}${port}${path}`;
  }
  return "unknown";
}

function describeNetTarget(args: readonly unknown[]): string {
  const first = args[0];
  if (typeof first === "number") return `port:${first}`;
  if (typeof first === "string") return first;
  if (typeof first === "object" && first !== null) {
    const opts = first as { host?: unknown; port?: unknown; path?: unknown };
    if (opts.path !== undefined) return String(opts.path);
    return `${String(opts.host ?? "localhost")}:${String(opts.port ?? "unknown")}`;
  }
  return "unknown";
}

/**
 * Intercepts outbound network APIs in-process and throws immediately.
 * Restoring is idempotent and safe for Vitest worker lifecycles.
 */
export function installNetworkGuard(): NetworkGuardHandle {
  const attempts: NetworkAttempt[] = [];
  let restored = false;

  const block = (api: NetworkAttempt["api"], target: string): never => {
    const attempt: NetworkAttempt = { api, target };
    attempts.push(attempt);
    throw new NetworkAccessBlockedError(attempt);
  };

  const originalFetch = globalThis.fetch;
  const originalHttpRequest = http.request;
  const originalHttpGet = http.get;
  const originalHttpsRequest = https.request;
  const originalHttpsGet = https.get;
  const originalNetConnect = net.connect;
  const originalSocketConnect = net.Socket.prototype.connect;
  const originalDnsLookup = dns.lookup;
  const originalDnsPromisesLookup = dns.promises.lookup;

  globalThis.fetch = ((input: Parameters<typeof fetch>[0]) => {
    return block("fetch", describeFetchTarget(input));
  }) as typeof fetch;

  http.request = ((...args: unknown[]) => block("http.request", describeHttpTarget(args))) as typeof http.request;
  http.get = ((...args: unknown[]) => block("http.get", describeHttpTarget(args))) as typeof http.get;
  https.request = ((...args: unknown[]) => block("https.request", describeHttpTarget(args))) as typeof https.request;
  https.get = ((...args: unknown[]) => block("https.get", describeHttpTarget(args))) as typeof https.get;
  net.connect = ((...args: unknown[]) => block("net.connect", describeNetTarget(args))) as typeof net.connect;
  net.Socket.prototype.connect = function blockedSocketConnect(...args: unknown[]) {
    return block("net.connect", describeNetTarget(args));
  } as typeof net.Socket.prototype.connect;
  dns.lookup = ((hostname: string) => block("dns.lookup", String(hostname))) as unknown as typeof dns.lookup;
  dns.promises.lookup = (async (hostname: string) =>
    block("dns.lookup", String(hostname))) as unknown as typeof dns.promises.lookup;

  return {
    getAttempts: () => attempts.map((attempt) => ({ ...attempt })),
    restore() {
      if (restored) return;
      restored = true;
      globalThis.fetch = originalFetch;
      http.request = originalHttpRequest;
      http.get = originalHttpGet;
      https.request = originalHttpsRequest;
      https.get = originalHttpsGet;
      net.connect = originalNetConnect;
      net.Socket.prototype.connect = originalSocketConnect;
      dns.lookup = originalDnsLookup;
      dns.promises.lookup = originalDnsPromisesLookup;
    },
  };
}

export async function withNetworkGuard<T>(fn: (guard: NetworkGuardHandle) => Promise<T> | T): Promise<T> {
  const guard = installNetworkGuard();
  try {
    return await fn(guard);
  } finally {
    guard.restore();
  }
}

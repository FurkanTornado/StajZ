export type ApiConfig = {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  appOrigin: string;
  demoScenariosEnabled: boolean;
  sessionCookieName: string;
  sessionCookieSecure: boolean;
  sessionTtlSeconds: number;
  logLevel: "silent" | "fatal" | "error" | "warn" | "info";
  documentScanMode?: "mock" | "disabled";
  documentStorageDriver?: "local" | "s3";
  documentStorageDirectory?: string;
};

function positiveInteger(value: string | undefined, fallback: number, key: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${key} pozitif bir tam sayı olmalıdır.`);
  return parsed;
}

function booleanValue(value: string | undefined, fallback: boolean, key: string): boolean {
  if (value === undefined) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${key} yalnız true veya false olabilir.`);
}

export function readApiConfig(environment: NodeJS.ProcessEnv = process.env): ApiConfig {
  const nodeEnv = environment.NODE_ENV ?? "development";
  if (nodeEnv !== "development" && nodeEnv !== "test" && nodeEnv !== "production") throw new Error("NODE_ENV geçersiz.");
  const demoScenariosEnabled = booleanValue(environment.DEMO_SCENARIOS_ENABLED, false, "DEMO_SCENARIOS_ENABLED");
  const sessionCookieSecure = booleanValue(environment.SESSION_COOKIE_SECURE, nodeEnv === "production", "SESSION_COOKIE_SECURE");
  if (nodeEnv === "production" && demoScenariosEnabled) throw new Error("Senaryo girişi production ortamında açılamaz.");
  if (nodeEnv === "production" && !sessionCookieSecure) throw new Error("Production ortamında session cookie Secure olmalıdır.");

  const port = positiveInteger(environment.API_PORT, 3001, "API_PORT");
  if (port > 65535) throw new Error("API_PORT geçersiz.");
  const sessionTtlSeconds = positiveInteger(environment.SESSION_TTL_SECONDS, 28_800, "SESSION_TTL_SECONDS");
  const logLevel = environment.LOG_LEVEL ?? "info";
  if (!["silent", "fatal", "error", "warn", "info"].includes(logLevel)) throw new Error("LOG_LEVEL geçersiz.");
  const documentScanMode = environment.DOCUMENT_SCAN_MODE ?? "disabled";
  if (documentScanMode !== "mock" && documentScanMode !== "disabled") throw new Error("DOCUMENT_SCAN_MODE geçersiz.");
  if (nodeEnv === "production" && documentScanMode === "mock") throw new Error("Production ortamında mock dosya taraması açılamaz.");
  const documentStorageDriver = environment.DOCUMENT_STORAGE_DRIVER ?? "local";
  if (documentStorageDriver !== "local" && documentStorageDriver !== "s3") throw new Error("DOCUMENT_STORAGE_DRIVER geçersiz.");
  if (documentStorageDriver === "s3" && !environment.DOCUMENT_S3_BUCKET) throw new Error("DOCUMENT_S3_BUCKET zorunludur.");

  return {
    nodeEnv,
    host: environment.API_HOST ?? "127.0.0.1",
    port,
    appOrigin: environment.APP_ORIGIN ?? "http://127.0.0.1:5173",
    demoScenariosEnabled,
    sessionCookieName: environment.SESSION_COOKIE_NAME ?? "stajz_session",
    sessionCookieSecure,
    sessionTtlSeconds,
    logLevel: logLevel as ApiConfig["logLevel"],
    documentScanMode,
    documentStorageDriver,
    documentStorageDirectory: environment.DOCUMENT_STORAGE_DIR ?? ".local-storage",
  };
}

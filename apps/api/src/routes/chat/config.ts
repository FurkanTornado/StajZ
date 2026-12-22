export type ChatRouteConfig = {
  readonly maxMessageLength: number;
  readonly defaultPageLimit: number;
  readonly maxPageLimit: number;
  readonly retrievalLimit: number;
  readonly deltaChunkSize: number;
};

const DEFAULT_MAX_MESSAGE_LENGTH = 2_000;
const DEFAULT_PAGE_LIMIT = 20;
const DEFAULT_MAX_PAGE_LIMIT = 50;
const DEFAULT_RETRIEVAL_LIMIT = 5;
const DEFAULT_DELTA_CHUNK_SIZE = 48;

function positiveIntFromEnv(
  environment: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
): number {
  const raw = environment[key];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${key} pozitif bir tam sayı olmalıdır.`);
  }
  return parsed;
}

export function readChatRouteConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ChatRouteConfig {
  return {
    maxMessageLength: positiveIntFromEnv(environment, "CHAT_MAX_MESSAGE_LENGTH", DEFAULT_MAX_MESSAGE_LENGTH),
    defaultPageLimit: positiveIntFromEnv(environment, "CHAT_DEFAULT_PAGE_LIMIT", DEFAULT_PAGE_LIMIT),
    maxPageLimit: positiveIntFromEnv(environment, "CHAT_MAX_PAGE_LIMIT", DEFAULT_MAX_PAGE_LIMIT),
    retrievalLimit: positiveIntFromEnv(environment, "CHAT_RETRIEVAL_LIMIT", DEFAULT_RETRIEVAL_LIMIT),
    deltaChunkSize: DEFAULT_DELTA_CHUNK_SIZE,
  };
}

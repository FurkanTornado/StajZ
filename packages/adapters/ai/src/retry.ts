import { AiPortError } from "@stajz/ai-core";
import type { AiExecution } from "@stajz/contracts";

export class AiAbortedError extends Error {
  constructor(message = "Yapay zekâ isteği iptal edildi.") {
    super(message);
    this.name = "AbortError";
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof AiAbortedError || (error instanceof Error && error.name === "AbortError");
}

export async function waitAbortableMs(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new AiAbortedError();
  }
  if (delayMs <= 0) return;

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type BoundedRetryOptions = {
  readonly maxRetries: number;
  readonly baseBackoffMs: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly execution?: AiExecution;
};

function isTransientRetryableError(error: unknown): error is AiPortError {
  if (!(error instanceof AiPortError)) return false;
  if (!error.error.retryable) return false;
  return (
    error.error.code === "timeout" ||
    error.error.code === "rate_limited" ||
    error.error.code === "unavailable"
  );
}

/**
 * Runs an idempotent AI call with per-attempt timeout, immediate abort propagation,
 * and strictly bounded retries for transient errors only.
 */
export async function executeWithBoundedRetry<T>(
  operation: (attemptSignal: AbortSignal, attemptIndex: number) => Promise<T>,
  options: BoundedRetryOptions,
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(5, Math.trunc(options.maxRetries)));
  const baseBackoffMs = Math.max(0, Math.trunc(options.baseBackoffMs));

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      throw new AiAbortedError();
    }

    const attemptController = new AbortController();
    let timedOut = false;

    const onCallerAbort = () => {
      attemptController.abort(new AiAbortedError());
    };
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      attemptController.abort(new Error("AI_ATTEMPT_TIMEOUT"));
    }, options.timeoutMs);

    try {
      const result = await operation(attemptController.signal, attempt);
      if (options.signal?.aborted) {
        throw new AiAbortedError();
      }
      return result;
    } catch (error) {
      if (options.signal?.aborted || (!timedOut && isAbortError(error))) {
        throw new AiAbortedError();
      }

      const normalized = timedOut
        ? new AiPortError(
            {
              code: "timeout",
              message: "Yanıt servisi zaman aşımına uğradı.",
              retryable: true,
            },
            options.execution,
          )
        : error;

      if (attempt < maxRetries && isTransientRetryableError(normalized)) {
        const backoff = baseBackoffMs * Math.pow(2, attempt);
        await waitAbortableMs(backoff, options.signal);
        continue;
      }

      throw normalized;
    } finally {
      clearTimeout(timeoutTimer);
      options.signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  throw new AiPortError(
    {
      code: "unavailable",
      message: "Yanıt servisine ulaşılamadı.",
      retryable: true,
    },
    options.execution,
  );
}

import type { AnalysisJobStatus, CommonError } from "@stajz/contracts";
import { FakeClock, type Clock } from "./clock.js";

export interface QueuedJob<TPayload = unknown, TResult = unknown> {
  readonly id: string;
  readonly sequence: number;
  readonly jobType: string;
  readonly idempotencyKey: string;
  readonly payload: TPayload;
  readonly status: AnalysisJobStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly availableAtMs: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly result?: TResult;
  readonly error?: CommonError;
}

export interface EnqueueJobInput<TPayload = unknown> {
  readonly jobType: string;
  readonly idempotencyKey: string;
  readonly payload: TPayload;
  readonly maxAttempts?: number;
  readonly delayMs?: number;
}

export interface EnqueueJobResult<TPayload = unknown> {
  readonly job: QueuedJob<TPayload>;
  readonly reused: boolean;
}

export interface JobEvent {
  readonly sequence: number;
  readonly jobId: string;
  readonly jobType: string;
  readonly status: AnalysisJobStatus;
  readonly attempt: number;
  readonly at: string;
  readonly errorCode?: CommonError["code"];
}

export interface ClaimedJobHandle<TPayload = unknown, TResult = unknown> {
  readonly job: QueuedJob<TPayload, TResult>;
  complete(result?: TResult): QueuedJob<TPayload, TResult>;
  fail(error: CommonError, retryDelayMs?: number): QueuedJob<TPayload, TResult>;
  cancel(): QueuedJob<TPayload, TResult>;
}

export type JobHandler<TPayload = unknown, TResult = unknown> = (
  job: QueuedJob<TPayload, TResult>,
) => Promise<TResult> | TResult;

interface MutableJob {
  readonly id: string;
  readonly sequence: number;
  readonly jobType: string;
  readonly idempotencyKey: string;
  readonly payload: unknown;
  status: AnalysisJobStatus;
  attempts: number;
  readonly maxAttempts: number;
  availableAtMs: number;
  readonly createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  result?: unknown;
  error?: CommonError;
}

function isTerminal(status: AnalysisJobStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function snapshotJob<TPayload, TResult>(job: MutableJob): QueuedJob<TPayload, TResult> {
  return {
    id: job.id,
    sequence: job.sequence,
    jobType: job.jobType,
    idempotencyKey: job.idempotencyKey,
    payload: structuredClone(job.payload) as TPayload,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    availableAtMs: job.availableAtMs,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(job.startedAt === undefined ? {} : { startedAt: job.startedAt }),
    ...(job.completedAt === undefined ? {} : { completedAt: job.completedAt }),
    ...(job.result === undefined ? {} : { result: structuredClone(job.result) as TResult }),
    ...(job.error === undefined ? {} : { error: { ...job.error } }),
  };
}

/**
 * In-memory idempotent job queue mirroring pg-boss semantics with deterministic
 * manual claiming so tests can simulate overlapping and late-finishing jobs.
 */
export class InMemoryJobQueue {
  private readonly clock: Clock;
  private readonly baseRetryDelayMs: number;
  private readonly jobsById = new Map<string, MutableJob>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly handlers = new Map<string, JobHandler<unknown, unknown>>();
  private readonly events: JobEvent[] = [];
  private nextJobSequence = 1;
  private nextEventSequence = 1;

  constructor(options?: { readonly clock?: Clock; readonly baseRetryDelayMs?: number }) {
    this.clock = options?.clock ?? new FakeClock();
    this.baseRetryDelayMs = options?.baseRetryDelayMs ?? 1_000;
  }

  registerHandler<TPayload, TResult>(jobType: string, handler: JobHandler<TPayload, TResult>): void {
    this.handlers.set(jobType, handler as JobHandler<unknown, unknown>);
  }

  enqueue<TPayload>(input: EnqueueJobInput<TPayload>): EnqueueJobResult<TPayload> {
    if (input.jobType.trim().length === 0 || input.idempotencyKey.trim().length === 0) {
      throw new RangeError("jobType and idempotencyKey must be non-empty.");
    }
    const maxAttempts = input.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new RangeError(`maxAttempts must be a positive integer, received: ${maxAttempts}`);
    }
    const delayMs = input.delayMs ?? 0;
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError(`delayMs must be a non-negative finite number, received: ${delayMs}`);
    }

    const dedupeKey = `${input.jobType}\0${input.idempotencyKey}`;
    const existingId = this.idempotencyIndex.get(dedupeKey);
    if (existingId !== undefined) {
      const existing = this.jobsById.get(existingId)!;
      return { job: snapshotJob<TPayload, unknown>(existing), reused: true };
    }

    const sequence = this.nextJobSequence++;
    const nowIso = this.clock.toIsoString();
    const id = `mock-job-${String(sequence).padStart(4, "0")}`;
    const job: MutableJob = {
      id,
      sequence,
      jobType: input.jobType,
      idempotencyKey: input.idempotencyKey,
      payload: structuredClone(input.payload),
      status: "queued",
      attempts: 0,
      maxAttempts,
      availableAtMs: this.clock.nowMs() + Math.trunc(delayMs),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.jobsById.set(id, job);
    this.idempotencyIndex.set(dedupeKey, id);
    this.recordEvent(job);
    return { job: snapshotJob<TPayload, unknown>(job), reused: false };
  }

  claimNext<TPayload = unknown, TResult = unknown>(
    jobType?: string,
  ): ClaimedJobHandle<TPayload, TResult> | null {
    const nowMs = this.clock.nowMs();
    const next = [...this.jobsById.values()]
      .filter((job) => job.status === "queued" && (jobType === undefined || job.jobType === jobType) && job.availableAtMs <= nowMs)
      .sort((a, b) => a.availableAtMs - b.availableAtMs || a.sequence - b.sequence)[0];

    if (next === undefined) return null;

    const nowIso = this.clock.toIsoString();
    next.status = "running";
    next.attempts += 1;
    next.startedAt = next.startedAt ?? nowIso;
    next.updatedAt = nowIso;
    delete next.error;
    this.recordEvent(next);

    const claimAttempt = next.attempts;
    const ensureRunning = (): void => {
      if (next.status !== "running" || next.attempts !== claimAttempt) {
        throw new Error(`Job ${next.id} is no longer running on attempt ${claimAttempt}.`);
      }
    };

    return {
      job: snapshotJob<TPayload, TResult>(next),
      complete: (result?: TResult) => {
        ensureRunning();
        const doneAt = this.clock.toIsoString();
        next.status = "completed";
        next.updatedAt = doneAt;
        next.completedAt = doneAt;
        if (result !== undefined) next.result = structuredClone(result);
        this.recordEvent(next);
        return snapshotJob<TPayload, TResult>(next);
      },
      fail: (error: CommonError, retryDelayMs?: number) => {
        ensureRunning();
        const failedAt = this.clock.toIsoString();
        next.error = { ...error };
        next.updatedAt = failedAt;
        if (error.retryable && next.attempts < next.maxAttempts) {
          const backoff = retryDelayMs ?? this.baseRetryDelayMs * 2 ** (next.attempts - 1);
          next.status = "queued";
          next.availableAtMs = this.clock.nowMs() + Math.trunc(backoff);
        } else {
          next.status = "failed";
          next.completedAt = failedAt;
        }
        this.recordEvent(next, error.code);
        return snapshotJob<TPayload, TResult>(next);
      },
      cancel: () => {
        ensureRunning();
        const cancelledAt = this.clock.toIsoString();
        next.status = "cancelled";
        next.updatedAt = cancelledAt;
        next.completedAt = cancelledAt;
        this.recordEvent(next);
        return snapshotJob<TPayload, TResult>(next);
      },
    };
  }

  async runNext(jobType?: string): Promise<QueuedJob | null> {
    const handle = this.claimNext(jobType);
    if (handle === null) return null;
    const handler = this.handlers.get(handle.job.jobType);
    if (handler === undefined) {
      return handle.fail({
        code: "unavailable",
        message: `İş işleyicisi kayıtlı değil: ${handle.job.jobType}`,
        retryable: false,
      });
    }
    try {
      const result = await handler(handle.job);
      return handle.complete(result);
    } catch (caught) {
      const error = toCommonError(caught);
      return handle.fail(error);
    }
  }

  async runAll(maxSteps = 100): Promise<readonly QueuedJob[]> {
    const processed: QueuedJob[] = [];
    for (let step = 0; step < maxSteps; step++) {
      const job = await this.runNext();
      if (job === null) break;
      processed.push(job);
    }
    return processed;
  }

  cancel(jobId: string): boolean {
    const job = this.jobsById.get(jobId);
    if (job === undefined || isTerminal(job.status)) return false;
    const cancelledAt = this.clock.toIsoString();
    job.status = "cancelled";
    job.updatedAt = cancelledAt;
    job.completedAt = cancelledAt;
    this.recordEvent(job);
    return true;
  }

  getJob(jobId: string): QueuedJob | null {
    const job = this.jobsById.get(jobId);
    return job === undefined ? null : snapshotJob(job);
  }

  listJobs(filter?: { readonly jobType?: string; readonly status?: AnalysisJobStatus }): readonly QueuedJob[] {
    return [...this.jobsById.values()]
      .filter((job) => (filter?.jobType === undefined || job.jobType === filter.jobType))
      .filter((job) => (filter?.status === undefined || job.status === filter.status))
      .sort((a, b) => a.sequence - b.sequence)
      .map((job) => snapshotJob(job));
  }

  getEvents(): readonly JobEvent[] {
    return this.events.map((event) => ({ ...event }));
  }

  private recordEvent(job: MutableJob, errorCode?: CommonError["code"]): void {
    this.events.push({
      sequence: this.nextEventSequence++,
      jobId: job.id,
      jobType: job.jobType,
      status: job.status,
      attempt: job.attempts,
      at: this.clock.toIsoString(),
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  }
}

function toCommonError(caught: unknown): CommonError {
  if (typeof caught === "object" && caught !== null && "error" in caught) {
    const candidate = (caught as { error?: unknown }).error;
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      "code" in candidate &&
      "message" in candidate &&
      "retryable" in candidate
    ) {
      return candidate as CommonError;
    }
  }
  return {
    code: "internal_error",
    message: caught instanceof Error ? caught.message : "Mock iş beklenmeyen hata verdi.",
    retryable: false,
  };
}

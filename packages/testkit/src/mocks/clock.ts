export interface Clock {
  now(): Date;
  nowMs(): number;
  toIsoString(): string;
  sleep(ms: number): Promise<void>;
}

interface ScheduledTask {
  readonly id: number;
  readonly dueAtMs: number;
  readonly callback: () => void;
  cancelled: boolean;
}

export const DEFAULT_SYNTHETIC_NOW_ISO = "2026-07-09T09:00:00.000Z";

function parseTimestamp(value: string | number | Date): number {
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Invalid clock timestamp: ${String(value)}`);
  }
  return Math.trunc(ms);
}

/**
 * Deterministic virtual clock with zero real-time timers or Date.now() reads.
 */
export class FakeClock implements Clock {
  private currentMs: number;
  private nextTaskId = 1;
  private readonly tasks: ScheduledTask[] = [];

  constructor(initialTime: string | number | Date = DEFAULT_SYNTHETIC_NOW_ISO) {
    this.currentMs = parseTimestamp(initialTime);
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  nowMs(): number {
    return this.currentMs;
  }

  toIsoString(): string {
    return new Date(this.currentMs).toISOString();
  }

  set(value: string | number | Date): void {
    this.currentMs = parseTimestamp(value);
    this.flushDueTasks();
  }

  advanceBy(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`advanceBy requires a non-negative finite number, received: ${ms}`);
    }
    const targetMs = this.currentMs + Math.trunc(ms);
    while (true) {
      const next = this.findNextDueTask(targetMs);
      if (next === undefined) break;
      this.currentMs = Math.max(this.currentMs, next.dueAtMs);
      next.cancelled = true;
      next.callback();
    }
    this.currentMs = targetMs;
  }

  sleep(ms: number): Promise<void> {
    if (!Number.isFinite(ms) || ms < 0) {
      return Promise.reject(new RangeError(`sleep requires a non-negative finite number, received: ${ms}`));
    }
    if (ms === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.schedule(ms, resolve);
    });
  }

  schedule(delayMs: number, callback: () => void): () => void {
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError(`schedule requires a non-negative finite delay, received: ${delayMs}`);
    }
    const task: ScheduledTask = {
      id: this.nextTaskId++,
      dueAtMs: this.currentMs + Math.trunc(delayMs),
      callback,
      cancelled: false,
    };
    this.tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  }

  pendingTaskCount(): number {
    return this.tasks.filter((task) => !task.cancelled).length;
  }

  private flushDueTasks(): void {
    this.advanceBy(0);
  }

  private findNextDueTask(upToMs: number): ScheduledTask | undefined {
    let best: ScheduledTask | undefined;
    for (const task of this.tasks) {
      if (task.cancelled || task.dueAtMs > upToMs) continue;
      if (
        best === undefined ||
        task.dueAtMs < best.dueAtMs ||
        (task.dueAtMs === best.dueAtMs && task.id < best.id)
      ) {
        best = task;
      }
    }
    return best;
  }
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
  isSettled(): boolean;
}

export function createDeferred<T = void>(): Deferred<T> {
  let settled = false;
  let resolveFn!: (value: T) => void;
  let rejectFn!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve(value: T) {
      if (settled) return;
      settled = true;
      resolveFn(value);
    },
    reject(reason: unknown) {
      if (settled) return;
      settled = true;
      rejectFn(reason);
    },
    isSettled: () => settled,
  };
}

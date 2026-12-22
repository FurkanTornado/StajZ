import { createHash } from "node:crypto";
import type { CommonError } from "@stajz/contracts";
import { FakeClock, type Clock } from "./clock.js";

export type ObjectStoreBehavior = "ok" | "unavailable" | "timeout";

export interface PutObjectInput {
  readonly bucket: string;
  readonly key: string;
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface StoredObjectMeta {
  readonly bucket: string;
  readonly key: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: string;
}

export interface StoredObject extends StoredObjectMeta {
  readonly body: Uint8Array;
}

export interface ObjectStoreOperation {
  readonly sequence: number;
  readonly op: "put" | "put_if_absent" | "get" | "head" | "delete" | "list";
  readonly bucket: string;
  readonly key: string;
  readonly outcome: "ok" | "not_found" | "conflict" | "error";
  readonly at: string;
  readonly errorCode?: CommonError["code"];
}

export class ObjectStoreError extends Error {
  readonly error: CommonError;

  constructor(error: CommonError) {
    super(error.message);
    this.name = "ObjectStoreError";
    this.error = error;
  }
}

export interface ObjectStorePort {
  put(input: PutObjectInput): Promise<StoredObjectMeta>;
  putIfAbsent(input: PutObjectInput): Promise<StoredObjectMeta>;
  get(bucket: string, key: string): Promise<StoredObject | null>;
  head(bucket: string, key: string): Promise<StoredObjectMeta | null>;
  delete(bucket: string, key: string): Promise<boolean>;
  list(bucket: string, prefix?: string): Promise<readonly StoredObjectMeta[]>;
}

function validateBucketAndKey(bucket: string, key: string): void {
  if (bucket.trim().length === 0 || bucket.includes("/") || bucket.includes("\0")) {
    throw new ObjectStoreError({
      code: "invalid_input",
      message: "Geçersiz bucket adı.",
      retryable: false,
    });
  }
  if (
    key.trim().length === 0 ||
    key.startsWith("/") ||
    key.includes("\0") ||
    key.split("/").some((segment) => segment === "..")
  ) {
    throw new ObjectStoreError({
      code: "invalid_input",
      message: "Geçersiz nesne anahtarı.",
      retryable: false,
    });
  }
}

function cloneMeta(meta: StoredObjectMeta): StoredObjectMeta {
  return {
    ...meta,
    metadata: { ...meta.metadata },
  };
}

/**
 * In-memory S3-compatible mock object store with SHA-256 digests and operation logs.
 * Operation logs deliberately omit raw file bytes and signed URLs.
 */
export class InMemoryObjectStore implements ObjectStorePort {
  private readonly clock: Clock;
  private readonly objects = new Map<string, StoredObject>();
  private readonly operations: ObjectStoreOperation[] = [];
  private nextSequence = 1;
  private behavior: ObjectStoreBehavior = "ok";

  constructor(clock: Clock = new FakeClock()) {
    this.clock = clock;
  }

  setBehavior(behavior: ObjectStoreBehavior): void {
    this.behavior = behavior;
  }

  async put(input: PutObjectInput): Promise<StoredObjectMeta> {
    validateBucketAndKey(input.bucket, input.key);
    this.assertAvailable("put", input.bucket, input.key);
    const meta = this.storeInternal(input);
    this.record("put", input.bucket, input.key, "ok");
    return cloneMeta(meta);
  }

  async putIfAbsent(input: PutObjectInput): Promise<StoredObjectMeta> {
    validateBucketAndKey(input.bucket, input.key);
    this.assertAvailable("put_if_absent", input.bucket, input.key);
    const id = this.composeId(input.bucket, input.key);
    if (this.objects.has(id)) {
      this.record("put_if_absent", input.bucket, input.key, "conflict", "conflict");
      throw new ObjectStoreError({
        code: "conflict",
        message: "Aynı anahtar zaten mevcut; immutable nesne üzerine yazılamaz.",
        retryable: false,
      });
    }
    const meta = this.storeInternal(input);
    this.record("put_if_absent", input.bucket, input.key, "ok");
    return cloneMeta(meta);
  }

  async get(bucket: string, key: string): Promise<StoredObject | null> {
    validateBucketAndKey(bucket, key);
    this.assertAvailable("get", bucket, key);
    const stored = this.objects.get(this.composeId(bucket, key));
    if (stored === undefined) {
      this.record("get", bucket, key, "not_found");
      return null;
    }
    this.record("get", bucket, key, "ok");
    return {
      ...cloneMeta(stored),
      body: Uint8Array.from(stored.body),
    };
  }

  async head(bucket: string, key: string): Promise<StoredObjectMeta | null> {
    validateBucketAndKey(bucket, key);
    this.assertAvailable("head", bucket, key);
    const stored = this.objects.get(this.composeId(bucket, key));
    if (stored === undefined) {
      this.record("head", bucket, key, "not_found");
      return null;
    }
    this.record("head", bucket, key, "ok");
    return cloneMeta(stored);
  }

  async delete(bucket: string, key: string): Promise<boolean> {
    validateBucketAndKey(bucket, key);
    this.assertAvailable("delete", bucket, key);
    const deleted = this.objects.delete(this.composeId(bucket, key));
    this.record("delete", bucket, key, deleted ? "ok" : "not_found");
    return deleted;
  }

  async list(bucket: string, prefix = ""): Promise<readonly StoredObjectMeta[]> {
    if (bucket.trim().length === 0 || bucket.includes("/") || bucket.includes("\0")) {
      throw new ObjectStoreError({
        code: "invalid_input",
        message: "Geçersiz bucket adı.",
        retryable: false,
      });
    }
    this.assertAvailable("list", bucket, prefix);
    const items = [...this.objects.values()]
      .filter((entry) => entry.bucket === bucket && entry.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(cloneMeta);
    this.record("list", bucket, prefix, "ok");
    return items;
  }

  getOperations(): readonly ObjectStoreOperation[] {
    return this.operations.map((entry) => ({ ...entry }));
  }

  clear(): void {
    this.objects.clear();
    this.operations.length = 0;
    this.nextSequence = 1;
    this.behavior = "ok";
  }

  private storeInternal(input: PutObjectInput): StoredObjectMeta {
    const bodyCopy = Uint8Array.from(input.body);
    const sha256 = createHash("sha256").update(bodyCopy).digest("hex");
    const stored: StoredObject = {
      bucket: input.bucket,
      key: input.key,
      contentType: input.contentType,
      byteSize: bodyCopy.byteLength,
      sha256,
      metadata: { ...(input.metadata ?? {}) },
      createdAt: this.clock.toIsoString(),
      body: bodyCopy,
    };
    this.objects.set(this.composeId(input.bucket, input.key), stored);
    return stored;
  }

  private assertAvailable(op: ObjectStoreOperation["op"], bucket: string, key: string): void {
    if (this.behavior === "ok") return;
    const code: CommonError["code"] = this.behavior === "timeout" ? "timeout" : "unavailable";
    this.record(op, bucket, key, "error", code);
    throw new ObjectStoreError({
      code,
      message:
        code === "timeout"
          ? "Mock nesne deposu zaman aşımına uğradı."
          : "Mock nesne deposu kullanılamıyor.",
      retryable: true,
    });
  }

  private composeId(bucket: string, key: string): string {
    return `${bucket}\0${key}`;
  }

  private record(
    op: ObjectStoreOperation["op"],
    bucket: string,
    key: string,
    outcome: ObjectStoreOperation["outcome"],
    errorCode?: CommonError["code"],
  ): void {
    this.operations.push({
      sequence: this.nextSequence++,
      op,
      bucket,
      key,
      outcome,
      at: this.clock.toIsoString(),
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  }
}

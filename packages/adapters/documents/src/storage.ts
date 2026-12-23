import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export type StoredObject = { bucket: string; key: string };
export interface DocumentStoragePort {
  put(bytes: Uint8Array, checksum: string, contentType: string): Promise<StoredObject>;
  get(object: StoredObject): Promise<Uint8Array>;
  delete(object: StoredObject): Promise<void>;
}

export class LocalDocumentStorage implements DocumentStoragePort {
  private readonly root: string;
  constructor(directory: string) { this.root = resolve(directory); }
  async put(bytes: Uint8Array, _checksum: string, _contentType: string): Promise<StoredObject> {
    const key = randomUUID();
    const path = resolve(this.root, key.slice(0, 2), key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    return { bucket: "local", key };
  }
  async get(object: StoredObject): Promise<Uint8Array> {
    if (object.bucket !== "local" || !/^[0-9a-f-]{36}$/.test(object.key)) throw new Error("Storage object is unavailable.");
    return new Uint8Array(await readFile(resolve(this.root, object.key.slice(0, 2), object.key)));
  }
  async delete(object: StoredObject): Promise<void> {
    if (object.bucket !== "local" || !/^[0-9a-f-]{36}$/.test(object.key)) return;
    await rm(resolve(this.root, object.key.slice(0, 2), object.key), { force: true });
  }
}

export class S3DocumentStorage implements DocumentStoragePort {
  private readonly client: S3Client;
  constructor(private readonly bucketName: string, options: { endpoint?: string; region?: string; forcePathStyle?: boolean } = {}) {
    this.client = new S3Client({ ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }), region: options.region ?? "us-east-1", forcePathStyle: options.forcePathStyle ?? true });
  }
  async put(bytes: Uint8Array, checksum: string, contentType: string): Promise<StoredObject> {
    const key = randomUUID();
    await this.client.send(new PutObjectCommand({ Bucket: this.bucketName, Key: key, Body: bytes, ContentType: contentType, ChecksumSHA256: Buffer.from(checksum, "hex").toString("base64") }));
    return { bucket: this.bucketName, key };
  }
  async get(object: StoredObject): Promise<Uint8Array> {
    if (object.bucket !== this.bucketName) throw new Error("Storage object is unavailable.");
    const response = await this.client.send(new GetObjectCommand({ Bucket: object.bucket, Key: object.key }));
    if (!response.Body) throw new Error("Storage object is unavailable.");
    return new Uint8Array(await response.Body.transformToByteArray());
  }
  async delete(object: StoredObject): Promise<void> {
    if (object.bucket === this.bucketName) await this.client.send(new DeleteObjectCommand({ Bucket: object.bucket, Key: object.key }));
  }
}

export interface MalwareScannerPort { scan(bytes: Uint8Array, filename: string): Promise<"clean" | "infected">; }
export const createMockMalwareScanner = (): MalwareScannerPort => ({ async scan() { return "clean"; } });

export function detectDocumentType(bytes: Uint8Array, filename: string): "pdf" | "jpeg" | "png" | "docx" | "xlsx" {
  const name = filename.toLowerCase();
  const ext = name.slice(name.lastIndexOf("."));
  if (ext === ".doc" || ext === ".xls") throw new Error("legacy_format");
  if (ext === ".docm" || ext === ".xlsm") throw new Error("macro_detected");
  let detected: "pdf" | "jpeg" | "png" | "docx" | "xlsx" | null = null;
  if (Buffer.from(bytes.subarray(0, 5)).toString("ascii") === "%PDF-") detected = "pdf";
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) detected = "jpeg";
  else if (Buffer.from(bytes.subarray(0, 4)).toString("hex") === "89504e47") detected = "png";
  else if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) detected = ext === ".docx" ? "docx" : ext === ".xlsx" ? "xlsx" : null;
  const extType = ext === ".pdf" ? "pdf" : ext === ".jpg" || ext === ".jpeg" ? "jpeg" : ext === ".png" ? "png" : ext === ".docx" ? "docx" : ext === ".xlsx" ? "xlsx" : null;
  if (detected === null || detected !== extType) throw new Error("invalid_magic_bytes");
  return detected;
}

export function safeFileName(filename: string): string {
  const base = filename.replaceAll("\\", "/").split("/").at(-1) ?? "belge";
  const clean = base.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[^\p{L}\p{N}._ -]/gu, "_").trim().slice(0, 180);
  return clean || "belge";
}

export function mimeTypeFor(type: "pdf" | "jpeg" | "png" | "docx" | "xlsx"): string {
  return ({ pdf: "application/pdf", jpeg: "image/jpeg", png: "image/png", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } as const)[type];
}

export function createDocumentStorage(environment: NodeJS.ProcessEnv = process.env): DocumentStoragePort {
  const driver = environment.DOCUMENT_STORAGE_DRIVER ?? "local";
  if (driver === "local") {
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const configuredDirectory = environment.DOCUMENT_STORAGE_DIR ?? ".local-storage";
    return new LocalDocumentStorage(isAbsolute(configuredDirectory) ? configuredDirectory : resolve(root, configuredDirectory));
  }
  if (driver !== "s3") throw new Error("DOCUMENT_STORAGE_DRIVER yalnız local veya s3 olabilir.");
  const bucket = environment.DOCUMENT_S3_BUCKET;
  if (!bucket) throw new Error("DOCUMENT_S3_BUCKET zorunludur.");
  return new S3DocumentStorage(bucket, { ...(environment.DOCUMENT_S3_ENDPOINT ? { endpoint: environment.DOCUMENT_S3_ENDPOINT } : {}), region: environment.DOCUMENT_S3_REGION ?? "us-east-1", forcePathStyle: environment.DOCUMENT_S3_FORCE_PATH_STYLE !== "false" });
}

import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LocalDocumentStorage, createDocumentStorage, createMockMalwareScanner, detectDocumentType } from "./storage.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))); });

describe("document storage", () => {
  it("uses a non-filename opaque key and round-trips local bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "stajz-document-store-"));
    directories.push(root);
    const storage = new LocalDocumentStorage(root);
    const bytes = Buffer.from("synthetic-document-bytes");
    const object = await storage.put(bytes, "a".repeat(64), "application/octet-stream");
    expect(object.bucket).toBe("local");
    expect(object.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(object.key).not.toContain("synthetic");
    expect(Buffer.from(await storage.get(object))).toEqual(bytes);
    await storage.delete(object);
    await expect(storage.get(object)).rejects.toThrow();
  });

  it("resolves a configured relative directory against the repository root from any working directory", async () => {
    const originalDirectory = process.cwd();
    const temporaryWorkingDirectory = await mkdtemp(join(tmpdir(), "stajz-storage-cwd-"));
    const relativeStorageDirectory = `.storage-path-test-${process.pid}`;
    const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
    const expectedDirectory = resolve(repositoryRoot, relativeStorageDirectory);
    try {
      process.chdir(temporaryWorkingDirectory);
      const defaultStorage = createDocumentStorage({});
      const defaultObject = await defaultStorage.put(Buffer.from("default-root-storage"), "1".repeat(64), "text/plain");
      expect(await stat(join(repositoryRoot, ".local-storage", defaultObject.key.slice(0, 2), defaultObject.key))).toBeTruthy();
      await defaultStorage.delete(defaultObject);
      const storage = createDocumentStorage({ DOCUMENT_STORAGE_DIR: relativeStorageDirectory });
      const object = await storage.put(Buffer.from("root-relative-storage"), "0".repeat(64), "text/plain");
      expect(await stat(join(expectedDirectory, object.key.slice(0, 2), object.key))).toBeTruthy();
      expect(Buffer.from(await storage.get(object)).toString()).toBe("root-relative-storage");
      await storage.delete(object);
    } finally {
      process.chdir(originalDirectory);
      await Promise.all([rm(expectedDirectory, { recursive: true, force: true }), rm(temporaryWorkingDirectory, { recursive: true, force: true })]);
    }
  });

  it("rejects fake extensions, legacy formats and macro-enabled files", () => {
    const pdf = Buffer.from("%PDF-1.4\n%%EOF");
    expect(() => detectDocumentType(pdf, "photo.docx")).toThrow("invalid_magic_bytes");
    expect(() => detectDocumentType(pdf, "old.doc")).toThrow("legacy_format");
    expect(() => detectDocumentType(pdf, "macro.xlsm")).toThrow("macro_detected");
    expect(detectDocumentType(pdf, "ek1.pdf")).toBe("pdf");
  });

  it("keeps the development scanner explicit and clean", async () => {
    expect(await createMockMalwareScanner().scan(new Uint8Array([1, 2, 3]), "synthetic.bin")).toBe("clean");
  });
});

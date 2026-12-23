import type { FastifyRequest } from "fastify";
import { HttpFailure } from "./failure.js";

export type MultipartUpload = { fields: Record<string, string>; filename: string; mimeType: string; bytes: Uint8Array };
export async function readMultipartUpload(request: FastifyRequest, allowedFields: readonly string[]): Promise<MultipartUpload> {
  if (!request.isMultipart()) throw new HttpFailure(415, { code: "unsupported_file", message: "Multipart dosya yüklemesi gerekli.", retryable: false }, "UNSUPPORTED_MEDIA_TYPE");
  const fields: Record<string, string> = {};
  let file: MultipartUpload | undefined;
  try {
    for await (const part of request.parts()) {
      if (part.type === "file") {
        if (file || part.fieldname !== "file") throw new HttpFailure(400, { code: "invalid_input", message: "Dosya alanı geçersiz.", retryable: false }, "INVALID_INPUT");
        const bytes = await part.toBuffer();
        file = { fields, filename: part.filename, mimeType: part.mimetype, bytes };
        continue;
      }
      if (!allowedFields.includes(part.fieldname) || fields[part.fieldname] !== undefined || typeof part.value !== "string") throw new HttpFailure(400, { code: "invalid_input", message: "Form alanları geçersiz.", retryable: false }, "INVALID_INPUT");
      fields[part.fieldname] = part.value;
    }
  } catch (error) {
    if (error instanceof HttpFailure) throw error;
    const name = error instanceof Error ? error.name : "";
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
    const statusCode = typeof error === "object" && error !== null && "statusCode" in error ? Number((error as { statusCode?: unknown }).statusCode) : 0;
    if (name.includes("FileTooLarge") || code === "FST_REQ_FILE_TOO_LARGE" || statusCode === 413) throw new HttpFailure(413, { code: "file_too_large", message: "Dosya izin verilen boyutu aşıyor.", retryable: false }, "FILE_TOO_LARGE");
    throw new HttpFailure(400, { code: "invalid_input", message: "Dosya yüklemesi okunamadı.", retryable: false }, "INVALID_INPUT");
  }
  if (!file || file.bytes.byteLength === 0) throw new HttpFailure(422, { code: "invalid_input", message: "Boş dosya yüklenemez.", retryable: false }, "EMPTY_FILE");
  return { ...file, fields };
}

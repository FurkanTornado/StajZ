import type { CommonError } from "@stajz/contracts";

export type KnowledgeFailureStatus = 400 | 403 | 404 | 409 | 415 | 422;

export class KnowledgeFailure extends Error {
  constructor(
    readonly statusCode: KnowledgeFailureStatus,
    readonly internalError: CommonError,
    readonly publicCode?: string,
  ) {
    super(internalError.message);
    this.name = "KnowledgeFailure";
  }
}

export function badRequest(message: string, publicCode = "INVALID_INPUT"): KnowledgeFailure {
  return new KnowledgeFailure(400, { code: "invalid_input", message, retryable: false }, publicCode);
}

export function forbidden(message = "Bu işlem için yetkiniz yok.", publicCode = "FORBIDDEN"): KnowledgeFailure {
  return new KnowledgeFailure(403, { code: "forbidden", message, retryable: false }, publicCode);
}

export function notFound(message = "Kayıt bulunamadı.", publicCode = "NOT_FOUND"): KnowledgeFailure {
  return new KnowledgeFailure(404, { code: "not_found", message, retryable: false }, publicCode);
}

export function conflict(message: string, publicCode = "VERSION_CONFLICT"): KnowledgeFailure {
  return new KnowledgeFailure(409, { code: "conflict", message, retryable: false }, publicCode);
}

export function unsupportedMedia(message = "Dosya yükleme bu sürümde desteklenmiyor.", publicCode = "UNSUPPORTED_FILE"): KnowledgeFailure {
  return new KnowledgeFailure(415, { code: "unsupported_file", message, retryable: false }, publicCode);
}

export function unprocessable(message: string, publicCode = "RULE_VIOLATION"): KnowledgeFailure {
  return new KnowledgeFailure(422, { code: "invalid_input", message, retryable: false }, publicCode);
}

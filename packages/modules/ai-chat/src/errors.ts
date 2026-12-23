import type { CommonError } from "@stajz/contracts";

export class ChatDomainError extends Error {
  constructor(
    readonly statusCode: 400 | 401 | 403 | 404 | 409 | 503,
    readonly internalError: CommonError,
    readonly publicCode?: string,
  ) {
    super(internalError.message);
    this.name = "ChatDomainError";
  }
}

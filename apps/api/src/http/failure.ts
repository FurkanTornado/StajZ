import type { InternalError } from "@stajz/contracts";

export class HttpFailure extends Error {
  constructor(
    readonly statusCode: number,
    readonly internalError: InternalError,
    readonly publicCode?: string,
  ) {
    super(internalError.message);
    this.name = "HttpFailure";
  }
}

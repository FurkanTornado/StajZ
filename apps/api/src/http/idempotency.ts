import { createHash, randomUUID } from "node:crypto";
import { HttpFailure } from "./failure.js";

type SqlTransaction = { client: { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, any>[] }> } };

type Result<T> = { status: number; body: T };
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export function idempotencyKey(value: string | string[] | undefined): string {
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,200}$/.test(value))
    throw new HttpFailure(400, { code: "invalid_input", message: "İşlem anahtarı gerekli.", retryable: false }, "IDEMPOTENCY_KEY_REQUIRED");
  return value;
}
/** Kilit, iş kaydı ve yanıt aynı veritabanı transaction'ında tutulur. */
export async function withIdempotency<T>(
  tx: SqlTransaction, scope: { userId: string; endpoint: string; key: string },
  body: unknown, work: () => Promise<Result<T>>, now = new Date(),
): Promise<Result<T> & { replayed: boolean }> {
  const hash = createHash("sha256").update(canonical(body)).digest("hex");
  const lock = JSON.stringify([scope.userId, scope.endpoint, scope.key]);
  await tx.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lock]);
  const found = await tx.client.query(`SELECT request_hash,response_status,response_body,expires_at FROM idempotency_records
    WHERE scope_user_id=$1 AND endpoint_key=$2 AND idempotency_key=$3`, [scope.userId,scope.endpoint,scope.key]);
  const row = found.rows[0];
  if (row && row.expires_at > now) {
    if (row.request_hash !== hash) throw new HttpFailure(409, { code: "conflict", message: "İşlem anahtarı farklı bir istek için kullanıldı.", retryable: false }, "IDEMPOTENCY_KEY_REUSED");
    return { status: row.response_status, body: row.response_body as T, replayed: true };
  }
  if (row) await tx.client.query("DELETE FROM idempotency_records WHERE scope_user_id=$1 AND endpoint_key=$2 AND idempotency_key=$3", [scope.userId,scope.endpoint,scope.key]);
  const result = await work();
  const configured = Number(process.env.IDEMPOTENCY_TTL_SECONDS ?? 86400);
  const ttl = Number.isSafeInteger(configured) && configured > 0 ? configured : 86400;
  await tx.client.query(`INSERT INTO idempotency_records(id,scope_user_id,endpoint_key,idempotency_key,request_hash,response_status,response_body,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(),scope.userId,scope.endpoint,scope.key,hash,result.status,JSON.stringify(result.body),new Date(now.getTime()+ttl*1000)]);
  return { ...result, replayed: false };
}

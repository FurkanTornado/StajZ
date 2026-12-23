export type NotificationItem = { id:string; eventType:string; title:string; body:string; targetType:string; targetId:string; readAt:string|null; createdAt:string };
export type NotificationPage = { items:NotificationItem[]; unreadCount:number; nextCursor:string|null; hasMore:boolean };
export async function api<T>(path:string, token?:string|null, body?:unknown, method = "GET", key?:string): Promise<T> {
  const res = await fetch("/api/v1"+path,{ credentials:"include",cache:"no-store",method,
    headers:{ ...(token ? { "x-csrf-token":token } : {}), ...(body !== undefined ? { "content-type":"application/json" } : {}),
      ...(key ? { "idempotency-key":key } : {}) }, ...(body !== undefined ? { body:JSON.stringify(body) } : {}) });
  const data = await res.json() as T & { error?:{ message?:string; code?:string } };
  if (!res.ok) throw new ApiError(res.status,data.error?.code ?? "",data.error?.message ?? "İşlem tamamlanamadı.");
  return data;
}
export class ApiError extends Error { constructor(readonly status:number, readonly code:string, message:string) { super(message); } }
export function refreshNotifications() { window.dispatchEvent(new Event("notifications-changed")); }

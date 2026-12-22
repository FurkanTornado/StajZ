import type { SessionResponse } from "@stajz/contracts";

export type SessionFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function requestScenarioLogin(accountHandle: string, fetcher: SessionFetcher = fetch): Promise<SessionResponse> {
  const csrfResponse = await fetcher("/api/v1/auth/csrf", { credentials: "include", cache: "no-store" });
  if (!csrfResponse.ok) throw new Error(await readError(csrfResponse));
  const { csrfToken } = await csrfResponse.json() as { csrfToken: string };

  const response = await fetcher("/api/v1/auth/login", {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
    body: JSON.stringify({ accountHandle }),
  });
  if (!response.ok) throw new Error(await readError(response));
  return await response.json() as SessionResponse;
}

export async function requestLogout(csrfToken: string, fetcher: SessionFetcher = fetch): Promise<void> {
  const response = await fetcher("/api/v1/auth/logout", {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "x-csrf-token": csrfToken },
  });
  if (!response.ok && response.status !== 401) {
    throw new Error(await readError(response));
  }
}

async function readError(response: Response): Promise<string> {
  try {
    const payload = await response.json() as { error?: { message?: string } };
    return payload.error?.message ?? "İstek tamamlanamadı.";
  } catch {
    return "İstek tamamlanamadı.";
  }
}

import { describe, expect, it } from "vitest";
import { requestLogout, requestScenarioLogin } from "./session-client.js";

describe("session client logout", () => {
  it("keeps a failed logout visible so the user can retry", async () => {
    await expect(requestLogout("csrf", async () => new Response(null, { status: 403 }))).rejects.toThrow();
    await expect(requestLogout("csrf", async () => new Response(null, { status: 500 }))).rejects.toThrow();
  });

  it("treats an already closed session as a successful logout", async () => {
    await expect(requestLogout("csrf", async () => new Response(null, { status: 401 }))).resolves.toBeUndefined();
  });
});

describe("scenario login CSRF", () => {
  it("fetches a fresh CSRF token for each submission", async () => {
    const requests: Array<{ input: RequestInfo | URL; init: RequestInit | undefined }> = [];
    let tokenNumber = 0;
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ input, init });
      if (String(input) === "/api/v1/auth/csrf") {
        tokenNumber += 1;
        return new Response(JSON.stringify({ csrfToken: `fresh-token-${tokenNumber}` }), { status: 200 });
      }
      return new Response(JSON.stringify({ user: {}, csrfToken: "session-token" }), { status: 200 });
    };

    await requestScenarioLogin("student-a", fetcher);
    await requestScenarioLogin("student-a", fetcher);

    expect(requests.filter((request) => String(request.input) === "/api/v1/auth/csrf")).toHaveLength(2);
    const loginRequests = requests.filter((request) => String(request.input) === "/api/v1/auth/login");
    expect(loginRequests.map((request) => (request.init?.headers as Record<string, string>)["x-csrf-token"]))
      .toEqual(["fresh-token-1", "fresh-token-2"]);
  });
});

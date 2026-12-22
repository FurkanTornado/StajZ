import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AiPortError } from "@stajz/ai-core";
import { isAiExecution } from "@stajz/contracts";
import {
  createConfigurableMockAiPorts,
  createDeferred,
  FakeClock,
  InMemoryJobQueue,
  InMemoryObjectStore,
  installNetworkGuard,
  makeTaskProfile,
  MockMalwareScanner,
  NetworkAccessBlockedError,
  ObjectStoreError,
  SYNTHETIC_MALWARE_MARKER,
  TestDatabaseGuardError,
  TestDatabaseHelper,
  withNetworkGuard,
  type DatabaseCliCommand,
  type DatabaseCommandRunner,
  type NetworkGuardHandle,
} from "./index.js";

describe("network guard", () => {
  it("blocks outbound fetch, http, https, net, and dns calls", async () => {
    await withNetworkGuard(async (guard) => {
      expect(() => globalThis.fetch("https://example.test")).toThrow(NetworkAccessBlockedError);
      expect(() => http.get("http://example.test")).toThrow(NetworkAccessBlockedError);
      expect(() => https.get("https://example.test")).toThrow(NetworkAccessBlockedError);
      expect(() => net.connect({ host: "127.0.0.1", port: 80 })).toThrow(NetworkAccessBlockedError);
      expect(() => dns.lookup("example.test", () => {})).toThrow(NetworkAccessBlockedError);
      await expect(dns.promises.lookup("example.test")).rejects.toThrow(NetworkAccessBlockedError);

      const apis = guard.getAttempts().map((entry) => entry.api);
      expect(apis).toEqual(["fetch", "http.get", "https.get", "net.connect", "dns.lookup", "dns.lookup"]);
    });
  });
});

describe("mock infrastructure without network or real-time waiting", () => {
  let guard: NetworkGuardHandle;

  beforeEach(() => {
    guard = installNetworkGuard();
  });

  afterEach(() => {
    expect(guard.getAttempts()).toEqual([]);
    guard.restore();
  });

  it("advances FakeClock deterministically and runs scheduled tasks in order", async () => {
    const clock = new FakeClock("2026-07-09T09:00:00.000Z");
    const order: string[] = [];
    const cancel = clock.schedule(50, () => order.push("cancelled"));
    clock.schedule(100, () => order.push("b"));
    clock.schedule(25, () => order.push("a"));
    clock.schedule(100, () => order.push("c"));
    cancel();

    let slept = false;
    const sleepPromise = clock.sleep(75).then(() => {
      slept = true;
    });

    clock.advanceBy(50);
    await Promise.resolve();
    expect(order).toEqual(["a"]);
    expect(slept).toBe(false);

    clock.advanceBy(50);
    await sleepPromise;
    expect(slept).toBe(true);
    expect(order).toEqual(["a", "b", "c"]);
    expect(clock.toIsoString()).toBe("2026-07-09T09:00:00.100Z");
    expect(() => clock.advanceBy(-1)).toThrow(RangeError);
  });

  it("supports scenario selection, virtual delay, timeout, error, uncertainty, and call logs", async () => {
    const clock = new FakeClock("2026-07-09T09:00:00.000Z");
    const controller = createConfigurableMockAiPorts({
      clock,
      delayMs: 120,
      scenarios: [
        {
          id: "fx-chat-01",
          chat: (_request, _profile, execution) => ({
            status: "pass",
            execution,
            text: "Zorunlu yaz stajı 20 iş günüdür.",
            sourceIds: ["KN-1"],
          }),
        },
        {
          id: "fx-chat-02",
          chat: (_request, _profile, execution) => ({
            status: "uncertain",
            execution,
            sourceIds: [],
          }),
        },
      ],
      scenarioId: "fx-chat-01",
    });

    const chatProfile = makeTaskProfile("chat");
    const grounded = await controller.ports.chat.complete({ prompt: "Yaz stajı kaç iş günü?" }, chatProfile);
    expect(grounded.status).toBe("pass");
    expect(grounded.sourceIds).toEqual(["KN-1"]);
    expect(isAiExecution(grounded.execution) && grounded.execution.isMock).toBe(true);
    expect(clock.toIsoString()).toBe("2026-07-09T09:00:00.120Z");

    controller.selectScenario("fx-chat-02");
    const uncertain = await controller.ports.chat.complete({ prompt: "Öğle yemeği var mı?" }, chatProfile);
    expect(uncertain.status).toBe("uncertain");
    expect(uncertain.sourceIds).toEqual([]);

    controller.setDelay(6000, "chat");
    await expect(controller.ports.chat.complete({ prompt: "Zaman aşımı" }, chatProfile)).rejects.toMatchObject({
      error: { code: "timeout", retryable: true },
    });

    controller.setDelay(10, "chat");
    controller.setBehavior("technical_error", "chat");
    await expect(controller.ports.chat.complete({ prompt: "Hata" }, chatProfile)).rejects.toBeInstanceOf(AiPortError);

    expect(() => controller.selectScenario("non-existent")).toThrow(RangeError);

    const calls = controller.getCallsFor("chat");
    expect(calls).toHaveLength(4);
    expect(calls.map((c) => c.outcome)).toEqual(["success", "uncertain", "timeout", "technical_error"]);
    expect(calls.every((c) => c.execution.mode === "mock" && c.execution.isMock)).toBe(true);
    expect(calls[0]?.simulatedDelayMs).toBe(120);
    expect(calls[2]?.simulatedDelayMs).toBe(chatProfile.timeoutMs);
  });

  it("supports waitForClock virtual latency and custom error codes without real timers", async () => {
    const clock = new FakeClock("2026-07-09T09:00:00.000Z");
    const controller = createConfigurableMockAiPorts({
      clock,
      delayMs: 250,
      waitForClock: true,
      perPort: {
        vision: { behavior: "technical_error", errorCode: "rate_limited", retryable: true },
      },
    });

    const pending = controller.ports.extraction.extract(
      { text: "synthetic", schemaId: "ek1-v1" },
      makeTaskProfile("structured_extraction"),
    );
    expect(controller.getCalls()).toHaveLength(0);
    clock.advanceBy(250);
    const extracted = await pending;
    expect(extracted.status).toBe("pass");
    expect(extracted.execution.isMock).toBe(true);

    const visionPending = controller.ports.vision.review(
      { document: { id: "doc-1", version: 1 }, page: 1, instruction: "check" },
      makeTaskProfile("vision_review"),
    );
    clock.advanceBy(250);
    await expect(visionPending).rejects.toMatchObject({
      error: { code: "rate_limited", retryable: true },
    });
    expect(controller.getCallsFor("vision")[0]?.errorCode).toBe("rate_limited");
  });

  it("refuses mock scenario outputs that drop or spoof AiExecution", async () => {
    const controller = createConfigurableMockAiPorts({
      scenarios: [
        {
          id: "spoof-attempt",
          chat: () => ({
            status: "pass",
            execution: {
              mode: "hosted",
              isMock: false,
              providerId: "fake-hosted",
              modelId: "fake-model",
              modelVersion: "1",
              taskProfileId: "chat",
              taskProfileVersion: "1",
            },
            sourceIds: [],
          }),
        },
      ],
      scenarioId: "spoof-attempt",
    });

    await expect(
      controller.ports.chat.complete({ prompt: "test" }, makeTaskProfile("chat")),
    ).rejects.toThrow(/mode: 'mock'/);
  });

  it("supports FX-SYS-05 partial technical error across ports", async () => {
    const controller = createConfigurableMockAiPorts({
      perPort: {
        extraction: { behavior: "success" },
        vision: { behavior: "technical_error", errorCode: "unavailable" },
      },
    });
    const extracted = await controller.ports.extraction.extract(
      { text: "studentNumber=202313709999", schemaId: "ek1-v1" },
      makeTaskProfile("structured_extraction"),
    );
    expect(extracted.status).toBe("pass");
    await expect(
      controller.ports.vision.review(
        { document: { id: "doc-1", version: 1 }, page: 1, instruction: "stamp" },
        makeTaskProfile("vision_review"),
      ),
    ).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  it("stores immutable copies in InMemoryObjectStore and enforces failure and key checks", async () => {
    const clock = new FakeClock("2026-07-09T09:00:00.000Z");
    const store = new InMemoryObjectStore(clock);
    const inputBytes = new TextEncoder().encode("sentetik belge");

    const meta = await store.putIfAbsent({
      bucket: "stajz-synthetic",
      key: "dept-bm/app-1/v1",
      body: inputBytes,
      contentType: "text/plain",
      metadata: { fixtureId: "FX-TEMEL" },
    });
    inputBytes[0] = 0;

    const fetched = await store.get("stajz-synthetic", "dept-bm/app-1/v1");
    expect(new TextDecoder().decode(fetched!.body)).toBe("sentetik belge");
    expect(fetched!.sha256).toBe(meta.sha256);

    await expect(
      store.putIfAbsent({
        bucket: "stajz-synthetic",
        key: "dept-bm/app-1/v1",
        body: new TextEncoder().encode("overwrite"),
        contentType: "text/plain",
      }),
    ).rejects.toMatchObject({ error: { code: "conflict" } });

    await expect(
      store.put({
        bucket: "stajz-synthetic",
        key: "../escape",
        body: new Uint8Array([1]),
        contentType: "application/octet-stream",
      }),
    ).rejects.toBeInstanceOf(ObjectStoreError);

    expect((await store.list("stajz-synthetic", "dept-bm/")).map((item) => item.key)).toEqual(["dept-bm/app-1/v1"]);
    expect(await store.head("stajz-synthetic", "missing")).toBeNull();

    store.setBehavior("unavailable");
    await expect(store.get("stajz-synthetic", "dept-bm/app-1/v1")).rejects.toMatchObject({
      error: { code: "unavailable", retryable: true },
    });

    store.setBehavior("timeout");
    await expect(store.get("stajz-synthetic", "dept-bm/app-1/v1")).rejects.toMatchObject({
      error: { code: "timeout", retryable: true },
    });

    store.setBehavior("ok");
    expect(await store.delete("stajz-synthetic", "dept-bm/app-1/v1")).toBe(true);
    expect(await store.delete("stajz-synthetic", "dept-bm/app-1/v1")).toBe(false);
  });

  it("enforces idempotency, retry backoff, and cancellation in InMemoryJobQueue", async () => {
    const clock = new FakeClock("2026-07-09T09:00:00.000Z");
    const queue = new InMemoryJobQueue({ clock, baseRetryDelayMs: 100 });

    const first = queue.enqueue({ jobType: "DOC_ANALYSIS", idempotencyKey: "k-1", payload: { v: 1 }, maxAttempts: 2 });
    const duplicate = queue.enqueue({ jobType: "DOC_ANALYSIS", idempotencyKey: "k-1", payload: { v: 1 }, maxAttempts: 2 });
    expect(first.reused).toBe(false);
    expect(duplicate.reused).toBe(true);
    expect(duplicate.job.id).toBe(first.job.id);

    let attempts = 0;
    queue.registerHandler("DOC_ANALYSIS", () => {
      attempts += 1;
      if (attempts === 1) {
        throw new AiPortError({ code: "timeout", message: "geçici", retryable: true });
      }
      return { ok: true };
    });

    const afterFirstTry = await queue.runNext("DOC_ANALYSIS");
    expect(afterFirstTry?.status).toBe("queued");
    expect(afterFirstTry?.attempts).toBe(1);
    expect(await queue.runNext("DOC_ANALYSIS")).toBeNull();

    clock.advanceBy(100);
    const afterSecondTry = await queue.runNext("DOC_ANALYSIS");
    expect(afterSecondTry?.status).toBe("completed");
    expect(afterSecondTry?.attempts).toBe(2);
    expect(queue.cancel(first.job.id)).toBe(false);

    const toCancel = queue.enqueue({ jobType: "DOC_ANALYSIS", idempotencyKey: "k-2", payload: { v: 2 } });
    expect(queue.cancel(toCancel.job.id)).toBe(true);
    expect(queue.getJob(toCancel.job.id)?.status).toBe("cancelled");

    const permanentFail = queue.enqueue({ jobType: "NO_HANDLER", idempotencyKey: "k-3", payload: {} });
    const failed = await queue.runNext("NO_HANDLER");
    expect(failed?.id).toBe(permanentFail.job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.error?.code).toBe("unavailable");
  });

  it("simulates clean, infected, hash-flagged, error, and timeout malware scans", async () => {
    const clock = new FakeClock("2026-07-09T09:00:00.000Z");
    const scanner = new MockMalwareScanner({ clock });

    const clean = await scanner.scan({
      fileName: "clean.pdf",
      mimeType: "application/pdf",
      content: new TextEncoder().encode("safe synthetic bytes"),
    });
    expect(clean.status).toBe("clean");
    expect(clean.isMock).toBe(true);

    const markerHit = await scanner.scan({
      fileName: "bad.pdf",
      mimeType: "application/pdf",
      content: new TextEncoder().encode(`prefix ${SYNTHETIC_MALWARE_MARKER} suffix`),
    });
    expect(markerHit.status).toBe("infected");
    expect(markerHit.signature).toBe("synthetic.marker-detected");

    scanner.flagSha256(clean.sha256, "synthetic.known-bad");
    const flagged = await scanner.scan({
      fileName: "flagged.pdf",
      mimeType: "application/pdf",
      content: new TextEncoder().encode("safe synthetic bytes"),
    });
    expect(flagged.status).toBe("infected");
    expect(flagged.signature).toBe("synthetic.known-bad");

    scanner.setBehavior("error");
    const err = await scanner.scan({
      fileName: "err.pdf",
      mimeType: "application/pdf",
      content: new Uint8Array([1, 2]),
    });
    expect(err.status).toBe("error");
    expect(err.error?.code).toBe("unavailable");

    scanner.setBehavior("timeout");
    const timeout = await scanner.scan({
      fileName: "timeout.pdf",
      mimeType: "application/pdf",
      content: new Uint8Array([1, 2]),
    });
    expect(timeout.status).toBe("error");
    expect(timeout.error?.code).toBe("timeout");
    expect(scanner.getCalls()).toHaveLength(5);
  });

  it("supports deferred overlap helpers without real-time waiting", async () => {
    const deferred = createDeferred<string>();
    expect(deferred.isSettled()).toBe(false);
    deferred.resolve("ok");
    expect(deferred.isSettled()).toBe(true);
    expect(await deferred.promise).toBe("ok");
  });

  it("guards TestDatabaseHelper so only self-created stajz_test_ databases can be queried or dropped", async () => {
    const calls: { command: DatabaseCliCommand; args: readonly string[] }[] = [];
    let failNextCreate = false;
    const fakeRunner: DatabaseCommandRunner = {
      async run(command, args) {
        calls.push({ command, args });
        if (command === "createdb" && failNextCreate) {
          throw new Error("database already exists");
        }
        return { stdout: "ok\n", stderr: "" };
      },
    };

    const helper = new TestDatabaseHelper({ host: "127.0.0.1", port: 5432, runner: fakeRunner });

    await expect(helper.create("")).rejects.toBeInstanceOf(TestDatabaseGuardError);
    await expect(helper.create("UPPER")).rejects.toBeInstanceOf(TestDatabaseGuardError);
    await expect(helper.create("bad;drop")).rejects.toBeInstanceOf(TestDatabaseGuardError);
    await expect(helper.create("a".repeat(55))).rejects.toBeInstanceOf(TestDatabaseGuardError);
    await expect(helper.drop("postgres")).rejects.toBeInstanceOf(TestDatabaseGuardError);
    await expect(helper.drop("stajz_test_not_mine")).rejects.toBeInstanceOf(TestDatabaseGuardError);
    expect(calls).toHaveLength(0);

    failNextCreate = true;
    await expect(helper.create("preexisting")).rejects.toThrow("already exists");
    expect(helper.getCreatedDatabases()).toEqual([]);
    await expect(helper.drop("stajz_test_preexisting")).rejects.toBeInstanceOf(TestDatabaseGuardError);

    failNextCreate = false;
    const db = await helper.create("unit_one");
    expect(db.name).toBe("stajz_test_unit_one");
    expect(helper.getCreatedDatabases()).toEqual(["stajz_test_unit_one"]);
    await expect(helper.create("unit_one")).rejects.toBeInstanceOf(TestDatabaseGuardError);

    await db.query("SELECT 1");
    await db.drop();
    expect(helper.getCreatedDatabases()).toEqual([]);
    await expect(db.drop()).rejects.toBeInstanceOf(TestDatabaseGuardError);
    expect(calls.map((c) => c.command)).toEqual(["createdb", "createdb", "psql", "dropdb"]);
  });
});

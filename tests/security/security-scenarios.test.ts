import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  TEST_DATABASE_URL,
  buildPdfMultipart,
  createDraft,
  createScenarioHarness,
  headers,
  login,
  parseSse,
} from "../integration/scenario-support.js";

if (!TEST_DATABASE_URL) console.warn("[NOT_RUN] AC-06-S1 requires TEST_DATABASE_URL and a migrated stajz_test_ database.");

const postgresSuite = describe.skipIf(!TEST_DATABASE_URL);

postgresSuite("security acceptance scenarios (real PostgreSQL and registered API routes)", () => {
  it("[AC-06-S1] denies every registered foreign application/document/job/chat/notification route without leaking data", async () => {
    const harness = await createScenarioHarness();
    const { app, database, registeredRoutes } = harness;
    try {
      const studentA = await login(app, "student-a");
      const studentB = await login(app, "student-b");
      const commissionA = await login(app, "commission-a");
      const admin = await login(app, "demo-admin");
      const marker = `PRIVATE-B-${randomUUID()}`;
      const applicationId = await createDraft(app, studentB, marker);
      const uploaded = await import("../integration/scenario-support.js").then(({ uploadDocument }) =>
        uploadDocument(app, studentB, applicationId, marker));

      const threadResponse = await app.inject({
        method: "POST",
        url: "/api/v1/chat/threads",
        headers: headers(studentB, randomUUID()),
        payload: { title: marker },
      });
      expect(threadResponse.statusCode).toBe(201);
      const threadId = threadResponse.json().threadId as string;
      const messageResponse = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: headers(studentB, randomUUID()),
        payload: { content: "Başvurum ne durumda?" },
      });
      expect(messageResponse.statusCode).toBe(200);
      const assistantMessageId = parseSse(messageResponse.body)
        .find((event) => event.event === "meta")?.data.messageId as string;
      expect(assistantMessageId).toMatch(/^[0-9a-f-]{36}$/i);

      const event = await database.pool.query(
        "SELECT id FROM application_status_events WHERE application_id=$1 AND transition_id='T00' LIMIT 1",
        [applicationId],
      );
      const notificationId = randomUUID();
      await database.pool.query(
        `INSERT INTO notifications(id,recipient_user_id,status_event_id,event_type,title,body,target_id)
         VALUES($1,$2,$3,'T00',$4,$5,$6)`,
        [notificationId, studentB.userId, event.rows[0]?.id, marker, marker, applicationId],
      );
      const sensitiveValues = [
        marker,
        studentB.userId,
        applicationId,
        uploaded.documentId,
        uploaded.versionId,
        uploaded.analysisJobId,
        threadId,
        assistantMessageId,
        notificationId,
      ];

      const noLeak = (response: { body: string; headers: Record<string, unknown> }) => {
        for (const sensitive of sensitiveValues) expect(response.body).not.toContain(sensitive);
        for (const value of Object.values(response.headers)) {
          if (typeof value === "string") {
            for (const sensitive of sensitiveValues) expect(value).not.toContain(sensitive);
          }
        }
      };

      // One row per protected route: the registered pattern is also what builds the request, so a
      // route cannot be listed as covered without being called.
      type Actor = "anonymous" | "studentA" | "commissionA" | "admin";
      type ProtectedRoute = {
        route: `${"GET" | "POST" | "PATCH" | "PUT"} /api/v1/${string}`;
        params: Record<string, string>;
        actors: readonly [Actor, ...Actor[]];
        body?: object;
        multipart?: ReturnType<typeof buildPdfMultipart>;
      };
      const ownership = (
        route: ProtectedRoute["route"],
        params: Record<string, string>,
        body?: object,
        actors: ProtectedRoute["actors"] = ["studentA", "commissionA", "admin"],
      ) => ({ route, params, actors, ...(body === undefined ? {} : { body }), allowed: [403, 404] });
      const management = (route: ProtectedRoute["route"], params: Record<string, string>, body?: object) =>
        ({ route, params, actors: ["anonymous", "studentA"] as const, ...(body === undefined ? {} : { body }), allowed: [401, 403] });

      const application = { applicationId };
      const version = { versionId: uploaded.versionId };
      const thread = { threadId };
      const calendar = { departmentId: "00000000-0000-4000-8000-000000000611", termId: "00000000-0000-4000-8000-000000000701" };
      const commission = ["commissionA"] as const;
      const protectedRoutes: Array<ProtectedRoute & { allowed: number[] }> = [
        ownership("GET /api/v1/applications/:applicationId", application),
        ownership("GET /api/v1/applications/:applicationId/events", application),
        ownership("PATCH /api/v1/applications/:applicationId", application, { expectedVersion: 1, companyDraft: { name: marker } }),
        ownership("POST /api/v1/applications/:applicationId/submit", application, { expectedVersion: 1, acknowledgeAiWarnings: true }),
        ownership("POST /api/v1/applications/:applicationId/cancel", application, { expectedVersion: 1, reason: marker }),
        { ...ownership("POST /api/v1/applications/:applicationId/documents", application, undefined, ["studentA", "admin"]),
          multipart: buildPdfMultipart(marker) },
        ownership("GET /api/v1/applications/:applicationId/documents", application),
        ownership("GET /api/v1/applications/:applicationId/findings", application),
        ownership("GET /api/v1/documents/:documentId/versions", { documentId: uploaded.documentId }),
        ownership("GET /api/v1/document-versions/:versionId/download", version),
        ownership("GET /api/v1/document-versions/:versionId/preview-content", version),
        ownership("GET /api/v1/document-versions/:versionId/findings", version),
        ownership("POST /api/v1/document-versions/:versionId/analysis-jobs", version, { forceRerun: true, reason: "retry_after_error" }),
        ownership("GET /api/v1/analysis-jobs/:jobId", { jobId: uploaded.analysisJobId }),
        ownership("GET /api/v1/chat/threads/:threadId/messages", thread),
        ownership("POST /api/v1/chat/threads/:threadId/messages", thread, { content: `studentId=${studentB.userId} ${marker}` }),
        ownership("POST /api/v1/chat/messages/:messageId/feedback", { messageId: assistantMessageId }, { reason: "wrong", note: marker }),
        ownership("PATCH /api/v1/notifications/:notificationId/read", { notificationId }, {}),
        ownership("GET /api/v1/commission/applications/:applicationId/decisions", application, undefined, ["commissionA", "admin"]),
        ownership("POST /api/v1/commission/applications/:applicationId/request-revision", application,
          { expectedVersion: 1, expectedDocumentVersions: [], reason: marker, internalNote: marker, items: [{ note: marker }] }, commission),
        ownership("POST /api/v1/commission/applications/:applicationId/decision", application,
          { expectedVersion: 1, expectedDocumentVersions: [], decision: "approve", reason: marker }, commission),
        ownership("POST /api/v1/commission/applications/:applicationId/cancel", application, { expectedVersion: 1, reason: marker }, commission),
        management("PATCH /api/v1/admin/users/:userId/roles", { userId: studentB.userId },
          { roles: ["student"], assignedDepartmentIds: [], expectedVersion: 1 }),
        management("PATCH /api/v1/admin/settings/:settingKey", { settingKey: "knowledge.default_page_size" },
          { valueJson: 50, expectedVersion: 1 }),
        management("PATCH /api/v1/admin/knowledge/documents/:knowledgeDocId/versions/:versionId",
          { knowledgeDocId: randomUUID(), versionId: randomUUID() }, { status: "draft", expectedVersion: 1 }),
        management("GET /api/v1/admin/knowledge/calendar/:departmentId/:termId", calendar),
        management("PUT /api/v1/admin/knowledge/calendar/:departmentId/:termId", calendar, { items: [] }),
        management("POST /api/v1/admin/rule-profiles/:ruleSetVersionId/activate", { ruleSetVersionId: randomUUID() }, { expectedVersion: 1 }),
        management("PATCH /api/v1/knowledge/faq-corrections/:correctionId", { correctionId: randomUUID() },
          { expectedVersion: 1, correctedAnswer: "sentetik" }),
        management("POST /api/v1/knowledge/faq-corrections/feedback-queue/:feedbackId/resolve", { feedbackId: randomUUID() },
          { questionNormalized: "sentetik", correctedAnswer: "sentetik", piiScrubbed: true }),
      ];
      // Published knowledge is intentionally public for student and commission guidance.
      const publicRoutes = [
        "GET /api/v1/knowledge/documents/:knowledgeDocId", "GET /api/v1/knowledge/documents/:knowledgeDocId/versions/:versionId/download",
      ];
      const registeredParameterized = registeredRoutes
        .filter((route) => route.method !== "HEAD" && route.url.includes(":"))
        .map((route) => `${route.method} ${route.url}`).sort();
      expect(registeredParameterized).toEqual([...protectedRoutes.map((entry) => entry.route), ...publicRoutes].sort());

      const sessions = { anonymous: undefined, studentA, commissionA, admin };
      for (const { route, params, actors, body, multipart, allowed } of protectedRoutes) {
        const [method, pattern] = route.split(" ") as ["GET" | "POST" | "PATCH" | "PUT", string];
        const url = pattern.replace(/:(\w+)/g, (_, name: string) => {
          const value = params[name];
          if (value === undefined) throw new Error(`${route}: missing parameter ${name}`);
          return value;
        });
        for (const actor of actors) {
          const session = sessions[actor];
          const payload = multipart?.payload ?? body;
          const response = await app.inject({
            method,
            url,
            headers: {
              ...(session === undefined ? {} : method === "GET" ? { cookie: session.cookie } : headers(session, randomUUID())),
              ...(multipart === undefined ? {} : { "content-type": `multipart/form-data; boundary=${multipart.boundary}` }),
            },
            ...(payload === undefined ? {} : { payload }),
          });
          expect(allowed, `${actor} ${route} -> ${response.statusCode}`).toContain(response.statusCode);
          noLeak(response);
        }
      }

      const studentList = await app.inject({ method: "GET", url: "/api/v1/applications", headers: { cookie: studentA.cookie } });
      expect(studentList.statusCode).toBe(200);
      expect(studentList.body).not.toContain(applicationId);
      expect(studentList.body).not.toContain(marker);
      const chatList = await app.inject({ method: "GET", url: "/api/v1/chat/threads", headers: { cookie: studentA.cookie } });
      expect(chatList.statusCode).toBe(200);
      expect(chatList.body).not.toContain(threadId);
      expect(chatList.body).not.toContain(marker);
      const notificationList = await app.inject({ method: "GET", url: "/api/v1/notifications", headers: { cookie: studentA.cookie } });
      expect(notificationList.statusCode).toBe(200);
      expect(notificationList.body).not.toContain(notificationId);
      expect(notificationList.body).not.toContain(marker);
      for (const actor of [commissionA, admin]) {
        const inbox = await app.inject({ method: "GET", url: "/api/v1/notifications", headers: { cookie: actor.cookie } });
        expect(inbox.statusCode).toBe(200);
        expect(inbox.body).not.toContain(notificationId);
        expect(inbox.body).not.toContain(marker);
      }
    } finally {
      await harness.close();
    }
  }, 45_000);
});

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

      const routeKey = (method: string, url: string) => `${method} ${url}`;
      const registeredParameterized = registeredRoutes
        .filter((route) => route.method !== "HEAD" && route.url.includes(":"))
        .map((route) => routeKey(route.method, route.url)).sort();
      const ownershipKeys = [
        "GET /api/v1/applications/:applicationId", "PATCH /api/v1/applications/:applicationId",
        "POST /api/v1/applications/:applicationId/cancel", "POST /api/v1/applications/:applicationId/documents",
        "GET /api/v1/applications/:applicationId/documents", "GET /api/v1/applications/:applicationId/events",
        "GET /api/v1/applications/:applicationId/findings", "POST /api/v1/applications/:applicationId/submit",
        "POST /api/v1/chat/messages/:messageId/feedback", "GET /api/v1/chat/threads/:threadId/messages",
        "POST /api/v1/chat/threads/:threadId/messages", "POST /api/v1/commission/applications/:applicationId/cancel",
        "POST /api/v1/commission/applications/:applicationId/decision", "GET /api/v1/commission/applications/:applicationId/decisions",
        "POST /api/v1/commission/applications/:applicationId/request-revision", "GET /api/v1/document-versions/:versionId/download",
        "GET /api/v1/document-versions/:versionId/findings", "POST /api/v1/document-versions/:versionId/analysis-jobs",
        "GET /api/v1/document-versions/:versionId/preview-content", "GET /api/v1/documents/:documentId/versions",
        "GET /api/v1/analysis-jobs/:jobId", "PATCH /api/v1/notifications/:notificationId/read",
      ].sort();
      const adminKeys = [
        "PATCH /api/v1/admin/users/:userId/roles", "PATCH /api/v1/admin/settings/:settingKey",
        "PATCH /api/v1/admin/knowledge/documents/:knowledgeDocId/versions/:versionId",
        "PUT /api/v1/admin/knowledge/calendar/:departmentId/:termId", "GET /api/v1/admin/knowledge/calendar/:departmentId/:termId",
        "POST /api/v1/admin/rule-profiles/:ruleSetVersionId/activate", "PATCH /api/v1/knowledge/faq-corrections/:correctionId",
        "POST /api/v1/knowledge/faq-corrections/feedback-queue/:feedbackId/resolve",
      ].sort();
      // Published knowledge is intentionally public for student and commission guidance.
      const publicKeys = [
        "GET /api/v1/knowledge/documents/:knowledgeDocId", "GET /api/v1/knowledge/documents/:knowledgeDocId/versions/:versionId/download",
      ].sort();
      const classified = [...ownershipKeys, ...adminKeys, ...publicKeys].sort();
      expect(registeredParameterized).toEqual(classified);
      const registered = registeredParameterized.filter((key) => ownershipKeys.includes(key))
        .sort();
      const expectedRegistered = ownershipKeys;
      expect(registered).toEqual(expectedRegistered);

      const noLeak = (response: { statusCode: number; body: string; headers: Record<string, unknown> }) => {
        expect([403, 404]).toContain(response.statusCode);
        for (const sensitive of sensitiveValues) expect(response.body).not.toContain(sensitive);
        for (const value of Object.values(response.headers)) {
          if (typeof value === "string") {
            for (const sensitive of sensitiveValues) expect(value).not.toContain(sensitive);
          }
        }
      };
      const idempotent = (session: typeof studentA) => headers(session, randomUUID());
      const restrictedCases: Array<{ method: string; path: string; body?: object }> = [
        { method: "PATCH", path: `/admin/users/${studentB.userId}/roles`, body: { roles: ["student"], assignedDepartmentIds: [], expectedVersion: 1 } },
        { method: "PATCH", path: "/admin/settings/knowledge.default_page_size", body: { valueJson: 50, expectedVersion: 1 } },
        { method: "PATCH", path: `/admin/knowledge/documents/${randomUUID()}/versions/${randomUUID()}`, body: { status: "draft", expectedVersion: 1 } },
        { method: "GET", path: `/admin/knowledge/calendar/${"00000000-0000-4000-8000-000000000611"}/${"00000000-0000-4000-8000-000000000701"}` },
        { method: "PUT", path: `/admin/knowledge/calendar/${"00000000-0000-4000-8000-000000000611"}/${"00000000-0000-4000-8000-000000000701"}`, body: { items: [] } },
        { method: "POST", path: `/admin/rule-profiles/${randomUUID()}/activate`, body: { expectedVersion: 1 } },
        { method: "PATCH", path: `/knowledge/faq-corrections/${randomUUID()}`, body: { expectedVersion: 1, correctedAnswer: "sentetik" } },
        { method: "POST", path: `/knowledge/faq-corrections/feedback-queue/${randomUUID()}/resolve`, body: { questionNormalized: "sentetik", correctedAnswer: "sentetik", piiScrubbed: true } },
      ];
      for (const route of restrictedCases) {
        for (const actor of [undefined, studentA]) {
          const response = await app.inject({ method: route.method, url: `/api/v1${route.path}`,
            ...(actor ? { headers: route.method === "GET" ? { cookie: actor.cookie } : idempotent(actor) } : {}),
            ...(route.body === undefined ? {} : { payload: route.body }) });
          expect([401, 403]).toContain(response.statusCode);
          for (const sensitive of sensitiveValues) expect(response.body).not.toContain(sensitive);
        }
      }
      const studentRoutes = [
        ["GET", `/applications/${applicationId}`],
        ["GET", `/applications/${applicationId}/events`],
        ["PATCH", `/applications/${applicationId}`, { expectedVersion: 1, companyDraft: { name: marker } }],
        ["POST", `/applications/${applicationId}/submit`, { expectedVersion: 1, acknowledgeAiWarnings: true }],
        ["POST", `/applications/${applicationId}/cancel`, { expectedVersion: 1, reason: marker }],
        ["GET", `/applications/${applicationId}/documents`],
        ["GET", `/applications/${applicationId}/findings`],
        ["GET", `/documents/${uploaded.documentId}/versions`],
        ["GET", `/document-versions/${uploaded.versionId}/download`],
        ["GET", `/document-versions/${uploaded.versionId}/preview-content`],
        ["GET", `/document-versions/${uploaded.versionId}/findings`],
        ["POST", `/document-versions/${uploaded.versionId}/analysis-jobs`, { forceRerun: true, reason: "retry_after_error" }],
        ["GET", `/analysis-jobs/${uploaded.analysisJobId}`],
        ["GET", `/chat/threads/${threadId}/messages`],
        ["POST", `/chat/threads/${threadId}/messages`, { content: `studentId=${studentB.userId} ${marker}` }],
        ["POST", `/chat/messages/${assistantMessageId}/feedback`, { reason: "wrong", note: marker }],
        ["PATCH", `/notifications/${notificationId}/read`, {}],
      ] as const;
      for (const [method, path, body] of studentRoutes) {
        const response = await app.inject({
          method,
          url: `/api/v1${path}`,
          headers: method === "GET" ? { cookie: studentA.cookie } : idempotent(studentA),
          ...(body === undefined ? {} : { payload: body }),
        });
        noLeak(response);
      }
      for (const actor of [commissionA, admin]) {
        for (const [method, path, body] of studentRoutes) {
          const response = await app.inject({
            method,
            url: `/api/v1${path}`,
            headers: method === "GET" ? { cookie: actor.cookie } : headers(actor, randomUUID()),
            ...(body === undefined ? {} : { payload: body }),
          });
          noLeak(response);
        }
      }

      const foreignUpload = buildPdfMultipart(marker);
      const uploadAttempt = await app.inject({
        method: "POST",
        url: `/api/v1/applications/${applicationId}/documents`,
        headers: {
          ...headers(studentA, randomUUID()),
          "content-type": `multipart/form-data; boundary=${foreignUpload.boundary}`,
        },
        payload: foreignUpload.payload,
      });
      noLeak(uploadAttempt);
      const adminUploadAttempt = await app.inject({
        method: "POST",
        url: `/api/v1/applications/${applicationId}/documents`,
        headers: {
          ...headers(admin, randomUUID()),
          "content-type": `multipart/form-data; boundary=${foreignUpload.boundary}`,
        },
        payload: foreignUpload.payload,
      });
      noLeak(adminUploadAttempt);

      const commissionBodies = [
        ["GET", "decisions", undefined],
        ["POST", "request-revision", { expectedVersion: 1, expectedDocumentVersions: [], reason: marker, internalNote: marker, items: [{ note: marker }] }],
        ["POST", "decision", { expectedVersion: 1, expectedDocumentVersions: [], decision: "approve", reason: marker }],
        ["POST", "cancel", { expectedVersion: 1, reason: marker }],
      ] as const;
      for (const [method, suffix, body] of commissionBodies) {
        const response = await app.inject({
          method,
          url: `/api/v1/commission/applications/${applicationId}/${suffix}`,
          headers: method === "GET" ? { cookie: commissionA.cookie } : idempotent(commissionA),
          ...(body === undefined ? {} : { payload: body }),
        });
        noLeak(response);
      }

      for (const route of [
        ["GET", `/applications/${applicationId}`],
        ["GET", `/applications/${applicationId}/documents`],
        ["GET", `/document-versions/${uploaded.versionId}/download`],
        ["GET", `/chat/threads/${threadId}/messages`],
        ["GET", `/commission/applications/${applicationId}/decisions`],
      ] as const) {
        const response = await app.inject({ method: route[0], url: `/api/v1${route[1]}`, headers: { cookie: admin.cookie } });
        noLeak(response);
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

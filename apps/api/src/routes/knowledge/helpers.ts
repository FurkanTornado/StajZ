import type { FastifyReply } from "fastify";
import {
  AdminUserService,
  AuditEventService,
  CalendarService,
  FaqCorrectionService,
  KnowledgeFailure,
  KnowledgeService,
  RuleProfileService,
  SystemSettingService,
} from "@stajz/knowledge";
import { PostgresKnowledgeRepository, type createDatabase } from "@stajz/postgres";
import { HttpFailure } from "../../http/failure.js";

type TransactionClient = {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, any>[] }>;
};

export type KnowledgeServices = {
  knowledge: KnowledgeService;
  calendars: CalendarService;
  faqCorrections: FaqCorrectionService;
  ruleProfiles: RuleProfileService;
  adminUsers: AdminUserService;
  systemSettings: SystemSettingService;
  auditEvents: AuditEventService;
  withRuleProfileTransaction: <T>(
    work: (client: TransactionClient, ruleProfiles: RuleProfileService) => Promise<T>,
  ) => Promise<T>;
};

export function createKnowledgeServices(database: ReturnType<typeof createDatabase>): KnowledgeServices {
  const ports = new PostgresKnowledgeRepository(database.db).ports();
  return {
    knowledge: new KnowledgeService(ports),
    calendars: new CalendarService(ports),
    faqCorrections: new FaqCorrectionService(ports),
    ruleProfiles: new RuleProfileService(ports),
    adminUsers: new AdminUserService(ports),
    systemSettings: new SystemSettingService(ports),
    auditEvents: new AuditEventService(ports),
    withRuleProfileTransaction: async (work) => {
      const client = await database.pool.connect();
      try {
        await client.query("BEGIN");
        const txPorts = PostgresKnowledgeRepository.forTransactionClient(client).ports();
        const result = await work(client, new RuleProfileService(txPorts));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

export async function runKnowledge<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof KnowledgeFailure) {
      throw new HttpFailure(error.statusCode, error.internalError, error.publicCode);
    }
    throw error;
  }
}

export function setNoStore(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
}

export function parseIfMatchVersion(header: string | string[] | undefined): number | undefined {
  if (header === undefined) return undefined;
  const raw = (Array.isArray(header) ? header[0] : header)?.trim();
  if (raw === undefined || raw.length === 0) return undefined;
  const cleaned = raw.replace(/^W\//, "").replace(/^"/, "").replace(/"$/, "");
  if (!/^\d+$/.test(cleaned)) {
    throw new HttpFailure(400, { code: "invalid_input", message: "If-Match başlığı geçersiz.", retryable: false }, "INVALID_INPUT");
  }
  return Number(cleaned);
}

export function resolveExpectedVersion(bodyVersion: number, ifMatchHeader: string | string[] | undefined): number {
  const headerVersion = parseIfMatchVersion(ifMatchHeader);
  if (headerVersion !== undefined && headerVersion !== bodyVersion) {
    throw new HttpFailure(400, { code: "invalid_input", message: "Sürüm başlığı ile istek gövdesi uyuşmuyor.", retryable: false }, "INVALID_INPUT");
  }
  return bodyVersion;
}

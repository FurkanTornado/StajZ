import type {
  ActivateRuleProfileResponse,
  CreateRuleProfileBody,
  RuleProfile,
  RuleProfileListResponse,
  RuleProfileStatus,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { forbidden, unprocessable } from "./errors.js";
import type { KnowledgeModulePorts, MutationContext } from "./ports.js";

function assertAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("admin")) {
    throw forbidden("Bu işlem yalnızca yöneticilere açıktır.");
  }
}

export class RuleProfileService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  async listRuleProfiles(
    actor: ActorContext,
    query: {
      departmentId?: string;
      termId?: string;
      internshipType?: string;
      status?: RuleProfileStatus;
    },
  ): Promise<RuleProfileListResponse> {
    assertAdmin(actor);
    const items = await this.ports.ruleProfiles.listRuleProfiles(query);
    return { items };
  }

  async createDraftRuleProfile(
    ctx: MutationContext,
    input: CreateRuleProfileBody,
  ): Promise<RuleProfile> {
    assertAdmin(ctx.actor);

    if (input.isInstitutionVerified === true) {
      throw unprocessable("Kurum doğrulaması yetkili kurum onayı olmadan etkinleştirilemez.", "INSTITUTION_VERIFICATION_REQUIRED");
    }

    const internshipType = input.internshipType.trim();
    const sourceRef = input.sourceRef.trim();
    if (internshipType.length === 0 || sourceRef.length === 0) {
      throw unprocessable("Staj türü ve kaynak bilgisi boş bırakılamaz.");
    }

    const acceptedDocumentTypes = [...new Set(input.acceptedDocumentTypes)];
    if (acceptedDocumentTypes.length === 0) {
      throw unprocessable("En az bir kabul edilen belge türü seçilmelidir.");
    }

    const seenKeys = new Set<string>();
    const calendarRules = input.calendarRules.map((rule) => {
      const parameterKey = rule.parameterKey.trim();
      const value = rule.value.trim();
      const unit = rule.unit.trim();
      if (parameterKey.length === 0 || value.length === 0 || unit.length === 0) {
        throw unprocessable("Takvim kuralı alanları boş bırakılamaz.");
      }
      if (seenKeys.has(parameterKey)) {
        throw unprocessable("Aynı kural parametresi birden fazla kez eklenemez.", "DUPLICATE_RULE_PARAMETER");
      }
      seenKeys.add(parameterKey);
      return { parameterKey, value, unit };
    });

    const department = await this.ports.scopes.findDepartmentScope(input.departmentId);
    const term = await this.ports.scopes.findTermScope(input.termId);
    const policy = await this.ports.scopes.findPolicyVersionScope(input.policyVersionId);
    if (department === null || term === null || policy === null) {
      throw unprocessable("Bölüm, dönem veya politika sürümü bulunamadı.");
    }
    if (term.institutionId !== department.institutionId) {
      throw unprocessable("Seçilen akademik dönem bu bölümün kurumuna ait değil.", "SCOPE_MISMATCH");
    }
    if (policy.departmentId !== department.id) {
      throw unprocessable("Seçilen politika sürümü bu bölüme ait değil.", "SCOPE_MISMATCH");
    }
    if (policy.effectiveFrom > term.endsAt || (policy.effectiveTo !== null && policy.effectiveTo < term.startsAt)) {
      throw unprocessable("Politika sürümünün geçerlilik dönemi seçilen akademik dönemle örtüşmüyor.", "SCOPE_MISMATCH");
    }

    if (input.baseRuleSetVersionId !== undefined) {
      const base = await this.ports.ruleProfiles.findRuleProfileById(input.baseRuleSetVersionId);
      if (base === null) {
        throw unprocessable("Temel alınan kural profili bulunamadı.");
      }
      if (base.departmentId !== department.id) {
        throw unprocessable("Temel alınan kural profili aynı bölüme ait olmalıdır.", "SCOPE_MISMATCH");
      }
    }

    return await this.ports.ruleProfiles.createDraftRuleProfile({
      ...(input.baseRuleSetVersionId === undefined ? {} : { baseRuleSetVersionId: input.baseRuleSetVersionId }),
      policyVersionId: input.policyVersionId,
      departmentId: input.departmentId,
      termId: input.termId,
      internshipType,
      acceptedDocumentTypes,
      calendarRules,
      sourceRef,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: "rule_profile.draft_created",
        targetType: "rule_set_version",
        targetId: "pending",
        departmentId: input.departmentId,
        requestId: ctx.requestId,
        metadata: {
          termId: input.termId,
          internshipType,
          documentTypeCount: acceptedDocumentTypes.length,
          calendarRuleCount: calendarRules.length,
        },
      },
    });
  }

  async activateRuleProfile(
    ctx: MutationContext,
    ruleSetVersionId: string,
    expectedRevision: number,
  ): Promise<ActivateRuleProfileResponse> {
    assertAdmin(ctx.actor);

    return await this.ports.ruleProfiles.activateRuleProfile({
      ruleSetVersionId,
      expectedRevision,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: "rule_profile.activated",
        targetType: "rule_set_version",
        targetId: ruleSetVersionId,
        departmentId: null,
        requestId: ctx.requestId,
        metadata: {
          expectedRevision,
        },
      },
    });
  }
}

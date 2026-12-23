import {
  ALLOWED_SYSTEM_SETTING_KEYS,
  type SystemSetting,
  type SystemSettingKey,
  type SystemSettingListResponse,
  type UpdateSystemSettingBody,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { forbidden, unprocessable } from "./errors.js";
import type { KnowledgeModulePorts, MutationContext } from "./ports.js";

function assertAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("admin")) {
    throw forbidden("Bu işlem yalnızca yöneticilere açıktır.");
  }
}

function isAllowedSettingKey(value: string): value is SystemSettingKey {
  return (ALLOWED_SYSTEM_SETTING_KEYS as readonly string[]).includes(value);
}

function validateSettingValue(settingKey: SystemSettingKey, valueJson: unknown): unknown {
  switch (settingKey) {
    case "ai.external_data_transfer_enabled":
      if (typeof valueJson !== "boolean") {
        throw unprocessable("Bu ayar yalnızca açık veya kapalı olabilir.");
      }
      if (valueJson === true) {
        throw unprocessable("Harici yapay zekâ veri aktarımı kurum onayı olmadan açılamaz.", "EXTERNAL_AI_TRANSFER_FORBIDDEN");
      }
      return false;

    case "ai.default_mode":
      if (valueJson === "hosted") {
        throw unprocessable("Harici model kullanımı kurum onayı olmadan açılamaz.", "EXTERNAL_AI_TRANSFER_FORBIDDEN");
      }
      if (valueJson !== "mock" && valueJson !== "local" && valueJson !== "disabled") {
        throw unprocessable("Geçersiz model çalışma modu.");
      }
      return valueJson;

    case "knowledge.default_page_size":
      if (typeof valueJson !== "number" || !Number.isInteger(valueJson) || valueJson < 1 || valueJson > 100) {
        throw unprocessable("Varsayılan sayfa boyutu 1 ile 100 arasında tam sayı olmalıdır.");
      }
      return valueJson;

    case "calendar.unpublished_notice":
      if (typeof valueJson !== "string") {
        throw unprocessable("Takvim uyarı metni metin olmalıdır.");
      }
      if (valueJson.trim().length === 0 || valueJson.trim().length > 300) {
        throw unprocessable("Takvim uyarı metni 1 ile 300 karakter arasında olmalıdır.");
      }
      return valueJson.trim();

    case "review.require_revision_reason":
      if (typeof valueJson !== "boolean") {
        throw unprocessable("Bu ayar yalnızca açık veya kapalı olabilir.");
      }
      return valueJson;
  }
}

export class SystemSettingService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  async listSettings(actor: ActorContext, departmentId?: string): Promise<SystemSettingListResponse> {
    assertAdmin(actor);
    const items = await this.ports.systemSettings.listSettings(departmentId);
    return { items };
  }

  async updateSetting(
    ctx: MutationContext,
    rawSettingKey: string,
    input: UpdateSystemSettingBody,
  ): Promise<SystemSetting> {
    assertAdmin(ctx.actor);

    if (!isAllowedSettingKey(rawSettingKey)) {
      throw unprocessable("Bu ayar anahtarı izin verilen listede değil.", "SETTING_KEY_NOT_ALLOWED");
    }

    const validatedValue = validateSettingValue(rawSettingKey, input.valueJson);
    const departmentId = input.departmentId ?? null;
    if (departmentId !== null && !(await this.ports.scopes.departmentExists(departmentId))) {
      throw unprocessable("Seçilen bölüm bulunamadı.");
    }

    return await this.ports.systemSettings.upsertSetting({
      settingKey: rawSettingKey,
      departmentId,
      valueJson: validatedValue,
      expectedVersion: input.expectedVersion,
      updatedByUserId: ctx.actor.userId,
      now: ctx.now,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: "setting.updated",
        targetType: "system_setting",
        targetId: departmentId === null ? rawSettingKey : `${rawSettingKey}:${departmentId}`,
        departmentId,
        requestId: ctx.requestId,
        metadata: {
          settingKey: rawSettingKey,
          hasDepartmentScope: departmentId !== null,
        },
      },
    });
  }
}

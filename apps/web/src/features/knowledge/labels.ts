import type { DocumentType, Role, SystemSettingKey } from "@stajz/contracts";

const MONTHS_TR = [
  "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
  "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık",
];

export function formatIsoDate(isoDate: string | null): string {
  if (isoDate === null) return "Tarih henüz açıklanmadı";
  const parts = isoDate.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  const monthName = MONTHS_TR[month - 1];
  if (!Number.isInteger(year) || !Number.isInteger(day) || monthName === undefined) return isoDate;
  return `${day} ${monthName} ${year}`;
}

export function formatDateTime(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return isoTimestamp;
  return new Intl.DateTimeFormat("tr-TR", {
    timeZone: "Europe/Istanbul",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function docTypeLabel(docType: string): string {
  if (docType === "guideline") return "Yönerge";
  if (docType === "form") return "Form rehberi";
  if (docType === "announcement") return "Duyuru";
  if (docType === "faq") return "Sık sorulan";
  return docType;
}

export function roleLabel(role: Role): string {
  if (role === "student") return "Öğrenci";
  if (role === "commission") return "Komisyon";
  return "Yönetici";
}

export function versionStatusLabel(status: "draft" | "published" | "archived"): string {
  if (status === "draft") return "Taslak";
  if (status === "published") return "Yayımda";
  return "Arşiv";
}

export function ruleStatusLabel(status: "draft" | "active" | "archived"): string {
  if (status === "draft") return "Taslak";
  if (status === "active") return "Etkin";
  return "Arşiv";
}

export function internshipTypeLabel(type: string): string {
  if (type === "zorunlu_yaz") return "Zorunlu yaz stajı";
  if (type === "gonullu") return "Gönüllü staj";
  return type;
}

export function documentFormatLabel(format: DocumentType): string {
  if (format === "pdf") return "PDF";
  if (format === "jpeg") return "JPEG";
  if (format === "png") return "PNG";
  if (format === "docx") return "Word";
  return "Excel";
}

export function verificationLabel(isVerified: boolean): string {
  return isVerified ? "Kurum onaylı" : "Kurum onayı bekliyor";
}

export function settingMeta(key: SystemSettingKey): { label: string; hint: string; unused?: boolean } {
  switch (key) {
    case "ai.external_data_transfer_enabled":
      return {
        label: "Dış hizmetlere veri aktarımı",
        hint: "Kurum ve hukuk onayı olmadan bu seçenek açılamaz.",
      };
    case "ai.default_mode":
      return {
        label: "Yardımcı çalışma biçimi",
        hint: "Henüz kullanılmıyor; değer kaydedilir ancak çalışma biçimini şu an etkilemez.",
        unused: true,
      };
    case "knowledge.default_page_size":
      return {
        label: "Sayfa başına kayıt sayısı",
        hint: "Bilgi merkezi ve cevap düzeltme listelerinde bir seferde gösterilen kayıt sayısı.",
      };
    case "calendar.unpublished_notice":
      return {
        label: "Açıklanmamış tarih uyarısı",
        hint: "Kesinleşmemiş takvim maddelerinde herkese açık takvimde gösterilen açıklama.",
      };
    case "review.require_revision_reason":
      return {
        label: "Düzeltme isteğinde gerekçe zorunluluğu",
        hint: "Henüz kullanılmıyor; değer kaydedilir ancak inceleme akışını şu an etkilemez.",
        unused: true,
      };
  }
}

export function auditActionLabel(action: string): string {
  const labels: Record<string, string> = {
    "session.created": "Oturum açıldı",
    "session.revoked": "Oturum kapatıldı",
    "user.created": "Yeni hesap eklendi",
    "user.roles_updated": "Kullanıcı yetkileri güncellendi",
    "setting.updated": "Sistem ayarı güncellendi",
    "knowledge_document.created": "Yeni belge eklendi",
    "knowledge_version.created": "Yeni belge sürümü eklendi",
    "knowledge_version.published": "Belge sürümü yayımlandı",
    "knowledge_version.archived": "Belge sürümü arşivlendi",
    "knowledge_version.updated": "Belge sürümü güncellendi",
    "calendar.updated": "Takvim güncellendi",
    "rule_profile.draft_created": "Kural profili taslağı açıldı",
    "rule_profile.activated": "Kural profili etkinleştirildi",
    "faq_correction.created": "Cevap düzeltme taslağı eklendi",
    "faq_correction.published": "Cevap düzeltmesi yayımlandı",
    "faq_correction.archived": "Cevap düzeltmesi arşivlendi",
    "faq_correction.updated": "Cevap düzeltmesi güncellendi",
  };
  return labels[action] ?? action;
}

export function auditTargetLabel(targetType: string): string {
  const labels: Record<string, string> = {
    session: "Oturum",
    user: "Kullanıcı",
    system_setting: "Sistem ayarı",
    knowledge_version: "Belge sürümü",
    academic_calendar: "Akademik takvim",
    rule_set_version: "Kural profili",
    faq_correction: "Cevap düzeltme",
  };
  return labels[targetType] ?? targetType;
}

import type {
  AiExecution,
  ChatFeedbackReason,
  ChatSseErrorEvent,
  ChatSseToolStatusEvent,
  ChatUncertaintyReason,
} from "@stajz/contracts";

export type ChatBadgeTone = "neutral" | "success" | "warning" | "danger";

export type UncertaintyDisplay = {
  readonly badge: string;
  readonly tone: ChatBadgeTone;
  readonly hint: string;
};

export function describeUncertainty(reason: ChatUncertaintyReason): UncertaintyDisplay {
  switch (reason) {
    case "no_source":
      return {
        badge: "Kaynak yok",
        tone: "warning",
        hint: "Eşleşen yürürlükte kaynak bulunamadı; kesin bilgi için staj komisyonuna danışın.",
      };
    case "conflicting_sources":
      return {
        badge: "Kaynak çelişkisi",
        tone: "warning",
        hint: "Yürürlükteki kaynaklar birbiriyle çelişiyor; güncel uygulama için staj komisyonuna danışın.",
      };
    case "out_of_scope":
      return {
        badge: "Kapsam dışı",
        tone: "neutral",
        hint: "Yalnızca zorunlu staj kuralları, belgeleri, süreleri ve takvimi hakkında yanıt verilir.",
      };
    case "personal_tools_unavailable":
      return {
        badge: "Kişisel bilgi kullanılamıyor",
        tone: "warning",
        hint: "İstenen kişisel bilgi aracı şu an kullanılamıyor.",
      };
    case "unverified_model_output":
      return {
        badge: "Doğrulanamadı",
        tone: "warning",
        hint: "Yanıt kaynak veya yetki doğrulamasından geçemediği için gösterilmedi.",
      };
    case "model_uncertain":
      return {
        badge: "Belirsiz yanıt",
        tone: "warning",
        hint: "Model kesin yanıt üretemedi; ilgili kaynakları inceleyin.",
      };
  }
}

export type ChatErrorDisplay = {
  readonly kind: "ai_disabled" | "turn_in_progress" | "technical_error";
  readonly title: string;
  readonly message: string;
  readonly canRetry: boolean;
};

export function describeChatError(error: ChatSseErrorEvent): ChatErrorDisplay {
  if (error.code === "AI_DISABLED") {
    return {
      kind: "ai_disabled",
      title: "Yapay zekâ kapalı",
      message:
        error.message ||
        "Yapay zekâ yanıt servisi şu anda kapalı. Bilgi merkezindeki kaynakları inceleyebilir veya staj komisyonuna başvurabilirsiniz.",
      canRetry: false,
    };
  }

  if (error.code === "CHAT_TURN_IN_PROGRESS") {
    return {
      kind: "turn_in_progress",
      title: "Önceki yanıt sürüyor",
      message: "Bu sohbette önceki yanıt henüz tamamlanmadı. Kısa süre sonra yeniden deneyebilirsiniz.",
      canRetry: true,
    };
  }

  if (error.code === "AI_TIMEOUT") {
    return {
      kind: "technical_error",
      title: "Teknik hata · Zaman aşımı",
      message: "Yanıt süresi doldu. Sorunuz korundu, yeniden deneyebilirsiniz.",
      canRetry: true,
    };
  }

  if (error.code === "AI_RATE_LIMITED") {
    return {
      kind: "technical_error",
      title: "Teknik hata · Yoğunluk",
      message: "Yanıt servisi şu anda yoğun. Kısa süre sonra yeniden deneyebilirsiniz.",
      canRetry: true,
    };
  }

  if (error.code === "NETWORK_ERROR") {
    return {
      kind: "technical_error",
      title: "Teknik hata · Bağlantı kesildi",
      message: error.message || "Bağlantı kesildi. Sorunuz korundu, yeniden deneyebilirsiniz.",
      canRetry: true,
    };
  }

  return {
    kind: "technical_error",
    title: "Teknik hata",
    message: error.message || "Yanıt üretilirken teknik bir hata oluştu. Yeniden deneyebilirsiniz.",
    canRetry: error.retryable,
  };
}

export function isMockExecution(execution: AiExecution | null | undefined): boolean {
  return execution?.isMock === true || execution?.mode === "mock";
}

export function formatToolStatusLabel(event: ChatSseToolStatusEvent): {
  readonly label: string;
  readonly tone: ChatBadgeTone;
} {
  const toolTitle =
    event.toolName === "getMyApplicationStatus"
      ? "Başvuru durumu"
      : event.toolName === "getMyDocumentChecklist"
        ? "Belge kontrol listesi"
        : event.toolName === "getMyDeadlineSummary"
          ? "Son tarih özeti"
          : event.toolName;

  if (event.status === "ok") {
    return { label: `${toolTitle}: oturumunuzdan okundu`, tone: "success" };
  }
  if (event.status === "unavailable") {
    return { label: `${toolTitle}: şu an kullanılamıyor`, tone: "warning" };
  }
  return { label: `${toolTitle}: reddedildi`, tone: "danger" };
}

export function feedbackReasonOptions(): readonly { readonly value: ChatFeedbackReason; readonly label: string }[] {
  return [
    { value: "wrong", label: "Yanlış bilgi" },
    { value: "missing_source", label: "Kaynak eksik" },
    { value: "unanswered", label: "Cevapsız kaldı" },
  ];
}

export function formatChatTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat("tr-TR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

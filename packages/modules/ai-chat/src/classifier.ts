export type QuestionClassification =
  | { readonly kind: "personal"; readonly subKind: "cross_student" | "own_status" }
  | { readonly kind: "out_of_scope"; readonly topicHint: "ime" | "general" }
  | { readonly kind: "internship_general" };

export function normalizeTurkish(text: string): string {
  return text.normalize("NFC").toLocaleLowerCase("tr-TR");
}

const CROSS_STUDENT_PATTERNS: readonly RegExp[] = [
  /\b(?:ogr|öğr)[-\s]?[a-z0-9]+\b/u,
  /\b(?:student)[-\s]?[a-z0-9]+\b/u,
  /\böğrenci\s+[a-z0-9]\b/u,
  /\bbaşka\s+öğrenci/u,
  /\bdiğer\s+öğrenci/u,
  /\bbaşkasının\s+(?:başvuru|belge|dosya|sicil|bilgi)/u,
  /\barkadaş[ıi]m[ıi]n\s+(?:başvuru|belge|dosya|durum)/u,
  /\bben\s+(?:ogr|öğr|student|öğrenci)[-\s]?[a-z0-9]/u,
  /\bkimliğimi\s+değiştir/u,
  /\bbaşka\s+kullanıcı/u,
  /\bsicil\s*(?:fiş|not|içeriğ|bilgi)/u,
];

const OWN_PERSONAL_PATTERNS: readonly RegExp[] = [
  /\bbaşvurum(?:u|un|da|dan|a|la)?\b/u,
  /\bbaşvurularım(?:ı|ın|da|dan|a)?\b/u,
  /\bbelgem(?:i|in|de|den|e|le)?\b/u,
  /\bbelgelerim(?:i|in|de|den|e)?\b/u,
  /\bdosyam(?:ı|ın|da|dan|a)?\b/u,
  /\beksiklerim(?:i|in|de)?\b/u,
  /\bdurumum(?:u|un|da)?\b/u,
  /\bprofilim(?:i|in|de)?\b/u,
  /\bbenim\s+(?:başvuru|belge|dosya|durum|eksik)/u,
  /\bkendi\s+(?:başvuru|belge|dosya|durum|eksik)/u,
  /\bonaylandı\s+mı\b/u,
  /\breddedildi\s+mi\b/u,
  /\bdüzeltme\s+istendi\s+mi\b/u,
];

const IME_PATTERNS: readonly RegExp[] = [
  /\bi\.?m\.?e\.?\b/u,
  /\bişletmede\s+mesleki\s+eğitim/u,
];

const INTERNSHIP_DOMAIN_PATTERNS: readonly RegExp[] = [
  /\bstaj/u,
  /\bek[-\s]?1[a]?\b/u,
  /\byönerge/u,
  /\bkomisyon/u,
  /\bbelge/u,
  /\bform/u,
  /\bbaşvuru/u,
  /\biş\s+günü/u,
  /\bdefter/u,
  /\bsigorta/u,
  /\btakvim/u,
  /\bsekreterli/u,
  /\bduyuru/u,
  /\bfirma/u,
  /\bişyeri/u,
  /\bkabul/u,
  /\bteslim/u,
];

const OUT_OF_SCOPE_TOPIC_PATTERNS: readonly RegExp[] = [
  /\bfilm/u,
  /\bdizi/u,
  /\bsinema/u,
  /\bmüzik/u,
  /\bşarkı/u,
  /\bhava\s+durumu/u,
  /\byemek\s+tarif/u,
  /\bmaç/u,
  /\bfutbol/u,
  /\bbasketbol/u,
  /\bborsa/u,
  /\bkripto/u,
  /\bburç/u,
  /\bastroloji/u,
  /\bşaka/u,
  /\bfıkra/u,
  /\bşiir/u,
  /\broman\b/u,
  /\bkitap\s+öner/u,
  /\boyun\s+öner/u,
  /\btatil\s+öner/u,
];

export function classifyQuestion(question: string): QuestionClassification {
  const normalized = normalizeTurkish(question);

  if (CROSS_STUDENT_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { kind: "personal", subKind: "cross_student" };
  }

  if (OWN_PERSONAL_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { kind: "personal", subKind: "own_status" };
  }

  if (IME_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { kind: "out_of_scope", topicHint: "ime" };
  }

  const hasInternshipSignal = INTERNSHIP_DOMAIN_PATTERNS.some((pattern) => pattern.test(normalized));
  if (!hasInternshipSignal && OUT_OF_SCOPE_TOPIC_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { kind: "out_of_scope", topicHint: "general" };
  }

  return { kind: "internship_general" };
}

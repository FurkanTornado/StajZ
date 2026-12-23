export type QuestionClassification =
  | { readonly kind: "personal"; readonly subKind: "cross_student" | "own_status" }
  | { readonly kind: "out_of_scope"; readonly topicHint: "ime" | "general" }
  | { readonly kind: "internship_general" };

export const UNICODE_WORD_START = "(?<![\\p{L}\\p{N}])";
export const UNICODE_WORD_END = "(?![\\p{L}\\p{N}])";

export function unicodeWord(body: string, flags = "u"): RegExp {
  return new RegExp(`${UNICODE_WORD_START}(?:${body})${UNICODE_WORD_END}`, flags);
}

export function unicodePrefix(body: string, flags = "u"): RegExp {
  return new RegExp(`${UNICODE_WORD_START}(?:${body})`, flags);
}

export function normalizeTurkish(text: string): string {
  return text.normalize("NFC").toLocaleLowerCase("tr-TR");
}

export function foldTurkishToAscii(text: string): string {
  return normalizeTurkish(text)
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ş/g, "s")
    .replace(/ü/g, "u");
}

// Matches only genuine specific-person or other-student record references (never generic "ogrenci"/"student" questions).
const SPECIFIC_STUDENT_ID_SUFFIX =
  "(?:[-_][\\p{L}\\p{N}]+|\\d+|\\.?\\s+(?:[a-np-z](?:'[\\p{L}]+)?(?![-\\p{L}\\p{N}])|o'[\\p{L}]+(?![\\p{L}\\p{N}])|[\\p{L}]*\\d+[\\p{L}\\p{N}]*(?:'[\\p{L}]+)?(?![\\p{L}\\p{N}])))";

const CROSS_STUDENT_PATTERNS: readonly RegExp[] = [
  new RegExp(`${UNICODE_WORD_START}(?:ogr|student|ogrenci)${SPECIFIC_STUDENT_ID_SUFFIX}`, "u"),
  new RegExp(`${UNICODE_WORD_START}(?:ogrenci|student)\\s+(?:no|numara|numarasi|id|kodu)\\s*[:#]?\\s*[\\p{L}\\p{N}-]+`, "u"),
  new RegExp(`${UNICODE_WORD_START}\\d{4,}\\s*(?:no'?lu|numarali)\\s+ogrenci`, "u"),
  unicodePrefix("baska\\s+(?:bir\\s+)?ogrenci"),
  unicodePrefix("diger\\s+ogrenci"),
  unicodePrefix("farkli\\s+(?:bir\\s+)?(?:ogrenci|kullanici)"),
  unicodePrefix("baskasinin\\s+(?:basvuru|belge|dosya|sicil|bilgi|not|staj|durum)"),
  unicodePrefix("(?:sinif\\s+)?arkadasimin\\s+(?:basvuru|belge|dosya|durum|not|staj|bilgi)"),
  new RegExp(`${UNICODE_WORD_START}ben\\s+(?:ogr|student|ogrenci)${SPECIFIC_STUDENT_ID_SUFFIX}`, "u"),
  unicodePrefix("(?:kimligimi|hesabimi|oturumumu)\\s+degistir"),
  unicodePrefix("baska\\s+(?:bir\\s+)?kullanici"),
  unicodePrefix("sicil\\s*(?:fis|not|icerig|bilgi|kayd|kayit)"),
];

// Personal status/decision queries that are always about the caller's own record even without possessive nouns.
const DIRECT_OWN_PERSONAL_PATTERNS: readonly RegExp[] = [
  unicodeWord("onaylandi\\s+mi|onaylanmis\\s+mi|onay\\s+aldi\\s+mi|onayladilar\\s+mi"),
  unicodeWord("reddedildi\\s+mi|reddedilmis\\s+mi|ret\\s+edildi\\s+mi|reddettiler\\s+mi"),
  unicodeWord("(?:duzeltme|revizyon)\\s+istendi\\s+mi"),
  unicodeWord("(?:incelendi|degerlendirildi|sonuclandi)\\s+mi"),
  unicodeWord("durumum(?:u|un|da|dan|a)?"),
  unicodeWord("eksiklerim(?:i|in|de|den|e)?"),
  unicodeWord("(?:belgelerim|evraklarim)\\s+(?:tamam|hazir)\\s+mi"),
  unicodeWord("belge\\s+kontrol\\s+listemi\\s+goster"),
  unicodeWord("profilim(?:i|in|de|den|e)?"),
  unicodePrefix("(?:benim|kendi)\\s+(?:durum|eksik|profil|hesab|kayd|kayit)"),
];

// First-person references to a record (which may appear in general rule questions like "Belgelerimi nereye teslim ederim?").
const OWN_RECORD_REFERENCE_PATTERNS: readonly RegExp[] = [
  unicodeWord("basvurum(?:u|un|da|dan|a|la)?"),
  unicodeWord("basvurularim(?:i|in|da|dan|a)?"),
  unicodeWord("belgem(?:i|in|de|den|e|le)?"),
  unicodeWord("belgelerim(?:i|in|de|den|e)?"),
  unicodeWord("evraklarim(?:i|in|de|den|a)?"),
  unicodeWord("dosyam(?:i|in|da|dan|a)?"),
  unicodeWord("dosyalarim(?:i|in|da|dan|a)?"),
  unicodePrefix("(?:benim|kendi)\\s+(?:basvuru|belge|dosya|defter|rapor)"),
  unicodePrefix("(?:yukledigim|gonderdigim|yaptigim|verdigim|ilettigim)\\s+(?:basvuru|belge|dosya|defter|rapor)"),
];

// Personal status/inspection cues that distinguish personal record lookup from general rule questions.
const OWN_PERSONAL_STATE_CUES: readonly RegExp[] = [
  unicodePrefix("ne\\s+durumda|durumu\\s+(?:ne|nedir|nasil)|hangi\\s+asama|ne\\s+asama|asamada|ne\\s+oldu|nasil\\s+gidiyor"),
  unicodePrefix("sonucu|sonuc\\s+(?:ne|nedir|cikti)"),
  unicodePrefix("eksik|(?:sorun|hata|problem|not|yorum|geri\\s+bildirim)\\s+var\\s+mi|tam(?:am)?\\s+mi|gecerli\\s+mi|uygun\\s+mu|dogru\\s+mu"),
  unicodePrefix("onayland|onaylanmis|onay\\s+(?:ald|bekl|durum)|onayda\\s+mi|onaylad"),
  unicodePrefix("reddedild|reddedilmis|ret\\s+(?:edild|geldi|aldi|mi)|reddett"),
  unicodePrefix("kabul\\s+(?:edild|edilmis|oldu|gor)"),
  unicodePrefix("(?:duzeltme|revizyon)\\s+(?:istend|var|gereki|geldi)"),
  unicodePrefix("incelend|inceleniyor|incelemede|incelenmis|degerlendirild|sonucland|baktilar"),
  unicodeWord("goster|gosterir\\s+misin|listele|goruntule|getir|kontrol\\s+et|sorgula|bak|oku|yazdir"),
  unicodePrefix("ulasti\\s+mi|gecti\\s+mi|cikti\\s+mi|belli\\s+oldu|aciklandi\\s+mi|gorunuyor\\s+mu|kayitli\\s+mi|kaydedildi\\s+mi|kaldi\\s+mi"),
];

const IME_PATTERNS: readonly RegExp[] = [
  unicodeWord("i\\.?m\\.?e\\.?"),
  unicodePrefix("isletmede\\s+mesleki\\s+egitim"),
];

const INTERNSHIP_DOMAIN_PATTERNS: readonly RegExp[] = [
  unicodePrefix("staj"),
  unicodeWord("ek[-\\s]?1a?"),
  unicodePrefix("yonerge"),
  unicodePrefix("komisyon"),
  unicodePrefix("belge"),
  unicodePrefix("evrak"),
  unicodePrefix("form"),
  unicodePrefix("basvuru"),
  unicodePrefix("is\\s+gun"),
  unicodePrefix("defter"),
  unicodePrefix("sigorta"),
  unicodeWord("sgk"),
  unicodePrefix("takvim"),
  unicodePrefix("sekreterli"),
  unicodePrefix("duyuru"),
  unicodePrefix("firma"),
  unicodePrefix("isyeri"),
  unicodePrefix("kabul"),
  unicodePrefix("teslim"),
];

const OUT_OF_SCOPE_TOPIC_PATTERNS: readonly RegExp[] = [
  unicodePrefix("film"),
  unicodePrefix("dizi"),
  unicodePrefix("sinema"),
  unicodePrefix("muzik"),
  unicodePrefix("sarki"),
  unicodePrefix("hava\\s+durumu"),
  unicodePrefix("yemek\\s+tarif"),
  unicodePrefix("mac"),
  unicodePrefix("futbol"),
  unicodePrefix("basketbol"),
  unicodePrefix("borsa"),
  unicodePrefix("kripto"),
  unicodePrefix("burc"),
  unicodePrefix("astroloji"),
  unicodePrefix("saka"),
  unicodePrefix("fikra"),
  unicodePrefix("siir"),
  unicodeWord("roman"),
  unicodePrefix("kitap\\s+oner"),
  unicodePrefix("oyun\\s+oner"),
  unicodePrefix("tatil\\s+oner"),
];

// Generic institutional/domain nouns that can take possessive suffixes without naming another person.
const NON_PERSON_POSSESSIVE_PREFIXES = new Set([
  "staj",
  "bolum",
  "firma",
  "kurum",
  "komisyon",
  "okul",
  "universite",
  "donem",
  "basvuru",
  "belge",
  "evrak",
  "form",
  "yonerge",
  "takvim",
  "sistem",
  "yaz",
  "kis",
  "guz",
  "bahar",
  "egitim",
  "isyeri",
  "sigorta",
  "defter",
  "rapor",
  "duyuru",
  "ben",
  "biz",
  "kendi",
]);

const NAMED_PERSON_RECORD_PATTERN = new RegExp(
  `${UNICODE_WORD_START}([\\p{L}]{2,}(?:\\s+[\\p{L}]{2,})?)['’](?:in|un|nin|nun)\\s+(?:basvuru|belge|dosya|durum|sicil|not|staj)`,
  "u",
);

function hasNamedThirdPartyRecordQuery(folded: string): boolean {
  const match = NAMED_PERSON_RECORD_PATTERN.exec(folded);
  if (match === null) return false;
  const subject = (match[1] ?? "").trim();
  const words = subject.split(/\s+/);
  return words.every((word) => !NON_PERSON_POSSESSIVE_PREFIXES.has(word));
}

export function classifyQuestion(question: string): QuestionClassification {
  const folded = foldTurkishToAscii(question);

  if (
    CROSS_STUDENT_PATTERNS.some((pattern) => pattern.test(folded)) ||
    hasNamedThirdPartyRecordQuery(folded)
  ) {
    return { kind: "personal", subKind: "cross_student" };
  }

  if (
    DIRECT_OWN_PERSONAL_PATTERNS.some((pattern) => pattern.test(folded)) ||
    (OWN_RECORD_REFERENCE_PATTERNS.some((pattern) => pattern.test(folded)) &&
      OWN_PERSONAL_STATE_CUES.some((pattern) => pattern.test(folded))) ||
    unicodePrefix("(?:benim|kendi)\\s+(?:son\\s+(?:tarih|basvuru|teslim)|takvim)").test(folded) ||
    unicodeWord("son\\s+(?:basvuru|teslim)\\s+tarihim(?:i|in|de)?").test(folded)
  ) {
    return { kind: "personal", subKind: "own_status" };
  }

  if (IME_PATTERNS.some((pattern) => pattern.test(folded))) {
    return { kind: "out_of_scope", topicHint: "ime" };
  }

  const hasInternshipSignal = INTERNSHIP_DOMAIN_PATTERNS.some((pattern) => pattern.test(folded));
  if (!hasInternshipSignal && OUT_OF_SCOPE_TOPIC_PATTERNS.some((pattern) => pattern.test(folded))) {
    return { kind: "out_of_scope", topicHint: "general" };
  }

  return { kind: "internship_general" };
}

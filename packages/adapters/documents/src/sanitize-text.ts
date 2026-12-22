const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const BIDI_OVERRIDE_REGEX = /[\u202A-\u202E\u2066-\u2069]/g;

/**
 * Keeps plain text printable and removes control and BiDi override characters
 * that can disguise content in preview UIs or downstream prompts.
 */
export function sanitizePlainText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHAR_REGEX, "")
    .replace(BIDI_OVERRIDE_REGEX, "");
}

export function decodeBasicXmlEntities(raw: string): string {
  // Single non-recursive pass prevents double-unescaping and blocks custom entity expansion.
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, token: string) => {
    switch (token) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
      default: {
        const isHex = token.startsWith("#x");
        const parsed = Number.parseInt(token.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0x10ffff) return match;
        if (parsed >= 0xd800 && parsed <= 0xdfff) return match;
        // Drop forbidden XML 1.0 control characters other than tab/LF/CR.
        if (parsed < 0x20 && parsed !== 0x09 && parsed !== 0x0a && parsed !== 0x0d) return "";
        return String.fromCodePoint(parsed);
      }
    }
  });
}

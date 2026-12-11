export type CloudQuestion = { question: string; codes: string[] };

// Both sides reject, rather than silently rewrite, the text in the consent screen.
export function canPreview({ question, codes }: CloudQuestion) {
  if (typeof question !== "string" || !question.trim() || question.length > 400 ||
      !/^[\p{L}\d .,!?():;«»"'°%+–—-]+$/u.test(question) ||
      !Array.isArray(codes) || codes.length > 8 ||
      !codes.every((code) => typeof code === "string" && /^[PCBU][0-3][0-9A-F]{3}$/.test(code))) return false;

  const text = question.normalize("NFKC");
  if (/\bvin\b|вин[- :]|[a-z0-9]{17}|sk-|AIza/i.test(text)) return false;
  const allCodes = new Set(codes);
  const rest = text.replace(/\b[PCBU][0-3][0-9A-F]{3}\b/gi, (code) => {
    allCodes.add(code.toUpperCase());
    return "·";
  });
  return allCodes.size <= 8 &&
    !/\b(?:AT[A-Z0-9]*|STP[\da-f]*|CAN|UDS|ELM327)\b/i.test(rest) &&
    !/\b(?:0x)?(?:0[1-9a]|[0-9a-f]{4,}|[0-9a-f]{2,3}(?:[ :,-]+[0-9a-f]{2})+)\b/i.test(rest) &&
    !/[a-z0-9]{13}\d{4}|\d{9}/i.test(rest.replace(/[ .()+-]/g, ""));
}

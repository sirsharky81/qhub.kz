import { CUSTOMIZE_FIELDS, CUSTOMIZE_PATTERNS } from "./subaru-customize.generated";
import type { Ssm4SystemEntry } from "./subaru-ssm4-catalog";
import type { SubaruCustomizeOptionSpec } from "./subaru-ssm4-modules";

const WRITE_DID_BY_READ_DID: Readonly<Record<string, string>> = {
  "1551": "1541",
  "1552": "1542",
};

export function subaruCustomizeItems(
  system: Ssm4SystemEntry,
  prefixes: readonly number[],
): readonly SubaruCustomizeOptionSpec[] {
  const items: SubaruCustomizeOptionSpec[] = [];
  for (const prefix of new Set(prefixes)) {
    for (const [didHex, offset, shift, mask, nameEn, nameRu, index] of CUSTOMIZE_FIELDS[prefix] ?? []) {
      const patterns = CUSTOMIZE_PATTERNS[index];
      const writeDidHex = WRITE_DID_BY_READ_DID[didHex] ?? didHex;
      items.push({
        id: `${system.id}-ctm-${prefix}-${didHex}-${offset}-${shift}`,
        txHex: system.txHex,
        rxHex: system.rxHex,
        nTaHex: system.nTaHex,
        didHex,
        writeDidHex,
        ...(prefix === 12022 ? { companionWrite: { didHex: "1059", dataHex: "A1" } } : {}),
        nameEn,
        nameRu,
        categoryRu: system.nameRu,
        defaultText: "",
        options: patterns.map(([, labelEn, labelRu]) => ({ labelEn, labelRu })),
        patternValues: patterns.map(([value, labelEn, labelRu]) => ({
          value,
          labelEn,
          labelRu,
          writeHex: (((value & mask) << shift) & 0xff).toString(16).toUpperCase().padStart(2, "0"),
        })),
        decode(data) {
          const byte = data[offset];
          if (!Number.isInteger(byte) || byte < 0 || byte > 255) return null;
          const value = (byte >>> shift) & mask;
          const match = patterns.find(([code]) => code === value);
          return match?.[2] ?? null;
        },
        encode(value, currentData) {
          if (!patterns.some(([code]) => code === value)) return null;
          const len = Math.max(offset + 1, currentData?.length ?? 0);
          const bytes = Array.from({ length: len }, (_, idx) => {
            const existing = currentData?.[idx];
            return Number.isInteger(existing) && existing! >= 0 && existing! <= 255 ? existing! : 0;
          });
          const baseByte = bytes[offset]! & ~(mask << shift);
          bytes[offset] = (baseByte | ((value & mask) << shift)) & 0xff;
          return bytes;
        },
      });
    }
  }
  return items;
}

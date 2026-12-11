import { CUSTOMIZE_FIELDS, CUSTOMIZE_PATTERNS } from "./subaru-customize.generated";
import type { Ssm4SystemEntry } from "./subaru-ssm4-catalog";
import type { SubaruCustomizeOptionSpec } from "./subaru-ssm4-modules";

export function subaruCustomizeItems(
  system: Ssm4SystemEntry,
  prefixes: readonly number[],
): readonly SubaruCustomizeOptionSpec[] {
  const items: SubaruCustomizeOptionSpec[] = [];
  for (const prefix of new Set(prefixes)) {
    for (const [didHex, offset, shift, mask, nameEn, nameRu, index] of CUSTOMIZE_FIELDS[prefix] ?? []) {
      const patterns = CUSTOMIZE_PATTERNS[index];
      items.push({
        id: `${system.id}-ctm-${prefix}-${didHex}-${offset}-${shift}`,
        txHex: system.txHex,
        rxHex: system.rxHex,
        didHex,
        nameEn,
        nameRu,
        categoryRu: system.nameRu,
        defaultText: "",
        options: patterns.map(([, labelEn, labelRu]) => ({ labelEn, labelRu })),
        decode(data) {
          const byte = data[offset];
          if (!Number.isInteger(byte) || byte < 0 || byte > 255) return null;
          const value = (byte >>> shift) & mask;
          const match = patterns.find(([code]) => code === value);
          return match?.[2] ?? null;
        },
      });
    }
  }
  return items;
}

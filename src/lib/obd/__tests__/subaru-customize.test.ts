import { describe, expect, it } from "vitest";
import { subaruCustomizeItems } from "../subaru-customize";
import { CUSTOMIZE_FIELDS, CUSTOMIZE_PATTERNS } from "../subaru-customize.generated";
import { SSM4_FULL_SYSTEMS } from "../subaru-ssm4-catalog";

const system = (abbr: string) => SSM4_FULL_SYSTEMS.find((entry) => entry.abbr === abbr)!;

describe("SSM4 F6 Customize", () => {
  it("uses PidNoRead instead of the transmission write IDs and preserves reversed ON/OFF", () => {
    const items = subaruCustomizeItems(system("TM"), [12022, 12022]);
    expect(items.map((item) => item.didHex)).toEqual(["1551", "1552"]);
    expect(items[0].decode?.([0])).toBe("ВКЛ.");
    expect(items[0].decode?.([0xff])).toBe("ВЫКЛ.");
    expect(items[0].decode?.([1])).toBeNull();
  });

  it("uses exact sparse patterns on bytes after the DID without coercing malformed data", () => {
    const items = subaruCustomizeItems(system("AC"), [12405]);
    const shift = items.find((item) => item.didHex === "12C6")!;
    expect(shift.decode?.([2])).toBe("-3");
    expect(shift.decode?.([16])).toBe("0");
    expect(shift.decode?.([128])).toBe("+3");
    for (const data of [[], [3], [0], [-128], [258], [2.1], [NaN]]) {
      expect(shift.decode?.(data)).toBeNull();
    }
  });

  it("only exposes linked, reviewed personalization DIDs", () => {
    expect(subaruCustomizeItems(system("BIU"), [])).toEqual([]);
    expect(subaruCustomizeItems(system("BIU"), [12425, 12404, 12460, 99999])).toEqual([]);
    const items = subaruCustomizeItems(system("BIU"), [12201]);
    expect(items.find((item) => item.didHex === "10BB")?.decode?.([1])).toBe("Скорость автомобиля");
    expect(items.some((item) => ["1145", "1146", "1148", "114D", "2018"].includes(item.didHex))).toBe(false);
  });

  it("round-trips every generated pattern with bilingual labels, no writes or assumed defaults", () => {
    const block = system("BIU");
    for (const [prefix, rows] of Object.entries(CUSTOMIZE_FIELDS)) {
      const items = subaruCustomizeItems(block, [Number(prefix)]);
      expect(new Set(items.map((item) => item.id)).size).toBe(rows.length);
      rows.forEach(([did, offset, shift, mask, en, ru, index], i) => {
        const item = items[i];
        expect(did).toMatch(/^(?!35)[0-9A-F]{4}$/);
        expect(item).toMatchObject({ didHex: did, nameEn: en, nameRu: ru, defaultText: "" });
        for (const [value, labelEn, labelRu] of CUSTOMIZE_PATTERNS[index]) {
          const data = Array(offset + 1).fill(0);
          data[offset] = (value << shift) | (0xff & ~(mask << shift));
          expect(item.decode?.(data)).toBe(labelRu);
          expect(item.options).toContainEqual({ labelEn, labelRu });
        }
      });
    }
  });
});

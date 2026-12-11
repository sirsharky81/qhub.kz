import catalog from "./subaru-procedures.generated.json";
import vehicles from "./subaru-vehicle-db.generated.json";
import type { Ssm4SignalDef, Ssm4SystemEntry } from "./subaru-ssm4-catalog";
import type { SubaruActiveTestItem, SubaruWorkSupportItem } from "./subaru-ssm4-modules";

// Different ECU variants often share a menu. A menu label is not a control
// sequence, even when it resembles the name of a hand-written procedure.
function labels(
  system: Ssm4SystemEntry,
  kind: "act" | "utl",
  prefixes: readonly number[],
) {
  const tables: Record<number, string[][]> = catalog[kind];
  const seen = new Set<string>();
  return prefixes.flatMap((prefix) =>
    (tables[prefix] ?? []).flatMap(([nameEn, nameRu], index) => {
      if (seen.has(nameEn) || /^(ECU parts No\.?|software information)$/i.test(nameEn)) return [];
      seen.add(nameEn);
      return [{
        id: `${system.id}-${kind}-${prefix}-${index}`,
        nameEn, nameRu,
        txHex: system.txHex, rxHex: system.rxHex, nTaHex: system.nTaHex,
        referenceOnly: true,
        conditionsRu: [],
        explanationRu: "Справочная запись SSM4. Исполнение не подтверждено.",
      }];
    }),
  );
}

// Read-only shortcuts to the selected ECU's Data Monitor; never infer a
// request, unit or scale from an ACT label. Unlinked DIDs are omitted.
const monitorLinks: Record<string, Record<string, string[]>> = {
  EGI: {
    "Fuel Pump Relay": ["10B3", "111E", "F423"],
    "CPC Solenoid Valve": ["10AE"],
    "Radiator Fan Relay": ["10AB", "13EC", "F405"],
  },
  TM: {
    "F&R Clutch Solenoid": ["1144", "1145", "1017"],
    "Secondary Solenoid": ["113B", "113C", "113A"],
  },
};

export function subaruProcedureCatalog(
  system: Ssm4SystemEntry,
  db: { act: readonly number[]; utl: readonly number[] } | undefined,
  signals: readonly Ssm4SignalDef[],
) {
  const variants = db ? [db] : vehicles.blocks.filter((b) => b.abbr === system.abbr);
  const activeTests: SubaruActiveTestItem[] = labels(system, "act", variants.flatMap((v) => v.act))
    .map((entry) => ({ ...entry, risk: "actuator", monitorDids: [] }));
  const workSupport: SubaruWorkSupportItem[] = labels(system, "utl", variants.flatMap((v) => v.utl))
    .map((entry) => ({ ...entry, category: "inspection" }));
  const monitors = (dids: string[]) => dids.flatMap((didHex) => {
    const signal = signals.find((s) => s.protocol === "uds-22" && s.addressOrDid === didHex);
    return signal ? [{ didHex, labelRu: signal.nameRu || signal.nameEn }] : [];
  });
  if (db) {
    for (const test of activeTests) {
      const links = monitorLinks[system.abbr]?.[test.nameEn];
      if (!links) continue;
      test.monitorDids = monitors(links);
      test.referenceOnly = !test.monitorDids.length;
    }
  }
  for (const work of workSupport) {
    if (system.abbr === "ES") {
      if (work.nameEn === "Clear Active Lane Keep System Learning Value") work.id = "es-clear-alk-learning";
      if (work.nameEn === "Forced Drive of Heater and Fan") work.id = "es-forced-heater-fan";
    }
    if (system.abbr !== "EGI" || !db?.utl.includes(12002)) continue;
    if (work.nameEn === "Simple Roughness Monitor") {
      work.liveDids = monitors(["110B", "110C", "110D", "110E", "110F", "1110"]);
      work.referenceOnly = !work.liveDids.length;
    } else if (work.nameEn === "Entry VIN") {
      work.nameRu = "Чтение VIN двигателя";
      work.category = "read";
      work.explanationRu = "Проверка VIN в памяти ЭБУ двигателя. Запись отключена.";
      work.payloads = ["22F190"];
      work.referenceOnly = false;
    }
  }
  return { activeTests, workSupport };
}

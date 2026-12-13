import lists from "./subaru-pid-groups.generated.json";
import type { Ssm4SignalDef, Ssm4SystemEntry } from "./subaru-ssm4-catalog";
import { subaruDbBlock } from "./subaru-vehicle-db";

const labels: Record<string, string> = {
  AS: "Старт-стоп (AS)",
  TM: "Трансмиссия (TM)",
  EOPInspectionMode: "Электромаслонасос (EOP)",
  ELCM: "Контроль герметичности (ELCM)",
  InspectionResultsIdlingData: "Холостой ход",
  SimpleRoughnessMonitor: "Неравномерность работы двигателя",
  SimpleRoughnessMonitorCM: "Неравномерность по цилиндрам",
  "Service Manual": "Сервисный мануал (EyeSight)",
};

/** Filters only: no signals, requests or ECU capabilities are created here. */
export function subaruPidGroups(
  system: Ssm4SystemEntry,
  signals: readonly Ssm4SignalDef[],
  vin?: string | null,
  context?: { vehicleId?: string | null; modelYear?: number | null } | null,
) {
  const db = subaruDbBlock(vin, system.abbr, context);
  const prefix = db ? (db.dtm.length === 1 ? db.dtm[0] : undefined) : system.ssmDtmId;
  const allLists = lists as Record<string, Record<string, string[]>>;
  const groups = prefix != null ? allLists[String(prefix)] ?? null : null;
  if (!groups || !signals.length) return [];

  const fields = new Map<string, Ssm4SignalDef | null>();
  for (const s of signals) {
    if (s.protocol !== "uds-22" ||
        !(s.systemIds ? s.systemIds.includes(system.id) : s.ecuId === system.ecuId)) continue;
    const mask = s.bitIndex != null ? 1 : s.bitMask ?? 2 ** (8 * s.byteLen) - 1;
    const key = [s.addressOrDid, s.byteIndex ?? 0, s.byteLen, s.bitIndex ?? s.bitShift ?? 0, mask].join(":");
    fields.set(key, fields.has(key) ? null : s);
  }
  const seen = new Set<string>();
  return Object.entries<string[]>(groups).flatMap(([name, keys]) => {
    const members = keys.map((key) => fields.get(key)).filter((s): s is Ssm4SignalDef => !!s);
    // A lone RPM signal does not constitute a roughness monitor.
    const signature = members.map((s) => s.id).sort().join(",");
    if (!labels[name] || members.length < 2 || seen.has(signature)) return [];
    seen.add(signature);
    return [{ id: `ssm4:${name}`, label: labels[name], signals: members }];
  });
}

import { DTM_TABLES } from "./subaru-dtm.generated";
import type { Ssm4SignalDef, Ssm4SystemEntry } from "./subaru-ssm4-catalog";

// Keep this in sync with scripts/gen-subaru-dtm.py. Each table is a separate
// JSON string so importing the module does not construct every signal/enum.
type Format = [
  width: Ssm4SignalDef["byteLen"], shift: number, bits: number,
  signed: number, littleEndian: number, method: number, unit: string,
  mul: number, div: number, offset: number, decimals: number, min: number, max: number,
  enums?: Record<number, string>, fallback?: string | null,
];
type Row = [did: string, index: number, frame: number, en: string, ru: string, format: number];
type Table = [Format[], Row[]];
const parsed = new Map<number, Table>();
const profiles = new Map<string, {
  existing: readonly Ssm4SignalDef[];
  signals: readonly Ssm4SignalDef[];
}>();

function table(prefix: number): Table {
  let result = parsed.get(prefix);
  if (!result) {
    result = JSON.parse(DTM_TABLES[prefix][1]) as Table;
    parsed.set(prefix, result);
  }
  return result;
}

function applicable(abbr: string, did: string) {
  // Split power and certification ECUs reference the same 12231 monitor file.
  if (abbr === "SMTP") return did.startsWith("20");
  if (abbr === "SMTC") return /^1[23]/.test(did);
  return true;
}

function signature([did, index, frame, en, , format]: Row, formats: Format[], tpm: boolean) {
  // TPM variants use wheel numbers vs positions. The slot decoder handles
  // both the 12- and 16-byte responses without assuming which ECU is fitted.
  if (tpm && (did === "1028" || did === "1029")) return `${did}:${index / formats[format][0]}`;
  if (tpm && (did === "1021" || did === "1022")) return `${did}:${index}`;
  return JSON.stringify([did, index, frame, en, formats[format]]);
}

function fieldKey(s: Ssm4SignalDef) {
  const mask = s.bitIndex != null ? 1 : s.bitMask ?? 2 ** (8 * s.byteLen) - 1;
  const slot = s.decodeKind === "tpms-id-slot";
  return `${s.addressOrDid}:${s.byteIndex ?? 0}:${s.bitIndex ?? s.bitShift ?? 0}:${slot ? "slot" : mask}`;
}

function expand(system: Ssm4SystemEntry, row: Row, fmt: Format): Ssm4SignalDef {
  const [did, index, frame, nameEn, nameRu] = row;
  const [byteLen, shift, bits, signed, little, method, unit, mul, div, offset,
    decimals, min, max, enums, fallback] = fmt;
  const slot = system.abbr === "TPM" && (did === "1028" || did === "1029");
  const signal: Ssm4SignalDef = {
    id: `dtm-${system.id}-${did}-${index}-${shift}-${bits}`,
    ecuId: system.ecuId,
    systemIds: [system.id],
    customList: system.nameRu,
    nameEn, nameRu, shortName: nameEn, unit,
    protocol: "uds-22",
    addressOrDid: did,
    byteIndex: slot ? index / byteLen : index,
    byteLen,
    minDataLen: slot ? 12 : frame,
    signed: !!signed,
    littleEndian: !!little,
    mul, div, offset, decimals, min, max,
  };
  if (slot) signal.decodeKind = "tpms-id-slot";
  else if (method === 113) signal.decodeKind = "tpms-status";
  else if (method === 112) signal.decodeKind = "hex-bytes";
  if (bits === 1 && method === 1) signal.bitIndex = shift;
  else if (bits < byteLen * 8) {
    signal.bitShift = shift;
    signal.bitMask = 2 ** bits - 1;
  }
  if (enums) signal.enums = enums;
  if (fallback != null) signal.enumDefault = fallback;
  return signal;
}

/** Only DB-listed fields are eligible. Preserve curated IDs and ordering, but
 * never let a hand-written whole-DID decoder hide packed fields or DB scaling. */
export function subaruDtmSignals(
  system: Ssm4SystemEntry,
  prefixes: readonly number[],
  existing: readonly Ssm4SignalDef[],
): readonly Ssm4SignalDef[] {
  const ids = [...new Set(prefixes)].sort((a, b) => b - a);
  if (!ids.length || ids.some((id) => !DTM_TABLES[id]?.[0].includes(system.abbr))) return [];
  const cacheKey = `${system.id}:${system.ecuId}:${system.abbr}:${ids.join(",")}`;
  const cached = profiles.get(cacheKey);
  // Profile builders filter the same catalog on every render, producing new arrays.
  if (cached && cached.existing.length === existing.length &&
      existing.every((s, i) => s === cached.existing[i])) return cached.signals;

  const [formats, rows] = table(ids[0]);
  const tpm = system.abbr === "TPM";
  const alternatives = ids.slice(1).map((id) => {
    const [otherFormats, otherRows] = table(id);
    return new Set(otherRows.map((r) => signature(r, otherFormats, tpm)));
  });
  const byField = new Map<string, Ssm4SignalDef>();
  for (const row of rows) {
    if (!applicable(system.abbr, row[0])) continue;
    if (!alternatives.every((keys) => keys.has(signature(row, formats, tpm)))) continue;
    const signal = expand(system, row, formats[row[5]]);
    byField.set(fieldKey(signal), signal);
  }
  const signals: Ssm4SignalDef[] = [];
  for (const old of existing) {
    if (old.protocol !== "uds-22" ||
        !(old.systemIds ? old.systemIds.includes(system.id) : old.ecuId === system.ecuId)) continue;
    const key = fieldKey(old);
    const signal = byField.get(key);
    if (!signal) continue;
    byField.delete(key);
    signal.id = old.id;
    signal.customList = old.customList;
    signal.shortName = old.shortName;
    signals.push(signal);
  }
  signals.push(...byField.values());
  profiles.set(cacheKey, { existing, signals });
  return signals;
}

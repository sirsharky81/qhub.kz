import type { ModuleDtcItem, ModuleDtcReport, ModuleDtcTarget } from "./obd-session";
import { parseDtcsFromElmResponse } from "./obd2";
import { remedyForDtcCode } from "./dtc-remedies";
import { DTC_LABELS, DTC_TABLES } from "./subaru-dtc.generated";
import { isCompleteUdsDtcPayload, nrcText, parseHexBytes, parseUdsDtcs1902 } from "./uds";

function withFailureType(code: string, failureType: number): string {
  return `${code}-${failureType.toString(16).padStart(2, "0").toUpperCase()}`;
}

export function lookupSubaruDtc(
  ids: readonly number[] | undefined,
  code: string,
  failureType?: number,
  language: "ru" | "en" = "ru",
): string | undefined {
  if (!ids?.length) return;
  // Prefer an exact three-byte match across all linked variants to a base-code label.
  const keys = failureType == null ? [code] : [withFailureType(code, failureType), code];
  for (const key of keys) {
    for (const id of ids) {
      const index = DTC_TABLES[id]?.[key];
      if (index == null) continue;
      const [ru, en] = DTC_LABELS[index]!;
      return language === "ru" ? ru || en : en || ru;
    }
  }
}

type ReadResult = Pick<ModuleDtcReport, "dtcs" | "rawStatus" | "responded"> & {
  dtcReadStatus: NonNullable<ModuleDtcReport["dtcReadStatus"]>;
  nrc?: number;
};

// Unlike the general ELM token extractor, never resynchronize in the middle of
// diagnostic data: a byte equal to 59 or 43 can itself be part of a DTC.
function readFrame(raw: string, rx: number, sid: number): number[] | null {
  const lines = raw.toUpperCase().replace(/SEARCHING\.*|>/g, "").split(/[\r\n]+/)
    .map((s) => s.replace(/\s/g, ""))
    .filter((s) => s && !(sid === 0x19 ? /^1902[0-9A-F]{2}$/.test(s) : s === "03"));
  if (!lines.length || /^(NODATA|UNABLETOCONNECT|CANERROR|STOPPED|\?)$/.test(lines[0]!)) return [];

  const header = rx.toString(16).toUpperCase().padStart(3, "0");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length > 3 && line.startsWith(header)) {
      const rest = line.slice(3);
      if (line.length % 2 === 1 || /^[0-9A-F]{3}$/.test(rest) || /^[0-9A-F]:/.test(rest)) {
        lines[i] = rest;
      }
    }
  }
  const pending = sid === 0x19 ? "7F1978" : "7F0378";
  while (lines.length > 1 && (lines[0] === pending || lines[0] === `03${pending}`)) {
    if (lines.length === 2 && /^(NODATA|STOPPED|\?)$/.test(lines[1]!)) {
      lines.pop();
      break;
    }
    lines.shift();
  }

  const first = lines[0]!;
  const indexed = /^[\dA-F]{3}$/.test(first);
  const isoTp = /^1[\dA-F]{3}/.test(first);
  if (indexed || isoTp) {
    const length = parseInt(indexed ? lines.shift()! : first.slice(1, 4), 16);
    let hex = "";
    for (const [i, line] of lines.entries()) {
      const seq = (i % 16).toString(16).toUpperCase();
      const prefix = indexed ? `${seq}:` : i === 0 ? first.slice(0, 4) : `2${seq}`;
      if (!line.startsWith(prefix) || hex.length >= length * 2) return null;
      const data = line.slice(prefix.length);
      const capacity = i === 0 ? 12 : 14;
      if (!/^(?:[\dA-F]{2})+$/.test(data) || data.length > capacity) return null;
      if (i < lines.length - 1 && data.length !== capacity && data.length !== capacity - 2) return null;
      hex += data;
    }
    if (hex.length < length * 2) return null;
    return parseHexBytes(hex.slice(0, length * 2));
  }
  if (lines.length !== 1 || !/^[\dA-F]+$/.test(first)) return null;
  const bytes = parseHexBytes(first);
  if (!bytes) return null;
  const length = bytes[0]!;
  if (length > 0 && length <= 7) {
    return bytes.length > length && bytes.length <= 8 ? bytes.slice(1, length + 1) : null;
  }
  return bytes;
}

export function parseSubaruDtcRead(
  raw: string,
  target: Pick<ModuleDtcTarget, "rx" | "dtcDbIds">,
  sid: 0x19 | 0x03 = 0x19,
): ReadResult {
  const service = sid === 0x19 ? "UDS 19 02" : "Mode 03";
  const incomplete: ReadResult = {
    dtcReadStatus: "incomplete", responded: true, dtcs: [], rawStatus: `Неполный ответ (${service})`,
  };
  const bytes = readFrame(raw, target.rx, sid);
  if (!bytes) return incomplete;
  if (!bytes.length) {
    return { dtcReadStatus: "no_response", responded: false, dtcs: [], rawStatus: "Нет ответа" };
  }
  if (bytes[0] === 0x7f && bytes[1] === sid && bytes.length === 3) {
    const nrc = bytes[2]!;
    const unsupported = [0x11, 0x12, 0x31, 0x7e, 0x7f].includes(nrc);
    return {
      nrc,
      dtcReadStatus: nrc === 0x78 ? "incomplete" : unsupported ? "unsupported" : "refused",
      responded: true, dtcs: [], rawStatus: `${service}: ${nrcText(nrc)}`,
    };
  }
  if (bytes[0] !== sid + 0x40) return incomplete;
  const payload = bytes.slice(1);
  const dtcs = new Map<string, ModuleDtcItem>();
  if (sid === 0x19) {
    if (!isCompleteUdsDtcPayload(payload) || payload.length < 2) return incomplete;
    const records = parseUdsDtcs1902(payload);
    for (const d of records) {
      // SSM4 shows only testFailed (current) and confirmedDTC (history).
      if (!(d.statusByte & 0x09)) continue;
      const code = d.failureType ? withFailureType(d.code, d.failureType) : d.code;
      if ((dtcs.get(code)?.statusByte ?? 0) & 1) continue;
      dtcs.set(code, {
        ...d, code, active: Boolean(d.statusByte & 1),
        description: lookupSubaruDtc(target.dtcDbIds, d.code, d.failureType) ?? d.description,
      });
    }
  } else {
    // ISO 15765-4 always has a count; never reinterpret a short reply as K-line pairs.
    const count = payload[0];
    if (count == null || payload.length !== 1 + count * 2) return incomplete;
    const records = parseDtcsFromElmResponse(bytes.map((b) => b.toString(16).padStart(2, "0")).join(" "));
    if (records.length !== count) return incomplete;
    for (const d of records) {
      dtcs.set(d.code, {
        code: d.code, active: false,
        description: lookupSubaruDtc(target.dtcDbIds, d.code) ?? d.description,
        remedy: remedyForDtcCode(d.code),
      });
    }
  }
  return {
    dtcReadStatus: "ok", responded: true, dtcs: [...dtcs.values()],
    rawStatus: dtcs.size ? `Найдено ошибок: ${dtcs.size} (${service})` : `0 ошибок (${service})`,
  };
}

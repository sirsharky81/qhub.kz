import type { CatalogSignal } from "@/lib/etacs-coding/diag-catalog";
import { decodeCatalogSignal } from "./mut-live";
import type { ObdBleSession } from "./obd-session";

export interface FreezeFrameReading {
  id: string;
  nameRu: string;
  nameEn: string;
  value: string;
  unit: string;
}

export interface MitsubishiFreezeFrameResult {
  dtcCode: string;
  protocol: "kwp" | "uds";
  requestHex: string;
  rawHex: string | null;
  readings: FreezeFrameReading[];
  note?: string;
}

const PREFIX_MAP: Record<string, number> = { P: 0, C: 1, B: 2, U: 3 };

/** Encodes a standard 5-char DTC (e.g. "P0171", "C121D", "U0100") to its 2-byte ISO representation. */
export function encodeDtcToTwoBytes(code: string): [number, number] | null {
  const clean = code.trim().toUpperCase();
  if (!/^[PCBU][0-9A-F]{4}$/.test(clean)) return null;
  const prefix = PREFIX_MAP[clean[0]!];
  if (prefix == null) return null;
  const num = Number.parseInt(clean.slice(1), 16);
  const b0 = (prefix << 6) | ((num >> 8) & 0x3f);
  const b1 = num & 0xff;
  return [b0, b1];
}

function hex2(value: number): string {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

/** Standard MMC KWP2000-CAN Service 12 (ReadFreezeFrameData) requests for a DTC. */
export function buildKwpFreezeFrameRequests(dtcCode: string): string[] {
  const bytes = encodeDtcToTwoBytes(dtcCode);
  if (!bytes) return ["12 01 00", "12 00 00"];
  const [hi, lo] = bytes;
  return [
    `12 01 04 ${hex2(hi)} ${hex2(lo)}`,
    `12 00 04 ${hex2(hi)} ${hex2(lo)}`,
    "12 01 00",
    "12 00 00",
  ];
}

/** ISO 14229 UDS Service 19 04 (reportDTCSnapshotRecordByDTCNumber) request. */
export function buildUdsSnapshotRequest(dtcCode: string, failureType = 0x00): string | null {
  const bytes = encodeDtcToTwoBytes(dtcCode);
  if (!bytes) return null;
  const [hi, lo] = bytes;
  return `19 04 ${hex2(hi)} ${hex2(lo)} ${hex2(failureType)} FF`;
}

/** Decodes classic MMC KWP2000 Service 12 Freeze Frame payload (bytes after positive 0x52). */
export function decodeKwpFreezeFramePayload(
  payload: number[],
  signals: CatalogSignal[],
): FreezeFrameReading[] {
  const out: FreezeFrameReading[] = [];
  for (const signal of signals) {
    if (signal.service !== 0x12) continue;
    const decoded = decodeCatalogSignal(signal, payload);
    if (!decoded) continue;
    out.push({
      id: signal.id,
      nameRu: signal.nameRu || signal.nameEn,
      nameEn: signal.nameEn,
      value: decoded.text,
      unit: signal.unit,
    });
  }
  return out;
}

/**
 * Decodes ISO 14229 UDS 19 04 Snapshot payload (bytes after positive 0x59):
 * `[0x04, dtcHi, dtcMid, dtcLo, status, recNum, numDids, didHi, didLo, data..., ...]`
 */
export function decodeUdsSnapshotPayload(
  payload: number[],
  signals: CatalogSignal[],
): FreezeFrameReading[] {
  if (payload.length < 9 || payload[0] !== 0x04) return [];
  const byDid = new Map<number, CatalogSignal[]>();
  const didLength = new Map<number, number>();
  for (const signal of signals) {
    if (signal.service !== 0x19) continue;
    const bucket = byDid.get(signal.localId) ?? [];
    bucket.push(signal);
    byDid.set(signal.localId, bucket);
    // In MUT fid=902, bytePos is 1-based after a 1-byte header (so bytePos=2 -> data[0]).
    const needed = Math.max(1, signal.bytePos - 2 + signal.byteLen);
    didLength.set(signal.localId, Math.max(didLength.get(signal.localId) ?? 0, needed));
  }
  if (byDid.size === 0) return [];

  const out: FreezeFrameReading[] = [];
  let cursor = 5; // start of first snapshotRecordNumber
  while (cursor + 2 <= payload.length) {
    const numDids = payload[cursor + 1]!;
    cursor += 2;
    if (numDids === 0) break;
    let unknownDid = false;
    for (let i = 0; i < numDids && cursor + 2 <= payload.length; i++) {
      const did = (payload[cursor]! << 8) | payload[cursor + 1]!;
      cursor += 2;
      const len = didLength.get(did);
      if (len == null || cursor + len > payload.length) {
        unknownDid = true;
        break;
      }
      const didData = payload.slice(cursor, cursor + len);
      cursor += len;
      const syntheticPayload = [0x00, ...didData];
      for (const signal of byDid.get(did) ?? []) {
        const decoded = decodeCatalogSignal(signal, syntheticPayload);
        if (!decoded) continue;
        out.push({
          id: signal.id,
          nameRu: signal.nameRu || signal.nameEn,
          nameEn: signal.nameEn,
          value: decoded.text,
          unit: signal.unit,
        });
      }
    }
    if (unknownDid) break;
  }
  return out;
}

export async function readMitsubishiFreezeFrame(
  session: ObdBleSession,
  options: {
    txCanId: string;
    rxCanId: string;
    dtcCode: string;
    preferUds: boolean;
    signals: CatalogSignal[];
    failureType?: number;
  },
): Promise<MitsubishiFreezeFrameResult> {
  const { txCanId, rxCanId, dtcCode, preferUds, signals, failureType } = options;
  const hasUdsSignals = signals.some((s) => s.service === 0x19);
  const useUds = preferUds || (hasUdsSignals && !signals.some((s) => s.service === 0x12));

  if (useUds) {
    const req = buildUdsSnapshotRequest(dtcCode, failureType ?? 0x00);
    if (!req) {
      return { dtcCode, protocol: "uds", requestHex: "", rawHex: null, readings: [], note: "Некорректный код DTC" };
    }
    try {
      await session.sendUds("6", txCanId, rxCanId, "10 03", false);
    } catch {
      /* some UDS modules answer 19 04 in default session */
    }
    try {
      const { parsed, raw } = await session.sendUds("6", txCanId, rxCanId, req, false);
      const rawHex = raw.replace(/>/g, "").replace(/\s+/g, " ").trim() || null;
      if (parsed.kind === "positive") {
        const readings = decodeUdsSnapshotPayload(parsed.payload, signals);
        return {
          dtcCode,
          protocol: "uds",
          requestHex: req,
          rawHex,
          readings,
          ...(readings.length === 0 ? { note: "Снимок получен, но совпадающих DID в каталоге нет" } : {}),
        };
      }
      return {
        dtcCode,
        protocol: "uds",
        requestHex: req,
        rawHex,
        readings: [],
        note: parsed.kind === "negative" ? `Отказ блока: ${parsed.nrcText ?? "NRC"}` : "Нет ответа на 19 04",
      };
    } finally {
      try {
        await session.sendUds("6", txCanId, rxCanId, "10 01", false);
      } catch {
        /* ignore */
      }
    }
  }

  // KWP2000-CAN Service 12
  try {
    await session.sendUds("6", txCanId, rxCanId, "10 92", false);
  } catch {
    try {
      await session.sendUds("6", txCanId, rxCanId, "10 C0", false);
    } catch {
      /* continue */
    }
  }
  const requests = buildKwpFreezeFrameRequests(dtcCode);
  let lastReq = requests[0]!;
  let lastRaw: string | null = null;
  let lastNote = "Стоп-кадр не сохранён в блоке";
  try {
    for (const req of requests) {
      lastReq = req;
      try {
        const { parsed, raw } = await session.sendUds("6", txCanId, rxCanId, req, false);
        lastRaw = raw.replace(/>/g, "").replace(/\s+/g, " ").trim() || null;
        if (parsed.kind === "positive" && parsed.payload.length >= 4) {
          const readings = decodeKwpFreezeFramePayload(parsed.payload, signals);
          return {
            dtcCode,
            protocol: "kwp",
            requestHex: req,
            rawHex: lastRaw,
            readings,
            ...(readings.length === 0 ? { note: "Ответ 52 получен, но поля стоп-кадра пустые" } : {}),
          };
        }
        if (parsed.kind === "negative") {
          lastNote = `Отказ блока (${req}): ${parsed.nrcText ?? "NRC"}`;
        }
      } catch {
        /* try next frame format */
      }
    }
    return {
      dtcCode,
      protocol: "kwp",
      requestHex: lastReq,
      rawHex: lastRaw,
      readings: [],
      note: lastNote,
    };
  } finally {
    try {
      await session.sendUds("6", txCanId, rxCanId, "10 81", false);
    } catch {
      /* ignore */
    }
  }
}

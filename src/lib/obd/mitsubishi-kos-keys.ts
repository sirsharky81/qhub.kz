import type { ObdBleSession } from "./obd-session";

/**
 * Mitsubishi KOS/OSS Key Registration protocol (`fid=11008`, MUT-III SE).
 *
 * Verified directly from:
 * - `KOSOSS_99880010.exdf` (CAN `773→774`, KWP2000 over ISO-TP 500 kbps)
 * - `GAS_02640000.exdf` (CAN `7E0→7E8`, Engine ECU SKC sync `31 06`)
 * - `MutDiag.dll` (`KOSFOBRegistration` + PIN encoder `0x060004E7`, mode=1)
 * - `Message/MsgE.xml` (`fid=401000837`)
 */

export const KOS_TX_HEX = "773";
export const KOS_RX_HEX = "774";
export const ENGINE_TX_HEX = "7E0";
export const ENGINE_RX_HEX = "7E8";

/**
 * Per-nibble offsets used by `MutDiag.dll` (`0x060004E7`, mode=1) to obfuscate
 * the 4-hex-digit KOS password before transmitting in `31 2B` / `31 2C`.
 * Example: `"8A42"` -> `C8 2A 74 12`.
 */
export const KOS_PIN_OFFSETS = [0xc0, 0x20, 0x70, 0x10] as const;

export const KOS_MAX_KEYS = 4;
export const KOS_ADDITIONAL_KEY_WINDOW_SEC = 60;
export const KOS_MIN_BATTERY_VOLTS = 12.2;
export const KOS_RECOMMENDED_BATTERY_VOLTS = 12.5;

export const KOS_DEFAULT_PINS = [
  {
    pin: "8A42",
    label: "8A42 — стандартный заводской (Outlander III, Pajero Sport III, ASX, Eclipse Cross, Lancer X)",
  },
  {
    pin: "0146",
    label: "0146 — альтернативный заводской (часть Pajero Sport III / L200)",
  },
] as const;

export type KosKeyStatusSeverity = "ok" | "retry" | "fatal" | "lockout";

export interface KosKeyStatusInfo {
  code: number;
  hex: string;
  ok: boolean;
  severity: KosKeyStatusSeverity;
  titleRu: string;
  hintRu: string;
}

export interface KosPreflightReport {
  batteryVolts: number | null;
  batteryLow: boolean;
  kosResponded: boolean;
  sessionEntered: boolean;
  igOnConfirmed: boolean;
  vin: string | null;
  registeredKeyCount: number | null;
  flags6dHex: string | null;
  flags6eHex: string | null;
  warnings: string[];
  rawLog: string[];
}

export interface KosStepResult {
  step: "security_check" | "first_key" | "additional_key" | "finish";
  ok: boolean;
  status: KosKeyStatusInfo | null;
  commandHex: string;
  responseHex: string | null;
  engineSyncOk?: boolean;
  registeredKeyCount?: number | null;
  noteRu: string;
  rawLog: string[];
}

function toHex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

function formatBytesHex(bytes: number[]): string {
  return bytes.map((b) => toHex2(b)).join(" ");
}

function formatRaw(raw: string): string | null {
  const cleaned = raw.replace(/>/g, "").replace(/\s+/g, " ").trim();
  return cleaned || null;
}

/**
 * Normalizes a 4-character HEX KOS password (e.g. `" 8a 42 "` -> `"8A42"`).
 * Throws a user-friendly Russian error if invalid.
 */
export function normalizeKosPin(input: string): string {
  const clean = input.replace(/\s+/g, "").toUpperCase();
  if (!/^[0-9A-F]{4}$/.test(clean)) {
    throw new Error("PIN-код должен состоять ровно из 4 HEX-символов (0–9, A–F), например 8A42.");
  }
  return clean;
}

/**
 * Normalizes optional 6-character HEX Security Code (3 bytes).
 * Defaults to `"000000"` (Password-only mode when an existing registered key is present).
 */
export function normalizeKosSecurityCode(input?: string | null): string {
  const clean = (input ?? "").replace(/\s+/g, "").toUpperCase();
  if (!clean) return "000000";
  if (!/^[0-9A-F]{6}$/.test(clean)) {
    throw new Error("Security Code должен состоять из 6 HEX-символов (3 байта) или оставаться пустым.");
  }
  return clean;
}

/**
 * Encodes a 4-char HEX KOS PIN using the exact `MutDiag.dll` (`0x060004E7`, mode=1)
 * nibble-offset transform: `[0xC0, 0x20, 0x70, 0x10]`.
 *
 * Example: `encodeMitsubishiKosPin("8A42") === "C82A7412"`.
 */
export function encodeMitsubishiKosPin(pinHex: string): string {
  const clean = normalizeKosPin(pinHex);
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    const nibble = Number.parseInt(clean[i]!, 16);
    out.push(toHex2(nibble + KOS_PIN_OFFSETS[i]!));
  }
  return out.join("");
}

/**
 * Builds the 9-byte KWP `31 2B` (1st existing key) or `31 2C` (2nd..4th additional key)
 * request frame as spaced hex string for `ObdBleSession.sendUds`.
 */
export function buildKosKeyRegisterFrame(
  kind: "first" | "additional",
  pinHex: string,
  securityCodeHex?: string | null,
): string {
  const sub = kind === "first" ? "2B" : "2C";
  const encodedPin = encodeMitsubishiKosPin(pinHex);
  const secCode = normalizeKosSecurityCode(securityCodeHex);
  const full = `31${sub}${encodedPin}${secCode}`;
  return full.match(/.{1,2}/g)!.join(" ");
}

/**
 * Decodes the KOS routine status byte (`byte_pos=4` on `31 09`/`31 2B`/`31 2C`,
 * `byte_pos=6` on `31 0A`) per `KOSOSS_99880010.exdf` and `MsgE.xml` (`fid=401000837`).
 */
export function decodeKosKeyStatusByte(code: number): KosKeyStatusInfo {
  const b = code & 0xff;
  const hex = `0x${toHex2(b)}`;

  switch (b) {
    case 0x01:
      return {
        code: b,
        hex,
        ok: true,
        severity: "ok",
        titleRu: "Операция выполнена успешно",
        hintRu: "Блок KOS подтвердил ключ.",
      };
    case 0x00:
      return {
        code: b,
        hex,
        ok: false,
        severity: "retry",
        titleRu: "Нет связи с ключом ($00)",
        hintRu:
          "Ключ не обнаружен. Поднесите ключ логотипом вплотную к кнопке START (или вставьте в слот KEY SLOT) и уберите остальные ключи из салона.",
      };
    case 0x02:
      return {
        code: b,
        hex,
        ok: false,
        severity: "retry",
        titleRu: "Таймаут обмена SKC ($02)",
        hintRu: "Превышено время обмена кодом безопасности с блоком KOS. Повторите шаг.",
      };
    case 0x03:
      return {
        code: b,
        hex,
        ok: false,
        severity: "fatal",
        titleRu: "Несовпадение SKC ($03)",
        hintRu: "Код безопасности (SKC) ключа не совпадает с блоком KOS / ЭБУ двигателя.",
      };
    case 0x04:
      return {
        code: b,
        hex,
        ok: false,
        severity: "retry",
        titleRu: "Ошибка получения SKC ($04)",
        hintRu: "Не удалось получить SKC или блок находится в начальном состоянии. Проверьте связь с ЭБУ двигателя.",
      };
    case 0x05:
      return {
        code: b,
        hex,
        ok: false,
        severity: "fatal",
        titleRu: "Чужой / заблокированный ключ ($05)",
        hintRu:
          "Этот ключ уже прописан в другой автомобиль. Для Mitsubishi KOS нужен новый чистый или обнулённый (virginized) ключ.",
      };
    case 0x07:
      return {
        code: b,
        hex,
        ok: false,
        severity: "fatal",
        titleRu: "Ошибка записи EEPROM ($07)",
        hintRu: "Проверьте напряжение АКБ (рекомендуется ≥ 12.5 В) и стабильность контакта адаптера.",
      };
    case 0x81:
      return {
        code: b,
        hex,
        ok: false,
        severity: "retry",
        titleRu: "Ошибка данных ключа KOS ($81)",
        hintRu: "Проверьте тип/частоту ключа (PCF7952/HITAG2/3) и поднесите его вплотную к кнопке START.",
      };
    case 0x8a:
    case 0x8b:
      return {
        code: b,
        hex,
        ok: false,
        severity: "lockout",
        titleRu: `Неверный PIN-код (${hex})`,
        hintRu:
          "ОСТОРОЖНО: не подбирайте PIN наугад! После серии неверных попыток блок KOS блокируется на 16 минут при включённом зажигании.",
      };
    case 0x8c:
    case 0x8d:
    case 0x8e:
    case 0x8f:
      return {
        code: b,
        hex,
        ok: false,
        severity: "fatal",
        titleRu: `Требуется или неверен Security Code (${hex})`,
        hintRu:
          "Блок запросил 6-значный Security Code (обычно при утере всех ключей или после замены блока KOS).",
      };
    default:
      return {
        code: b,
        hex,
        ok: false,
        severity: "retry",
        titleRu: `Неизвестный статус блока KOS (${hex})`,
        hintRu: "Проверьте журнал обмена и условия процедуры (зажигание IG-ON, селектор P/N, напряжение АКБ).",
      };
  }
}

/**
 * Extracts ASCII VIN from `1A 90` positive response payload (after `0x5A`).
 * Payload starts with `0x90`, followed by 17 ASCII bytes.
 */
export function parseKosVinFrom1A90(payload: number[]): string | null {
  const start = payload[0] === 0x90 ? 1 : 0;
  const slice = payload.slice(start, start + 17);
  if (slice.length < 17) return null;
  const text = String.fromCharCode(...slice)
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase();
  return text.length === 17 ? text : null;
}

/**
 * Extracts registered key count (0..4) from `21 61` positive response payload (after `0x61`).
 */
export function parseKosKeyCountFrom2161(payload: number[]): number | null {
  if (payload.length < 2) return null;
  const raw = payload[0] === 0x61 ? payload[1]! : payload[0]!;
  if (raw <= 8) return raw;
  const lowNibble = raw & 0x0f;
  return lowNibble <= 8 ? lowNibble : null;
}

/**
 * Extracts the status byte from `31 09`, `31 0A`, `31 2B`, `31 2C` positive response payload.
 * In `KOSOSS_99880010.exdf`, `byte_pos` is 0-based including SID `0x71`, so `payload[bytePos - 1]`
 * corresponds to EXDF `byte_pos`.
 */
export function extractKosRoutineStatusByte(payload: number[], expectedBytePos: number): number | null {
  const idx = expectedBytePos - 1;
  if (idx >= 0 && idx < payload.length) {
    return payload[idx]!;
  }
  // Some KOS revisions return compact 2- or 3-byte positive reply `[sub, status]`
  if (payload.length >= 2) {
    return payload[payload.length - 1]!;
  }
  return null;
}

function parseBatteryVoltsFromAtrv(raw: string): number | null {
  const match = raw.match(/(\d+(?:\.\d+)?)\s*V/i);
  if (!match) return null;
  const num = Number.parseFloat(match[1]!);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
}

/**
 * Step 1: Pre-flight check on KOS (`773→774`).
 * Reads battery voltage (`ATRV`), enters KWP session `10 92`, sends `31 30 30` (IG-ON / reg mode),
 * reads VIN (`1A 90`), registered key count (`21 61`), and security flags (`21 6D`, `21 6E`).
 */
export async function runKosPreflightCheck(session: ObdBleSession): Promise<KosPreflightReport> {
  const rawLog: string[] = [];
  const warnings: string[] = [];

  let batteryVolts: number | null = null;
  try {
    const elm = session.getElm();
    if (elm) {
      const atrv = await elm.sendCommand("ATRV", 3000);
      batteryVolts = parseBatteryVoltsFromAtrv(atrv);
      rawLog.push(`ATRV -> ${formatRaw(atrv) ?? "—"}`);
    }
  } catch {
    rawLog.push("ATRV -> ошибка чтения");
  }

  const batteryLow = batteryVolts !== null && batteryVolts < KOS_MIN_BATTERY_VOLTS;
  if (batteryLow) {
    warnings.push(
      `Низкое напряжение АКБ (${batteryVolts?.toFixed(1)} В). Подключите зарядное устройство (рекомендуется ≥ ${KOS_RECOMMENDED_BATTERY_VOLTS} В).`,
    );
  } else if (batteryVolts !== null && batteryVolts < KOS_RECOMMENDED_BATTERY_VOLTS) {
    warnings.push(
      `Напряжение АКБ ${batteryVolts.toFixed(1)} В — на грани нормы. Желательно подключить зарядное устройство.`,
    );
  }

  let sessionEntered = false;
  let kosResponded = false;
  try {
    const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "10 92", false);
    rawLog.push(`773 10 92 -> ${formatRaw(res.raw) ?? "NO DATA"}`);
    if (res.parsed.kind === "positive") {
      sessionEntered = true;
      kosResponded = true;
    } else if (res.parsed.kind === "negative") {
      kosResponded = true;
      warnings.push(`Блок KOS отклонил 10 92: ${res.parsed.nrcText ?? "NRC"}`);
    }
  } catch (err) {
    rawLog.push(`773 10 92 -> ERR: ${err instanceof Error ? err.message : String(err)}`);
  }

  let igOnConfirmed = false;
  if (kosResponded) {
    try {
      const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "31 30 30", false);
      rawLog.push(`773 31 30 30 -> ${formatRaw(res.raw) ?? "NO DATA"}`);
      igOnConfirmed = res.parsed.kind === "positive";
      if (res.parsed.kind === "negative") {
        warnings.push(
          `Режим регистрации (31 30 30): отказ ${res.parsed.nrcText ?? "NRC"}. Убедитесь, что зажигание IG-ON, двигатель заглушен, селектор P/N.`,
        );
      }
    } catch {
      rawLog.push("773 31 30 30 -> нет ответа");
    }
  }

  let vin: string | null = null;
  let registeredKeyCount: number | null = null;
  let flags6dHex: string | null = null;
  let flags6eHex: string | null = null;

  if (kosResponded) {
    try {
      const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "1A 90", false);
      rawLog.push(`773 1A 90 -> ${formatRaw(res.raw) ?? "NO DATA"}`);
      if (res.parsed.kind === "positive") {
        vin = parseKosVinFrom1A90(res.parsed.payload);
      }
    } catch {
      rawLog.push("773 1A 90 -> нет ответа");
    }

    try {
      const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "21 61", false);
      rawLog.push(`773 21 61 -> ${formatRaw(res.raw) ?? "NO DATA"}`);
      if (res.parsed.kind === "positive") {
        registeredKeyCount = parseKosKeyCountFrom2161(res.parsed.payload);
      }
    } catch {
      rawLog.push("773 21 61 -> нет ответа");
    }

    try {
      const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "21 6D", false);
      rawLog.push(`773 21 6D -> ${formatRaw(res.raw) ?? "NO DATA"}`);
      if (res.parsed.kind === "positive") {
        flags6dHex = formatBytesHex(res.parsed.payload);
      }
    } catch {
      rawLog.push("773 21 6D -> нет ответа");
    }

    try {
      const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "21 6E", false);
      rawLog.push(`773 21 6E -> ${formatRaw(res.raw) ?? "NO DATA"}`);
      if (res.parsed.kind === "positive") {
        flags6eHex = formatBytesHex(res.parsed.payload);
      }
    } catch {
      rawLog.push("773 21 6E -> нет ответа");
    }
  } else {
    warnings.push("Блок KOS (773→774) не отвечает. Проверьте зажигание IG-ON и подключение vLinker.");
  }

  if (registeredKeyCount !== null && registeredKeyCount >= KOS_MAX_KEYS) {
    warnings.push(
      `В памяти уже ${registeredKeyCount} из ${KOS_MAX_KEYS} ключей. Перерегистрация перезапишет список — подготовьте все нужные ключи (макс. 4).`,
    );
  }
  if (kosResponded && !vin) {
    warnings.push("VIN в блоке KOS не прочитан — убедитесь, что блок не новый/не сброшенный.");
  }

  return {
    batteryVolts,
    batteryLow,
    kosResponded,
    sessionEntered,
    igOnConfirmed,
    vin,
    registeredKeyCount,
    flags6dHex,
    flags6eHex,
    warnings,
    rawLog,
  };
}

/**
 * Step 2: Security Info Check with the existing registered key in KEY SLOT / held to START button.
 * Executes: `773: 10 92` -> `31 09` -> `31 0A` -> `7E0: 10 92` -> `31 06` (Engine SKC sync).
 */
export async function runKosSecurityInfoCheck(session: ObdBleSession): Promise<KosStepResult> {
  const rawLog: string[] = [];

  try {
    const s = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "10 92", false);
    rawLog.push(`773 10 92 -> ${formatRaw(s.raw) ?? "NO DATA"}`);
  } catch {
    /* continue */
  }

  const r09 = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "31 09", false);
  const r09Hex = formatRaw(r09.raw);
  rawLog.push(`773 31 09 -> ${r09Hex ?? "NO DATA"}`);

  if (r09.parsed.kind !== "positive") {
    return {
      step: "security_check",
      ok: false,
      status: null,
      commandHex: "31 09",
      responseHex: r09Hex,
      noteRu:
        r09.parsed.kind === "negative"
          ? `Блок KOS отклонил проверку ключа (31 09): ${r09.parsed.nrcText ?? "NRC"}`
          : "Нет ответа от блока KOS на 31 09.",
      rawLog,
    };
  }

  const code09 = extractKosRoutineStatusByte(r09.parsed.payload, 4);
  if (code09 !== null && code09 !== 0x01) {
    const status = decodeKosKeyStatusByte(code09);
    return {
      step: "security_check",
      ok: false,
      status,
      commandHex: "31 09",
      responseHex: r09Hex,
      noteRu: `${status.titleRu}. ${status.hintRu}`,
      rawLog,
    };
  }

  const r0a = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "31 0A", false);
  const r0aHex = formatRaw(r0a.raw);
  rawLog.push(`773 31 0A -> ${r0aHex ?? "NO DATA"}`);

  if (r0a.parsed.kind === "positive") {
    const code0a = extractKosRoutineStatusByte(r0a.parsed.payload, 6);
    if (code0a !== null && code0a !== 0x01) {
      const status = decodeKosKeyStatusByte(code0a);
      return {
        step: "security_check",
        ok: false,
        status,
        commandHex: "31 0A",
        responseHex: r0aHex,
        noteRu: `${status.titleRu}. ${status.hintRu}`,
        rawLog,
      };
    }
  } else if (r0a.parsed.kind === "negative") {
    return {
      step: "security_check",
      ok: false,
      status: null,
      commandHex: "31 0A",
      responseHex: r0aHex,
      noteRu: `Блок KOS отклонил 31 0A: ${r0a.parsed.nrcText ?? "NRC"}`,
      rawLog,
    };
  }

  // Synchronize SKC with Engine ECU (7E0 -> 7E8: 10 92 -> 31 06)
  let engineSyncOk = false;
  try {
    const engSess = await session.sendUds("6", ENGINE_TX_HEX, ENGINE_RX_HEX, "10 92", false);
    rawLog.push(`7E0 10 92 -> ${formatRaw(engSess.raw) ?? "NO DATA"}`);
    const eng06 = await session.sendUds("6", ENGINE_TX_HEX, ENGINE_RX_HEX, "31 06", false);
    rawLog.push(`7E0 31 06 -> ${formatRaw(eng06.raw) ?? "NO DATA"}`);
    engineSyncOk = eng06.parsed.kind === "positive";
  } catch (err) {
    rawLog.push(`7E0 31 06 -> ERR: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    step: "security_check",
    ok: true,
    status: decodeKosKeyStatusByte(0x01),
    commandHex: "31 09 / 31 0A / 7E0:31 06",
    responseHex: r0aHex ?? r09Hex,
    engineSyncOk,
    noteRu: engineSyncOk
      ? "Проверка безопасности пройдена, синхронизация SKC с ЭБУ двигателя выполнена. Можно прописывать 1-й (рабочий) ключ."
      : "Проверка ключа KOS пройдена (ЭБУ двигателя не подтвердил 31 06 — на части дизелей/ЭБУ это допустимо). Можно переходить к шагу 1-го ключа.",
    rawLog,
  };
}

/**
 * Step 3 & 4: Registers either the 1st (existing) key (`31 2B`) or an additional 2nd..4th key (`31 2C`).
 */
export async function registerKosKey(
  session: ObdBleSession,
  kind: "first" | "additional",
  pinHex: string,
  securityCodeHex?: string | null,
): Promise<KosStepResult> {
  const rawLog: string[] = [];
  const commandHex = buildKosKeyRegisterFrame(kind, pinHex, securityCodeHex);
  const stepName = kind === "first" ? "first_key" : "additional_key";

  try {
    const s = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "10 92", false);
    rawLog.push(`773 10 92 -> ${formatRaw(s.raw) ?? "NO DATA"}`);
  } catch {
    /* keep going */
  }

  const res = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, commandHex, false);
  const responseHex = formatRaw(res.raw);
  // Mask PIN bytes in log so raw PIN is not casually leaked if screenshot is shared
  const maskedCmd = `${commandHex.slice(0, 5)} [PIN] ${commandHex.slice(18)}`;
  rawLog.push(`773 ${maskedCmd} -> ${responseHex ?? "NO DATA"}`);

  if (res.parsed.kind !== "positive") {
    return {
      step: stepName,
      ok: false,
      status: null,
      commandHex: maskedCmd,
      responseHex,
      noteRu:
        res.parsed.kind === "negative"
          ? `Блок KOS отклонил прописку (${kind === "first" ? "31 2B" : "31 2C"}): ${res.parsed.nrcText ?? "NRC"}`
          : `Нет ответа блока KOS на ${kind === "first" ? "31 2B" : "31 2C"}.`,
      rawLog,
    };
  }

  const statusByte = extractKosRoutineStatusByte(res.parsed.payload, 4);
  if (statusByte !== null && statusByte !== 0x01) {
    const status = decodeKosKeyStatusByte(statusByte);
    return {
      step: stepName,
      ok: false,
      status,
      commandHex: maskedCmd,
      responseHex,
      noteRu: `${status.titleRu}. ${status.hintRu}`,
      rawLog,
    };
  }

  // Read updated registered key count via 21 61
  let registeredKeyCount: number | null = null;
  try {
    const cnt = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "21 61", false);
    rawLog.push(`773 21 61 -> ${formatRaw(cnt.raw) ?? "NO DATA"}`);
    if (cnt.parsed.kind === "positive") {
      registeredKeyCount = parseKosKeyCountFrom2161(cnt.parsed.payload);
    }
  } catch {
    /* optional readback */
  }

  return {
    step: stepName,
    ok: true,
    status: decodeKosKeyStatusByte(0x01),
    commandHex: maskedCmd,
    responseHex,
    registeredKeyCount,
    noteRu:
      kind === "first"
        ? `1-й (рабочий) ключ прописан! У вас есть ${KOS_ADDITIONAL_KEY_WINDOW_SEC} секунд, чтобы убрать его и поднести 2-й (новый) ключ к кнопке START.`
        : `Дополнительный ключ успешно прописан!${registeredKeyCount !== null ? ` Всего ключей в памяти KOS: ${registeredKeyCount}.` : ""}`,
    rawLog,
  };
}

/**
 * Step 5: Reads final key count (`21 61`) and closes diagnostic session (`10 81`).
 */
export async function finishKosRegistration(session: ObdBleSession): Promise<KosStepResult> {
  const rawLog: string[] = [];
  let registeredKeyCount: number | null = null;

  try {
    const cnt = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "21 61", false);
    rawLog.push(`773 21 61 -> ${formatRaw(cnt.raw) ?? "NO DATA"}`);
    if (cnt.parsed.kind === "positive") {
      registeredKeyCount = parseKosKeyCountFrom2161(cnt.parsed.payload);
    }
  } catch {
    rawLog.push("773 21 61 -> нет ответа");
  }

  let exitRaw: string | null = null;
  try {
    const exit = await session.sendUds("6", KOS_TX_HEX, KOS_RX_HEX, "10 81", false);
    exitRaw = formatRaw(exit.raw);
    rawLog.push(`773 10 81 -> ${exitRaw ?? "NO DATA"}`);
  } catch {
    rawLog.push("773 10 81 -> нет ответа");
  }

  return {
    step: "finish",
    ok: true,
    status: decodeKosKeyStatusByte(0x01),
    commandHex: "21 61 / 10 81",
    responseHex: exitRaw,
    registeredKeyCount,
    noteRu:
      registeredKeyCount !== null
        ? `Сессия завершена. В памяти KOS зарегистрировано ключей: ${registeredKeyCount}. Выключите зажигание, подождите 5 секунд и проверьте запуск двигателя и кнопки ЦЗ на каждом ключе.`
        : "Сессия завершена (10 81). Выключите зажигание, подождите 5 секунд и проверьте оба ключа.",
    rawLog,
  };
}

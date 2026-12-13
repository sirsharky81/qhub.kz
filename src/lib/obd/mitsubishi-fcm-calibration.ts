import type { ObdBleSession } from "./obd-session";

export const FCM_TX_HEX = "718";
export const FCM_RX_HEX = "719";

export type FcmCalibrationModeNumber = 1 | 2 | 3;

export interface FcmCalibrationModeSpec {
  mode: FcmCalibrationModeNumber;
  /** Exact MUT-III SE KWP 0x30 command (`ACCSFCM_4B080002.exdf` fid=60000 qual_id=220). */
  commandHex: string;
  mirrorAngleRu: string;
  titleRu: string;
  hintRu: string;
}

export const FCM_CALIBRATION_MODES: readonly FcmCalibrationModeSpec[] = [
  {
    mode: 1,
    commandHex: "30 01 07 20",
    mirrorAngleRu: "вперёд (−2°)",
    titleRu: "Mode 1 · Зеркало вперёд (−2°)",
    hintRu:
      "Наклоните зеркало мишени MB993007 вперёд (−2°). Выполнение Mode 1 инициализирует FCM-ECU (замигает индикатор FCM OFF).",
  },
  {
    mode: 2,
    commandHex: "30 01 07 10",
    mirrorAngleRu: "вертикально (0°)",
    titleRu: "Mode 2 · Зеркало вертикально (0°)",
    hintRu: "Установите зеркало мишени MB993007 строго вертикально (0°) и запустите Mode 2.",
  },
  {
    mode: 3,
    commandHex: "30 01 07 08",
    mirrorAngleRu: "назад (+2°)",
    titleRu: "Mode 3 · Зеркало назад (+2°)",
    hintRu: "Наклоните зеркало мишени MB993007 назад (+2°) и запустите Mode 3, затем проверьте обороты винтов (0.00).",
  },
] as const;

export type FcmCalibrationOutcome = "ok" | "adjust_screws" | "failed_8" | "in_progress";

export interface FcmAlignmentStatus {
  /** `21 07` bytePos 12 bit 4 (`qual_id=83`): Alignment complete flag. */
  complete: boolean;
  /** `21 07` bytePos 12 bit 3 (`qual_id=84`, Item No.59): Alignment (Mode1). */
  mode1Done: boolean;
  /** `21 07` bytePos 12 bit 2 (`qual_id=85`, Item No.60): Alignment (Mode2). */
  mode2Done: boolean;
  /** `21 07` bytePos 12 bit 1 (`qual_id=86`, Item No.61): Alignment (Mode3). */
  mode3Done: boolean;
  /** `21 07` bytePos 10 (`qual_id=89`, Item No.57): `raw * 0.25 - 8`, normal `0.00`, fail `8.00`. */
  verticalScrewTurns: number;
  /** `21 07` bytePos 11 (`qual_id=88`, Item No.58): `raw * 0.25 - 8`, normal `0.00`, fail `8.00`. */
  horizontalScrewTurns: number;
  /** `21 07` bytePos 2..5 (`qual_id=91`): IEEE-754 float32 BE. */
  verticalMeasuredDeg: number | null;
  /** `21 07` bytePos 6..9 (`qual_id=90`): IEEE-754 float32 BE. */
  horizontalMeasuredDeg: number | null;
  outcome: FcmCalibrationOutcome;
  summaryRu: string;
}

export interface FcmCalibrationStepResult {
  mode: FcmCalibrationModeNumber;
  commandHex: string;
  success: boolean;
  responseHex: string | null;
  status: FcmAlignmentStatus | null;
  noteRu: string;
}

function readFloat32Be(bytes: number[], offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  for (let i = 0; i < 4; i++) view.setUint8(i, bytes[offset + i]! & 0xff);
  const val = view.getFloat32(0, false);
  if (!Number.isFinite(val) || Math.abs(val) > 180) return null;
  return Number(val.toFixed(2));
}

/**
 * Decodes `21 07` positive response payload (bytes after `0x61`, where `payload[0] === 0x07`)
 * per `ACCSFCM_4B080002.exdf` (`fid=60000`, `qual_id` 83..91) and MSB-16X35-001.
 */
export function decodeFcmAlignment2107(payload: number[]): FcmAlignmentStatus | null {
  if (payload.length < 12) return null;
  const flags = payload[11]!;
  const complete = ((flags >> 4) & 1) === 1;
  const mode1Done = ((flags >> 3) & 1) === 1;
  const mode2Done = ((flags >> 2) & 1) === 1;
  const mode3Done = ((flags >> 1) & 1) === 1;

  const verticalScrewTurns = Number((payload[9]! * 0.25 - 8).toFixed(2));
  const horizontalScrewTurns = Number((payload[10]! * 0.25 - 8).toFixed(2));
  const verticalMeasuredDeg = readFloat32Be(payload, 1);
  const horizontalMeasuredDeg = readFloat32Be(payload, 5);

  const allModesDone = mode1Done && mode2Done && mode3Done;
  let outcome: FcmCalibrationOutcome = "in_progress";
  let summaryRu = "Выполните последовательно Mode 1 (−2°) → Mode 2 (0°) → Mode 3 (+2°).";

  if (allModesDone && (verticalScrewTurns === 8 || horizontalScrewTurns === 8)) {
    outcome = "failed_8";
    summaryRu =
      "Ошибка калибровки (8.00): проверьте положение мишени MB993007 (1070 мм, ось, высота центра радара) и повторите с шага 1.";
  } else if (allModesDone && verticalScrewTurns === 0 && horizontalScrewTurns === 0) {
    outcome = "ok";
    summaryRu = "Калибровка радара завершена успешно (0.00 / 0.00). Индикатор FCM OFF должен погаснуть.";
  } else if (allModesDone) {
    outcome = "adjust_screws";
    const parts: string[] = [];
    if (verticalScrewTurns !== 0) {
      parts.push(`вертикальный винт: ${verticalScrewTurns > 0 ? "+" : ""}${verticalScrewTurns.toFixed(2)} об.`);
    }
    if (horizontalScrewTurns !== 0) {
      parts.push(`горизонтальный винт: ${horizontalScrewTurns > 0 ? "+" : ""}${horizontalScrewTurns.toFixed(2)} об.`);
    }
    summaryRu = `Подкрутите винты радара (Torx T20): ${parts.join(", ")}, затем повторите с Mode 1 (−2°).`;
  } else if (mode1Done && mode2Done) {
    summaryRu = "Mode 1 и Mode 2 выполнены (Done). Наклоните зеркало назад (+2°) и запустите Mode 3.";
  } else if (mode1Done) {
    summaryRu = "Mode 1 выполнен (Done). Установите зеркало вертикально (0°) и запустите Mode 2.";
  }

  return {
    complete,
    mode1Done,
    mode2Done,
    mode3Done,
    verticalScrewTurns,
    horizontalScrewTurns,
    verticalMeasuredDeg,
    horizontalMeasuredDeg,
    outcome,
    summaryRu,
  };
}

export async function readFcmAlignmentStatus(
  session: ObdBleSession,
  txCanId = FCM_TX_HEX,
  rxCanId = FCM_RX_HEX,
): Promise<FcmAlignmentStatus | null> {
  try {
    await session.sendUds("6", txCanId, rxCanId, "10 92", false);
  } catch {
    /* some revisions answer 21 07 without explicit 10 92 */
  }
  const { parsed } = await session.sendUds("6", txCanId, rxCanId, "21 07", false);
  if (parsed.kind !== "positive") return null;
  return decodeFcmAlignment2107(parsed.payload);
}

export async function executeFcmCalibrationMode(
  session: ObdBleSession,
  mode: FcmCalibrationModeNumber,
  txCanId = FCM_TX_HEX,
  rxCanId = FCM_RX_HEX,
): Promise<FcmCalibrationStepResult> {
  const spec = FCM_CALIBRATION_MODES.find((m) => m.mode === mode)!;
  try {
    await session.sendUds("6", txCanId, rxCanId, "10 92", false);
  } catch {
    /* proceed */
  }
  const { parsed, raw } = await session.sendUds("6", txCanId, rxCanId, spec.commandHex, false);
  const responseHex = raw.replace(/>/g, "").replace(/\s+/g, " ").trim() || null;

  if (parsed.kind !== "positive") {
    return {
      mode,
      commandHex: spec.commandHex,
      success: false,
      responseHex,
      status: null,
      noteRu:
        parsed.kind === "negative"
          ? `Отказ блока на Mode ${mode}: ${parsed.nrcText ?? "NRC"}`
          : `Нет ответа блока на Mode ${mode} (${spec.commandHex})`,
    };
  }

  // Wait briefly for radar measurement then read 21 07 status
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  let status: FcmAlignmentStatus | null = null;
  try {
    const read = await session.sendUds("6", txCanId, rxCanId, "21 07", false);
    if (read.parsed.kind === "positive") {
      status = decodeFcmAlignment2107(read.parsed.payload);
    }
  } catch {
    /* optional readback */
  }

  const modeDone =
    mode === 1 ? status?.mode1Done : mode === 2 ? status?.mode2Done : status?.mode3Done;
  const noteRu = status
    ? modeDone
      ? `Mode ${mode}: Done. ${status.summaryRu}`
      : `Mode ${mode}: Not done — проверьте положение/угол зеркала мишени MB993007 и повторите Mode ${mode}.`
    : `Команда Mode ${mode} (${spec.commandHex}) принята блоком.`;

  return {
    mode,
    commandHex: spec.commandHex,
    success: true,
    responseHex,
    status,
    noteRu,
  };
}

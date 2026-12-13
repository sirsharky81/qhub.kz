import type { CatalogMutStep } from "@/lib/etacs-coding/diag-catalog";
import type { Elm327Client } from "./elm327";
import { parseUdsResponse } from "./uds";
import { openMitsubishiKwpSession } from "./mitsubishi-modules";

export interface MitsubishiCatalogMutExecutionResult {
  stepId: string;
  nameRu: string;
  txHex: string;
  rxHex: string;
  success: boolean;
  requestHex: string;
  steps: string[];
  responseHex?: string | null;
}

const UDS_16BIT_DID_SIDS = new Set([0x22, 0x2e, 0x2f]);

export function buildCatalogMutRequestHex(
  step: Pick<CatalogMutStep, "udsServiceId" | "localId" | "reqMsg" | "inputParam">,
  uploadHex?: string,
  inputValue?: number,
): string | null {
  const sid = step.udsServiceId;
  if (sid == null || sid < 0 || sid > 0xff) return null;
  const body = (uploadHex ?? step.reqMsg).replace(/\s+/g, "").replace(/^0x/i, "");
  const sidHex = sid.toString(16).padStart(2, "0");
  let full: string;
  if (UDS_16BIT_DID_SIDS.has(sid)) {
    const did =
      step.localId != null && step.localId >= 0 ? step.localId.toString(16).padStart(4, "0") : "";
    full = `${sidHex}${did}${body}`;
  } else {
    const lid =
      step.localId != null && step.localId >= 0 ? step.localId.toString(16).padStart(2, "0") : "";
    if (
      sid === 0x21 ||
      sid === 0x30 ||
      sid === 0x31 ||
      sid === 0x32 ||
      sid === 0x33 ||
      sid === 0x3b ||
      sid === 0x1a ||
      sid === 0x14 ||
      sid === 0x18
    ) {
      full = `${sidHex}${lid}${body}`;
    } else {
      full = body.length > 0 ? `${sidHex}${body}` : sidHex;
    }
  }
  if (step.inputParam && inputValue != null && Number.isFinite(inputValue)) {
    // bytePos is 1-based after SID (bytePos=3 -> index 3 in full bytes [SID, LID, b2, b3])
    const byteOffset = step.inputParam.bytePos;
    const byteLen = Math.max(1, step.inputParam.byteLen);
    const valHex = (Math.trunc(inputValue) >>> 0).toString(16).padStart(byteLen * 2, "0").slice(-byteLen * 2);
    const charPos = byteOffset * 2;
    if (charPos + byteLen * 2 <= full.length) {
      full = full.slice(0, charPos) + valHex + full.slice(charPos + byteLen * 2);
    }
  }
  return full;
}

/**
 * Builds the standard `returnControlToECU` (0x00) stop frame for KWP 0x30 or UDS 0x2F actuators,
 * preferring the exact ECU-defined `stopReqHex` from MUT-III `act_type=2/4` when available.
 */
export function buildCatalogMutStopRequestHex(
  step: Pick<CatalogMutStep, "udsServiceId" | "localId" | "stopReqHex">,
): string | null {
  if (step.stopReqHex) {
    const clean = step.stopReqHex.replace(/\s+/g, "").replace(/^0x/i, "");
    if (clean.length >= 4) return clean;
  }
  const sid = step.udsServiceId;
  if (step.localId == null || step.localId < 0) return null;
  if (sid === 0x2f) {
    return `2f${step.localId.toString(16).padStart(4, "0")}00`;
  }
  if (sid === 0x30) {
    return `30${step.localId.toString(16).padStart(2, "0")}00`;
  }
  return null;
}

export interface ExecuteCatalogMutStepOptions {
  txCanId: string;
  rxCanId: string;
  step: CatalogMutStep;
  uploadHex?: string;
  /** Selected value for MUT-III <param_list><type>18</type> input parameter (e.g., Mode1=32). */
  inputValue?: number;
  /** True when the ECU uses UDS (10 03 / 2F / 3E 00) instead of MMC KWP-CAN (10 92 / 30). */
  preferUds?: boolean;
  /** Interactive hold loop: while returning false, keeps sending TesterPresent until stopped or maxHoldMs elapses. */
  shouldStop?: () => boolean;
  /** Maximum safety hold duration in ms for interactive actuator tests (default 15 000 ms). */
  maxHoldMs?: number;
  /** Periodic callback with elapsed seconds during interactive actuator hold. */
  onHoldTick?: (elapsedSec: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

export async function executeCatalogMutStep(
  elm: Elm327Client,
  options: ExecuteCatalogMutStepOptions,
): Promise<MitsubishiCatalogMutExecutionResult> {
  const tx = Number.parseInt(options.txCanId, 16);
  const rx = Number.parseInt(options.rxCanId, 16);
  const requestHex = buildCatalogMutRequestHex(options.step, options.uploadHex, options.inputValue);
  if (!requestHex) {
    throw new Error(`Не удалось собрать диагностический кадр для «${options.step.nameRu}»`);
  }
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const sid = options.step.udsServiceId ?? 0x30;
  const useUdsSession = Boolean(options.preferUds || UDS_16BIT_DID_SIDS.has(sid));
  const openSessionCmd = useUdsSession ? "1003" : "1092";
  const closeSessionCmd = useUdsSession ? "1001" : "1081";
  const steps: string[] = [];

  await openMitsubishiKwpSession(elm, tx, rx, openSessionCmd);
  steps.push(`${options.txCanId}→${options.rxCanId}: сессия ${useUdsSession ? "10 03 (UDS)" : "10 92 (KWP)"}`);

  const raw = await elm.sendPayload(requestHex, sid === 0x3b ? 8_000 : 3_000);
  const cleanRaw = raw.replace(/>/g, "").replace(/\s+/g, " ").trim();
  steps.push(`Запрос ${requestHex.slice(0, 40)}${requestHex.length > 40 ? "…" : ""} → ${cleanRaw.slice(0, 240)}`);
  const parsed = parseUdsResponse(raw, sid);
  const success = parsed.kind === "positive";

  if (!success && parsed.kind === "negative") {
    steps.push(`Отказ: ${parsed.nrcText ?? "NRC"}`);
  }

  const isActuator = (sid === 0x30 || sid === 0x2f) && options.step.actType !== 2 && options.step.actType !== 4;
  if (success && isActuator) {
    const stopHex = buildCatalogMutStopRequestHex(options.step);
    if (options.shouldStop) {
      const maxHoldMs = Math.max(1_000, options.maxHoldMs ?? 15_000);
      const startedAt = Date.now();
      let lastTickSec = 0;
      options.onHoldTick?.(0);
      while (!options.shouldStop() && Date.now() - startedAt < maxHoldMs) {
        await sleep(500);
        if (options.shouldStop()) break;
        const elapsedMs = Date.now() - startedAt;
        const elapsedSec = Math.floor(elapsedMs / 1000);
        if (elapsedSec > lastTickSec) {
          lastTickSec = elapsedSec;
          options.onHoldTick?.(elapsedSec);
          if (elapsedSec % 2 === 0) {
            try {
              await elm.sendPayload("3E00", 800);
            } catch {
              /* ignore keepalive hiccup */
            }
          }
        }
      }
      steps.push(`Удержание завершено (${Math.round((Date.now() - startedAt) / 1000)} с)`);
    } else {
      await sleep(2_500);
    }

    if (stopHex) {
      try {
        const rawStop = await elm.sendPayload(stopHex, 2_000);
        steps.push(`Стоп ${stopHex} → ${rawStop.replace(/>/g, "").replace(/\s+/g, " ").trim().slice(0, 120)}`);
      } catch {
        /* optional */
      }
    }
  }

  try {
    await elm.sendPayload(closeSessionCmd, 700);
  } catch {
    /* leave session */
  }

  return {
    stepId: options.step.id,
    nameRu: options.step.nameRu,
    txHex: options.txCanId,
    rxHex: options.rxCanId,
    success,
    requestHex,
    steps,
    responseHex: cleanRaw || null,
  };
}

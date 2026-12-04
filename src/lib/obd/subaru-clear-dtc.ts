import type { CanProtocol } from "./can-frame";
import type { SubaruCanTargetPair } from "./subaru-ssm4-modules";

export interface SubaruDtcClearSession {
  clearModuleDtcsSafe(
    protocol: CanProtocol,
    txHex: string,
    rxHex: string,
    nTaHex?: string | null,
  ): Promise<string>;
}

export interface SubaruDtcClearResult {
  target: SubaruCanTargetPair;
  message: string;
}

export async function clearFirstSuccessfulSubaruDtcTarget(
  session: SubaruDtcClearSession,
  protocol: CanProtocol,
  candidates: readonly SubaruCanTargetPair[],
): Promise<SubaruDtcClearResult> {
  let lastClearErr: unknown = null;

  for (const pair of candidates) {
    try {
      const message = await session.clearModuleDtcsSafe(
        protocol,
        pair.txHex,
        pair.rxHex,
        pair.nTaHex,
      );
      return { target: pair, message };
    } catch (e) {
      lastClearErr = e;
    }
  }

  if (lastClearErr) throw lastClearErr;
  throw new Error("Нет доступных CAN-адресов для очистки DTC");
}

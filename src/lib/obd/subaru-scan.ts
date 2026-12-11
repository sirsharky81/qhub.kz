import type { ModuleDtcReport, ObdBleSession } from "./obd-session";
import {
  canClearSubaruReport, classifySubaruDtcStatus, getSubaruBlockScanStatus,
  subaruTargetReportKey, type SubaruScanTarget,
} from "./subaru-ssm4-modules";

export function reportsByTarget(reports: readonly ModuleDtcReport[]) {
  return Object.fromEntries(reports.map((r) => [subaruTargetReportKey(r.txHex, r.nTaHex), r]));
}

export async function clearAndVerifySubaruTarget(
  session: Pick<ObdBleSession, "clearModuleDtcsSafe" | "scanAllModuleDtcs">,
  target: SubaruScanTarget,
  report: ModuleDtcReport | undefined,
  stopped: () => boolean,
) {
  if (!canClearSubaruReport(report, target) || stopped()) return null;
  const storedOnly = report.dtcReadService === 0x03;
  await session.clearModuleDtcsSafe("6", report.txHex, report.rxHex, report.nTaHex, "subaru",
    storedOnly ? 0x03 : 0x19);
  if (stopped()) return null;
  const verify = storedOnly ? { ...target, verifyMode03: true } : target;
  const [readback] = await session.scanAllModuleDtcs("6", undefined, stopped, [verify], "subaru");
  if (!readback || subaruTargetReportKey(readback.txHex, readback.nTaHex) !== target.key ||
      readback.rxHex !== report.rxHex || (readback.dtcReadService === 0x03) !== storedOnly) return null;
  return readback;
}

export function subaruScanCsv(
  vin: string | null, targets: readonly SubaruScanTarget[], reports: Record<string, ModuleDtcReport>,
) {
  const rows = [["VIN", "System", "Name", "Target", "RX", "Read status", "DTC", "State",
    "Status byte", "Description", "Remedy", "Part number", "System name", "Raw status"]];
  for (const target of targets) {
    const report = reports[target.key];
    for (const dtc of report?.dtcs.length ? report.dtcs : [null]) {
      rows.push([
        vin ?? "", target.abbr, target.title, target.key, target.rx.toString(16).toUpperCase(),
        getSubaruBlockScanStatus(report), dtc?.code ?? "", dtc ? classifySubaruDtcStatus(dtc) : "",
        dtc?.statusByte?.toString(16).toUpperCase().padStart(2, "0") ?? "",
        dtc?.description ?? "", dtc?.remedy ?? "", report?.partNumber ?? "",
        report?.systemName ?? "", report?.rawStatus ?? "",
      ]);
    }
  }
  // Some cells originate from an external ECU; don't let them become spreadsheet formulas.
  const cell = (s: string) => `"${/^\s*[+=@-]/.test(s) ? "'" : ""}${s.replaceAll('"', '""')}"`;
  return "\uFEFF" + rows.map((row) => row.map(cell).join(";")).join("\r\n");
}

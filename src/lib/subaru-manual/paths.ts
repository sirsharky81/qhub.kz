import fs from "node:fs";
import path from "node:path";

/** Local copy of the Outback 2024 manual. Override with SUBARU_MANUAL_PDF. */
export const DEFAULT_SUBARU_MANUAL_PDF =
  "C:\\Users\\bokhm\\Documents\\Subaru\\Outback 2024 4S4BTGUD1R3270223 repair manual + wiring diagrams.pdf";

export function subaruManualPdfPath(): string {
  const fromEnv = process.env.SUBARU_MANUAL_PDF?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_SUBARU_MANUAL_PDF;
}

export function subaruManualDataDir(): string {
  return path.join(process.cwd(), ".data", "subaru-manual");
}

/** Same file after a copy: size must match, and the timestamp within two seconds. */
export function samePdfStamp(
  recorded: { pdfBytes: number; pdfMtimeMs: number },
  stat: { bytes: number; mtimeMs: number },
): boolean {
  return recorded.pdfBytes === stat.bytes && Math.abs(recorded.pdfMtimeMs - stat.mtimeMs) < 2000;
}

export function subaruManualPdfStat(): { path: string; bytes: number; mtimeMs: number } | null {
  const filePath = subaruManualPdfPath();
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 1024) return null;
    return { path: filePath, bytes: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

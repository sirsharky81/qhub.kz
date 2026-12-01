import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ManualIndex, ManualIndexStatus } from "./types";
import { samePdfStamp, subaruManualDataDir, subaruManualPdfPath, subaruManualPdfStat } from "./paths";

type ProgressFile = {
  phase: string;
  scanned: number;
  total: number;
  message?: string;
};

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function indexMatchesPdf(index: ManualIndex, stat: { bytes: number; mtimeMs: number }): boolean {
  return index.version === 1 && samePdfStamp(index, stat) && index.pageCount > 0;
}

function spawnBuilder(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = path.join(dir, "building.lock");
  let lockFd: number;
  try {
    lockFd = fs.openSync(lockPath, "wx");
  } catch {
    return;
  }
  const logFd = fs.openSync(path.join(dir, "build.log"), "a");
  const child = spawn(process.execPath, [path.join(process.cwd(), "src", "lib", "subaru-manual", "cli.mts")], {
    cwd: process.cwd(),
    detached: true,
    windowsHide: true,
    stdio: ["ignore", logFd, logFd],
  });
  fs.writeFileSync(lockFd, JSON.stringify({ pid: child.pid ?? 0, startedAt: Date.now() }));
  fs.closeSync(lockFd);
  fs.closeSync(logFd);
  child.unref();
}

function clearStaleLock(dir: string) {
  const lockPath = path.join(dir, "building.lock");
  const lock = readJson<{ pid?: number }>(lockPath);
  if (!lock) return;
  if (!pidAlive(lock.pid ?? 0)) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      /* already gone */
    }
  }
}

export function getManualIndexStatus(options?: { rebuild?: boolean }): ManualIndexStatus {
  const stat = subaruManualPdfStat();
  if (!stat) {
    return { status: "missing", path: subaruManualPdfPath() };
  }

  const dir = subaruManualDataDir();
  const indexPath = path.join(dir, "index.json");
  const progressPath = path.join(dir, "progress.json");
  const lockPath = path.join(dir, "building.lock");

  if (options?.rebuild) {
    clearStaleLock(dir);
    const lock = readJson<{ pid?: number }>(lockPath);
    if (!lock || !pidAlive(lock.pid ?? 0)) {
      for (const file of [indexPath, progressPath, lockPath]) {
        try {
          fs.unlinkSync(file);
        } catch {
          /* optional */
        }
      }
    }
  }

  const index = readJson<ManualIndex>(indexPath);
  if (index && indexMatchesPdf(index, stat)) {
    return { status: "ready", index };
  }

  clearStaleLock(dir);
  const lock = readJson<{ pid?: number }>(lockPath);
  if (!lock || !pidAlive(lock.pid ?? 0)) {
    spawnBuilder(dir);
  }

  const progress = readJson<ProgressFile>(progressPath);
  if (progress?.phase === "error") {
    return { status: "error", message: progress.message || "Не удалось построить указатель" };
  }
  return {
    status: "building",
    phase: progress?.phase ?? "start",
    scanned: progress?.scanned ?? 0,
    total: progress?.total ?? 0,
  };
}

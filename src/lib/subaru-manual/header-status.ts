import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { SectionRecord } from "./types";
import { samePdfStamp, subaruManualDataDir, subaruManualPdfStat } from "./paths";

export type HeaderFile = {
  version: 1;
  pdfBytes: number;
  pdfMtimeMs: number;
  done: boolean;
  nextPage: number;
  total: number;
  sections: SectionRecord[];
};

export type HeaderStatus = {
  status: "missing" | "building" | "ready" | "error";
  scanned: number;
  total: number;
  sections: SectionRecord[];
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

export function headerPaths() {
  const dir = subaruManualDataDir();
  return {
    dir,
    file: path.join(dir, "headers.json"),
    lock: path.join(dir, "headers.lock"),
    queue: path.join(dir, "ocr-queue.txt"),
    refs: path.join(dir, "page-refs"),
  };
}

export function readHeaderFile(): HeaderFile | null {
  const stat = subaruManualPdfStat();
  const file = readJson<HeaderFile>(headerPaths().file);
  if (!stat || !file || file.version !== 1 || !samePdfStamp(file, stat)) {
    return null;
  }
  return file;
}

function spawnHeaders() {
  const { dir, lock } = headerPaths();
  fs.mkdirSync(dir, { recursive: true });
  let lockFd: number;
  try {
    lockFd = fs.openSync(lock, "wx");
  } catch {
    return;
  }
  const logFd = fs.openSync(path.join(dir, "headers.log"), "a");
  const child = spawn(process.execPath, [path.join(process.cwd(), "src", "lib", "subaru-manual", "build-headers.mts")], {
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

export function ensureHeaderBuilder() {
  const stat = subaruManualPdfStat();
  if (!stat) return;
  const { dir, lock } = headerPaths();
  const current = readJson<{ pid?: number }>(lock);
  if (current && pidAlive(current.pid ?? 0)) return;
  if (current) {
    try {
      fs.unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  spawnHeaders();
}

export function getHeaderStatus(): HeaderStatus {
  const stat = subaruManualPdfStat();
  if (!stat) return { status: "missing", scanned: 0, total: 0, sections: [] };
  const file = readHeaderFile();
  const { lock } = headerPaths();
  const current = readJson<{ pid?: number }>(lock);
  const alive = Boolean(current && pidAlive(current.pid ?? 0));
  if (!file || !file.done) {
    if (!alive) ensureHeaderBuilder();
    return {
      status: "building",
      scanned: file?.nextPage ?? 0,
      total: file?.total ?? 0,
      sections: file?.sections ?? [],
    };
  }
  return {
    status: "ready",
    scanned: file.total,
    total: file.total,
    sections: file.sections,
  };
}

export function enqueuePageOcr(page: number) {
  if (!Number.isFinite(page) || page < 1) return;
  const { dir, queue, refs } = headerPaths();
  const cached = path.join(refs, `${Math.floor(page)}.json`);
  if (fs.existsSync(cached)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(queue, `${Math.floor(page)}\n`);
  ensureHeaderBuilder();
}

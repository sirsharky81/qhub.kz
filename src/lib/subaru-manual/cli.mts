import { buildSubaruManualIndex } from "./build-index.mts";
import { subaruManualDataDir } from "./paths.ts";
import fs from "node:fs";
import path from "node:path";

const dir = subaruManualDataDir();
const lockPath = path.join(dir, "building.lock");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));

try {
  await buildSubaruManualIndex();
  try {
    fs.unlinkSync(lockPath);
  } catch {
    /* optional */
  }
  process.exit(0);
} catch (error) {
  const message = error instanceof Error ? error.message : "Не удалось построить указатель мануала";
  try {
    fs.unlinkSync(lockPath);
  } catch {
    /* optional */
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "progress.json"),
    JSON.stringify({ phase: "error", scanned: 0, total: 0, message }),
  );
  console.error(message);
  process.exit(1);
}

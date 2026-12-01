import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractDtcProcedures, extractHeaders, normalizeManualKey } from "./match.ts";
import { subaruManualDataDir, subaruManualPdfPath, subaruManualPdfStat } from "./paths.ts";
import type { DtcRecord, ManualIndex, OutlineNode, SectionRecord } from "./types.ts";

class FileRangeTransport extends PDFDataRangeTransport {
  private fd: number;

  constructor(filePath: string, size: number) {
    super(size, null);
    this.fd = fs.openSync(filePath, "r");
  }

  requestDataRange(begin: number, end: number) {
    const length = end - begin;
    const buf = Buffer.alloc(length);
    fs.read(this.fd, buf, 0, length, begin, (err) => {
      if (err) {
        this.onDataRange(begin, null);
        return;
      }
      this.onDataRange(begin, new Uint8Array(buf));
    });
  }

  abort() {
    try {
      fs.closeSync(this.fd);
    } catch {
      /* already closed */
    }
  }
}

function writeProgress(dir: string, progress: { phase: string; scanned: number; total: number; message?: string }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "progress.json"), JSON.stringify(progress));
}

async function resolvePage(pdf: { getDestination: (dest: string) => Promise<unknown>; getPageIndex: (ref: object) => Promise<number> }, dest: unknown): Promise<number | null> {
  try {
    let explicit: unknown = dest;
    if (typeof dest === "string") explicit = await pdf.getDestination(dest);
    if (!Array.isArray(explicit) || !explicit[0]) return null;
    const index = await pdf.getPageIndex(explicit[0] as object);
    return index + 1;
  } catch {
    return null;
  }
}

async function mapOutline(
  pdf: { getDestination: (dest: string) => Promise<unknown>; getPageIndex: (ref: object) => Promise<number> },
  items: { title?: string; dest?: unknown; items?: { title?: string; dest?: unknown; items?: never[] }[] }[] | null,
): Promise<OutlineNode[]> {
  if (!items) return [];
  const nodes: OutlineNode[] = [];
  for (const item of items) {
    nodes.push({
      title: String(item.title ?? "").replace(/[\u00a0\u3000]/g, " ").replace(/\s+/g, " ").trim(),
      page: await resolvePage(pdf, item.dest),
      children: await mapOutline(pdf, (item.items as { title?: string; dest?: unknown; items?: never[] }[] | undefined) ?? null),
    });
  }
  return nodes;
}

function pagePlainText(items: { str?: string }[]): string {
  return items
    .map((item) => item.str ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function buildSubaruManualIndex(): Promise<ManualIndex> {
  const stat = subaruManualPdfStat();
  const dir = subaruManualDataDir();
  if (!stat) {
    writeProgress(dir, { phase: "error", scanned: 0, total: 0, message: "PDF не найден" });
    throw new Error(`PDF не найден: ${subaruManualPdfPath()}`);
  }

  GlobalWorkerOptions.workerSrc = pathToFileURL(
    path.resolve("node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href;

  writeProgress(dir, { phase: "outline", scanned: 0, total: 0 });
  const transport = new FileRangeTransport(stat.path, stat.bytes);
  const pdf = await getDocument({
    range: transport,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 65536,
  }).promise;

  const outline = await mapOutline(pdf, await pdf.getOutline());
  const total = pdf.numPages;
  const sections = new Map<string, SectionRecord>();
  const dtcs = new Map<string, DtcRecord>();

  for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const text = pagePlainText(textContent.items as { str?: string }[]);
    if (text) {
      for (const header of extractHeaders(text)) {
        const key = `${normalizeManualKey(header.chapter)}>${normalizeManualKey(header.section)}`;
        const prev = sections.get(key);
        if (!prev || pageNumber < prev.page) {
          sections.set(key, { chapter: header.chapter, section: header.section, page: pageNumber });
        }
      }
      for (const procedure of extractDtcProcedures(text)) {
        const key = `${procedure.code}|${normalizeManualKey(procedure.chapter)}`;
        const prev = dtcs.get(key);
        if (!prev || pageNumber < prev.page) {
          dtcs.set(key, {
            code: procedure.code,
            title: procedure.title,
            chapter: procedure.chapter,
            page: pageNumber,
          });
        }
      }
    }
    if (pageNumber % 200 === 0) {
      writeProgress(dir, { phase: "pages", scanned: pageNumber, total });
      await pdf.cleanup();
      console.log(`indexed ${pageNumber}/${total} sections=${sections.size} dtcs=${dtcs.size}`);
    }
  }

  const index: ManualIndex = {
    version: 1,
    sourceName: path.basename(stat.path),
    pageCount: total,
    pdfBytes: stat.bytes,
    pdfMtimeMs: stat.mtimeMs,
    builtAt: new Date().toISOString(),
    outline,
    sections: [...sections.values()].sort((a, b) => a.page - b.page),
    dtcs: [...dtcs.values()].sort((a, b) => a.code.localeCompare(b.code) || a.page - b.page),
  };

  fs.mkdirSync(dir, { recursive: true });
  const finalPath = path.join(dir, "index.json");
  const tempPath = path.join(dir, "index.json.tmp");
  fs.writeFileSync(tempPath, JSON.stringify(index));
  fs.renameSync(tempPath, finalPath);
  writeProgress(dir, { phase: "done", scanned: total, total });
  console.log(`done sections=${index.sections.length} dtcs=${index.dtcs.length} pages=${total}`);
  transport.abort();
  return index;
}

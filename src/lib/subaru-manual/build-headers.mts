import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from "pdfjs-dist/legacy/build/pdf.mjs";
import { headerFromOcr, outlineSpans, refHotspots, skeleton, spanContaining } from "./match.ts";
import { samePdfStamp, subaruManualDataDir, subaruManualPdfPath, subaruManualPdfStat } from "./paths.ts";
import type { SectionRecord, TextRun } from "./types.ts";

type HeaderFile = {
  version: 1;
  pdfBytes: number;
  pdfMtimeMs: number;
  done: boolean;
  nextPage: number;
  total: number;
  sections: SectionRecord[];
};

function dataPaths() {
  const dir = subaruManualDataDir();
  return {
    dir,
    file: path.join(dir, "headers.json"),
    lock: path.join(dir, "headers.lock"),
    queue: path.join(dir, "ocr-queue.txt"),
    refs: path.join(dir, "page-refs"),
  };
}

function readHeaderFile(): HeaderFile | null {
  const stat = subaruManualPdfStat();
  try {
    const file = JSON.parse(fs.readFileSync(dataPaths().file, "utf8")) as HeaderFile;
    if (!stat || file.version !== 1 || !samePdfStamp(file, stat)) return null;
    return file;
  } catch {
    return null;
  }
}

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
      this.onDataRange(begin, err ? null : new Uint8Array(buf));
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

type OcrWord = { t: string; x: number; y: number; w: number; h: number };

class OcrSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending: ((line: string) => void)[] = [];
  private buffer = "";

  private process(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed) return this.child;
    const script = path.join(process.cwd(), "src", "lib", "subaru-manual", "ocr-worker.ps1");
    const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-File", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line.startsWith("{")) {
          const resolve = this.pending.shift();
          resolve?.(line);
        }
        newline = this.buffer.indexOf("\n");
      }
    });
    child.on("exit", () => {
      const waiting = this.pending.splice(0);
      for (const resolve of waiting) resolve('{"error":"ocr exited"}');
      if (this.child === child) this.child = null;
    });
    return child;
  }

  async words(imagePath: string): Promise<OcrWord[]> {
    const child = this.process();
    const line = await new Promise<string>((resolve) => {
      this.pending.push(resolve);
      child.stdin.write(`${imagePath}\n`);
    });
    const body = JSON.parse(line) as { words?: OcrWord[]; error?: string };
    if (body.error) throw new Error(body.error);
    return body.words ?? [];
  }

  close() {
    this.child?.stdin.write("quit\n");
  }
}

function linesOf(words: OcrWord[]): string[] {
  const rows: { y: number; words: OcrWord[] }[] = [];
  const sorted = [...words].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const word of sorted) {
    const row = rows.find((item) => Math.abs(item.y - word.y) < 12);
    if (row) row.words.push(word);
    else rows.push({ y: word.y, words: [word] });
  }
  return rows.map((row) =>
    row.words
      .sort((a, b) => a.x - b.x)
      .map((word) => word.t)
      .join(" "),
  );
}

function runsFrom(words: OcrWord[], scale: number, pageHeight: number): TextRun[] {
  return [...words]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((word) => ({
      str: word.t,
      x: word.x / scale,
      y: pageHeight - (word.y + word.h) / scale,
      w: Math.max(1, word.w / scale),
      h: Math.max(1, word.h / scale),
    }));
}

type Pdf = {
  numPages: number;
  getPage: (page: number) => Promise<{
    getViewport: (params: { scale: number }) => { width: number; height: number };
    render: (params: { canvas: unknown; viewport: unknown }) => { promise: Promise<void> };
    getTextContent: () => Promise<{ items: { str?: string }[] }>;
  }>;
  cleanup: () => Promise<unknown>;
};

async function renderBand(page: Awaited<ReturnType<Pdf["getPage"]>>, imagePath: string) {
  const scale = 3.2;
  const topPt = 40;
  const bandPt = 72;
  const full = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(full.width), Math.ceil(bandPt * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(1, 0, 0, 1, 0, -topPt * scale);
  await page.render({ canvas, viewport: full }).promise;
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let dark = 0;
  for (let index = 0; index < pixels.length; index += 64) {
    if ((pixels[index] ?? 255) < 210) dark += 1;
  }
  if (dark < 30) return false;
  fs.writeFileSync(imagePath, canvas.toBuffer("image/png"));
  return true;
}

function linkStrips(width: number, height: number, data: Uint8ClampedArray): { y: number; h: number }[] {
  const rows: number[] = [];
  for (let y = 0; y < height; y += 1) {
    let blue = 0;
    for (let x = 0; x < width; x += 2) {
      const index = (y * width + x) * 4;
      const red = data[index] ?? 255;
      const green = data[index + 1] ?? 255;
      const blueValue = data[index + 2] ?? 255;
      if (blueValue > 60 && blueValue > red + 15 && blueValue > green + 8) blue += 1;
    }
    if (blue > 6) rows.push(y);
  }
  const lines: { y: number; h: number }[] = [];
  for (const y of rows) {
    const last = lines.at(-1);
    if (last && y <= last.y + last.h + 5) last.h = y - last.y + 1;
    else lines.push({ y, h: 1 });
  }
  const strips: { y: number; h: number }[] = [];
  for (const line of lines) {
    if (line.h < 6) continue;
    const last = strips.at(-1);
    const gap = last ? line.y - (last.y + last.h) : 99;
    const merged = last ? line.y + line.h - last.y : 0;
    if (last && gap <= 28 && merged <= 110) last.h = line.y + line.h - last.y;
    else strips.push({ y: line.y, h: line.h });
  }
  return strips.slice(0, 24).map((strip) => ({
    y: Math.max(0, strip.y - 6),
    h: Math.min(height - Math.max(0, strip.y - 6), strip.h + 12),
  }));
}

const CHEVRON_GAP = 36;

function linkBlue(data: Uint8ClampedArray, index: number): boolean {
  const red = data[index] ?? 255;
  const green = data[index + 1] ?? 255;
  const blue = data[index + 2] ?? 255;
  return blue > 60 && blue > red + 15 && blue > green + 8;
}

function bandEdge(dark: Uint8Array, width: number, minX: number, maxX: number, y0: number, y1: number) {
  let left = maxX + 1;
  let right = minX - 1;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (!dark[y * width + x]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  return { left, right };
}

/** ">" points right: the middle is the tip, and the arms open to the left. */
function isChevron(dark: Uint8Array, width: number, minX: number, maxX: number, minY: number, maxY: number): boolean {
  const band = Math.max(1, Math.floor((maxY - minY + 1) / 3));
  const top = bandEdge(dark, width, minX, maxX, minY, minY + band - 1);
  const mid = bandEdge(dark, width, minX, maxX, minY + band, maxY - band);
  const bottom = bandEdge(dark, width, minX, maxX, maxY - band + 1, maxY);
  return (
    mid.left >= top.left + 2 &&
    mid.left >= bottom.left + 2 &&
    mid.right >= maxX - 1 &&
    top.right <= maxX - 2 &&
    bottom.right <= maxX - 2
  );
}

/**
 * Windows OCR drops "(DIAGNOSTICS)>" when the parenthesis touches the chevron.
 * Keep only the blue link ink, clear the underline, and open a gap in front of each ">".
 */
function prepareLinkImage(source: Uint8ClampedArray, width: number, height: number): { buffer: Buffer; cuts: number[] } {
  const counts = new Array<number>(height).fill(0);
  const blue = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!linkBlue(source, (y * width + x) * 4)) continue;
      blue[y * width + x] = 1;
      counts[y] += 1;
    }
  }
  const peak = Math.max(...counts);
  const dark = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    if (counts[y]! >= peak * 0.72 && peak > width * 0.25) continue;
    for (let x = 0; x < width; x += 1) {
      if (blue[y * width + x]) dark[y * width + x] = 1;
    }
  }
  const seen = new Uint8Array(width * height);
  const cuts: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const start = y * width + x;
      if (!dark[start] || seen[start]) continue;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      const stack = [start];
      seen[start] = 1;
      while (stack.length > 0) {
        const current = stack.pop() ?? 0;
        const cx = current % width;
        const cy = (current - cx) / width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (const next of [current - 1, current + 1, current - width, current + width]) {
          if (next < 0 || next >= dark.length || seen[next] || !dark[next]) continue;
          const nx = next % width;
          if (Math.abs(nx - cx) > 1) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
      const boxW = maxX - minX + 1;
      const boxH = maxY - minY + 1;
      if (boxH < 10 || boxW < 6 || boxW > 48 || boxH > 70) continue;
      if (isChevron(dark, width, minX, maxX, minY, maxY)) cuts.push(minX);
    }
  }
  const unique = [...new Set(cuts)].sort((left, right) => left - right);
  const outWidth = width + unique.length * CHEVRON_GAP;
  const canvas = createCanvas(outWidth, height);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(outWidth, height);
  image.data.fill(255);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!dark[y * width + x]) continue;
      const shift = unique.filter((cut) => x >= cut).length * CHEVRON_GAP;
      const index = (y * outWidth + x + shift) * 4;
      image.data[index] = 0;
      image.data[index + 1] = 0;
      image.data[index + 2] = 0;
    }
  }
  ctx.putImageData(image, 0, 0);
  return { buffer: canvas.toBuffer("image/png"), cuts: unique };
}

/** A wrapped link is two ink clusters on one strip. OCR drops the far end of a full-width strip. */
function blueClusters(data: Uint8ClampedArray, width: number, height: number): { x: number; w: number }[] {
  const cols = new Uint8Array(width);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (linkBlue(data, (y * width + x) * 4)) cols[x] = 1;
    }
  }
  const raw: { x: number; w: number }[] = [];
  let start = -1;
  let last = -1;
  for (let x = 0; x < width; x += 1) {
    if (!cols[x]) continue;
    if (start < 0 || x - last > 48) {
      if (start >= 0) raw.push({ x: start, w: last - start + 1 });
      start = x;
    }
    last = x;
  }
  if (start >= 0) raw.push({ x: start, w: last - start + 1 });
  return raw
    .map((cluster) => {
      const x = Math.max(0, cluster.x - 8);
      return { x, w: Math.min(width - x, cluster.w + 16) };
    })
    .filter((cluster) => cluster.w >= 12);
}

function originalX(expandedX: number, cuts: number[]): number {
  let removed = 0;
  for (const cut of cuts) {
    if (expandedX >= cut + removed + CHEVRON_GAP) removed += CHEVRON_GAP;
  }
  return expandedX - removed;
}

function writeHeaders(file: HeaderFile) {
  const { dir, file: finalPath } = dataPaths();
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${finalPath}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(file));
  fs.renameSync(temp, finalPath);
}

function remember(sections: Map<string, SectionRecord>, record: SectionRecord) {
  const key = `${skeleton(record.chapter)}|${skeleton(record.section)}`;
  const prev = sections.get(key);
  if (!prev || record.page < prev.page) sections.set(key, record);
}

async function ocrRefs(pdf: Pdf, ocr: OcrSession, pageNumber: number, force = false) {
  const { refs } = dataPaths();
  fs.mkdirSync(refs, { recursive: true });
  const target = path.join(refs, `${pageNumber}.json`);
  if (!force && fs.existsSync(target)) {
    try {
      const cached = JSON.parse(fs.readFileSync(target, "utf8")) as { v?: number };
      if (cached.v === 6) return;
    } catch {
      /* rewrite */
    }
  }
  const page = await pdf.getPage(pageNumber);
  const text = await page.getTextContent();
  const chars = text.items.reduce((sum, item) => sum + (item.str?.length ?? 0), 0);
  if (chars > 80) {
    fs.writeFileSync(target, JSON.stringify({ v: 6, status: "text", refs: [] }));
    return;
  }
  const scale = 3.2;
  const full = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(full.width), Math.ceil(full.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport: full }).promise;
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const strips = linkStrips(canvas.width, canvas.height, pixels.data);
  if (strips.length === 0) {
    fs.writeFileSync(target, JSON.stringify({ v: 6, status: "ready", checked: true, refs: [] }));
    return;
  }
  const words: OcrWord[] = [];
  for (const [index, strip] of strips.entries()) {
    const pad = Math.max(0, Math.ceil((96 - strip.h) / 2));
    const crop = createCanvas(canvas.width, strip.h + pad * 2);
    const cropCtx = crop.getContext("2d");
    cropCtx.fillStyle = "#ffffff";
    cropCtx.fillRect(0, 0, crop.width, crop.height);
    cropCtx.drawImage(canvas, 0, strip.y, canvas.width, strip.h, 0, pad, canvas.width, strip.h);
    const painted = cropCtx.getImageData(0, 0, crop.width, crop.height);
    const clusters = blueClusters(painted.data, crop.width, crop.height);
    for (const [clusterIndex, cluster] of clusters.entries()) {
      const slice = cropCtx.getImageData(cluster.x, 0, cluster.w, crop.height);
      const prepared = prepareLinkImage(slice.data, cluster.w, crop.height);
      const image = path.join(refs, `${pageNumber}-${index}-${clusterIndex}.png`);
      fs.writeFileSync(image, prepared.buffer);
      try {
        const found = await ocr.words(image);
        for (const word of found) {
          words.push({
            ...word,
            x: originalX(word.x, prepared.cuts) + cluster.x,
            y: word.y - pad + strip.y,
          });
        }
      } finally {
        fs.unlinkSync(image);
      }
    }
  }
  const spots = refHotspots(runsFrom(words, scale, full.height / scale), () => ({ page: 1, title: "ref" }));
  const temp = `${target}.tmp`;
  fs.writeFileSync(
    temp,
    JSON.stringify({
      v: 6,
      status: "ready",
      checked: true,
      refs: spots.map((spot) => ({ target: spot.target, rects: spot.rects })),
    }),
  );
  fs.renameSync(temp, target);
  console.log(`refs page=${pageNumber} count=${spots.length}`);
}

async function drainQueue(pdf: Pdf, ocr: OcrSession) {
  const { queue } = dataPaths();
  if (!fs.existsSync(queue)) return false;
  const processing = `${queue}.work`;
  try {
    fs.renameSync(queue, processing);
  } catch {
    return false;
  }
  const requested = fs
    .readFileSync(processing, "utf8")
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => value > 0);
  fs.unlinkSync(processing);
  const page = [...requested].reverse().find((value) => !fs.existsSync(path.join(dataPaths().refs, `${value}.json`)));
  if (!page) return false;
  try {
    await ocrRefs(pdf, ocr, page);
  } catch (error) {
    console.error(`refs ${page} failed`, error instanceof Error ? error.message : error);
  }
  if (requested.length > 1) {
    fs.appendFileSync(dataPaths().queue, `${requested.filter((value) => value !== page).join("\n")}\n`);
  }
  return true;
}

async function headerOf(pdf: Pdf, ocr: OcrSession, pageNumber: number, chapter: string, sections: Map<string, SectionRecord>) {
  if (!chapter) return;
  const page = await pdf.getPage(pageNumber);
  const text = await page.getTextContent();
  const chars = text.items.reduce((sum, item) => sum + (item.str?.length ?? 0), 0);
  if (chars > 80) return;
  const image = path.join(dataPaths().dir, `header-${pageNumber}.png`);
  const drawn = await renderBand(page, image);
  if (!drawn) return;
  const words = await ocr.words(image);
  fs.unlinkSync(image);
  const header = headerFromOcr(linesOf(words).join("\n"));
  if (!header) return;
  remember(sections, { chapter, section: header.section, page: pageNumber });
  if (header.operation) {
    remember(sections, { chapter, section: `${header.section} > ${header.operation}`, page: pageNumber });
  }
}

export async function buildHeaders() {
  const stat = subaruManualPdfStat();
  if (!stat) throw new Error(`PDF не найден: ${subaruManualPdfPath()}`);
  const indexPath = path.join(subaruManualDataDir(), "index.json");
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as { outline: []; pageCount: number };
  const spans = outlineSpans(index.outline, index.pageCount);
  const previous = readHeaderFile();
  const sections = new Map<string, SectionRecord>();
  for (const section of previous?.sections ?? []) remember(sections, section);

  GlobalWorkerOptions.workerSrc = pathToFileURL(
    path.resolve("node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href;
  const transport = new FileRangeTransport(stat.path, stat.bytes);
  const pdf = (await getDocument({
    range: transport,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 65536,
  }).promise) as Pdf;
  const ocr = new OcrSession();
  const total = pdf.numPages;
  let nextPage = previous?.done ? total + 1 : Math.max(181, previous?.nextPage ?? 181);

  const snapshot = (done: boolean) => {
    const file: HeaderFile = {
      version: 1,
      pdfBytes: stat.bytes,
      pdfMtimeMs: stat.mtimeMs,
      done,
      nextPage,
      total,
      sections: [...sections.values()].sort((a, b) => a.page - b.page),
    };
    writeHeaders(file);
  };

  try {
    while (nextPage <= total) {
      await drainQueue(pdf, ocr);
      const chapter = spanContaining(spans, nextPage)?.title.split(">").at(-1)?.trim() ?? "";
      try {
        await headerOf(pdf, ocr, nextPage, chapter, sections);
      } catch (error) {
        console.error(`header ${nextPage} failed`, error instanceof Error ? error.message : error);
      }
      nextPage += 1;
      if (nextPage % 25 === 0 || nextPage > total) {
        snapshot(false);
        await pdf.cleanup();
        console.log(`headers ${nextPage - 1}/${total} sections=${sections.size}`);
      }
    }
    snapshot(true);
    console.log(`headers done sections=${sections.size}`);
    await scanRefPages(pdf, ocr);
  } finally {
    ocr.close();
    transport.abort();
  }
}

function holdLock() {
  const lockPath = dataPaths().lock;
  const payload = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
  try {
    const fd = fs.openSync(lockPath, "wx");
    fs.writeFileSync(fd, payload);
    fs.closeSync(fd);
    return;
  } catch {
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
      if (current.pid && current.pid !== process.pid) {
        try {
          process.kill(current.pid, 0);
          process.exit(0);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ESRCH") process.exit(0);
        }
      }
    } catch {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        process.exit(0);
      }
      holdLock();
    }
  }
}
async function scanRefPages(pdf: Pdf, ocr: OcrSession) {
  const cursorPath = path.join(dataPaths().dir, "refs-scan.json");
  let nextPage = 1;
  try {
    nextPage = (JSON.parse(fs.readFileSync(cursorPath, "utf8")) as { nextPage?: number }).nextPage ?? 1;
  } catch {
    nextPage = 1;
  }
  const priority: number[] = [];
  for (let page = 1475; page <= 1510; page += 1) priority.push(page);
  for (let page = 2675; page <= 2710; page += 1) priority.push(page);
  for (const page of priority) {
    try {
      await ocrRefs(pdf, ocr, page);
    } catch (error) {
      console.error(`refs ${page} failed`, error instanceof Error ? error.message : error);
    }
  }
  while (nextPage <= pdf.numPages) {
    await drainQueue(pdf, ocr);
    try {
      await ocrRefs(pdf, ocr, nextPage);
    } catch (error) {
      console.error(`refs ${nextPage} failed`, error instanceof Error ? error.message : error);
    }
    nextPage += 1;
    if (nextPage % 10 === 0) {
      await pdf.cleanup();
      fs.writeFileSync(cursorPath, JSON.stringify({ nextPage }));
      console.log(`refs scan ${nextPage - 1}/${pdf.numPages}`);
    }
  }
  fs.writeFileSync(cursorPath, JSON.stringify({ nextPage, done: true }));
  console.log("refs scan done");
  while (true) {
    const worked = await drainQueue(pdf, ocr);
    if (!worked) await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

async function debugPageRefs(pageNumber: number) {
  const stat = subaruManualPdfStat();
  if (!stat) throw new Error("PDF не найден");
  const target = path.join(dataPaths().refs, `${pageNumber}.json`);
  fs.rmSync(target, { force: true });
  GlobalWorkerOptions.workerSrc = pathToFileURL(
    path.resolve("node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href;
  const transport = new FileRangeTransport(stat.path, stat.bytes);
  const pdf = (await getDocument({
    range: transport,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 65536,
  }).promise) as Pdf;
  const ocr = new OcrSession();
  try {
    await ocrRefs(pdf, ocr, pageNumber);
    console.log(fs.readFileSync(target, "utf8"));
  } finally {
    ocr.close();
    transport.abort();
  }
}

const entryArg = process.argv[1]?.replace(/\\/g, "/");
if (process.argv[2] === "--refs") {
  await debugPageRefs(Number(process.argv[3]));
} else if (process.argv[2] === "--repair-empty") {
  const stat = subaruManualPdfStat();
  if (!stat) throw new Error("PDF не найден");
  GlobalWorkerOptions.workerSrc = pathToFileURL(
    path.resolve("node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href;
  const transport = new FileRangeTransport(stat.path, stat.bytes);
  const pdf = (await getDocument({
    range: transport,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 65536,
  }).promise) as Pdf;
  const ocr = new OcrSession();
  holdLock();
  try {
    const { refs } = dataPaths();
    const pages = fs
      .readdirSync(refs)
      .filter((name) => name.endsWith(".json"))
      .map((name) => Number(name.slice(0, -5)))
      .filter((page) => Number.isFinite(page))
      .sort((a, b) => a - b);
    let repaired = 0;
    for (const pageNumber of pages) {
      const filePath = path.join(refs, `${pageNumber}.json`);
      let cached: { status?: string; checked?: boolean; refs?: unknown[] } = {};
      try {
        cached = JSON.parse(fs.readFileSync(filePath, "utf8")) as typeof cached;
      } catch {
        cached = {};
      }
      if (cached.checked || cached.status !== "ready" || (cached.refs?.length ?? 0) > 0) continue;
      try {
        await ocrRefs(pdf, ocr, pageNumber, true);
        repaired += 1;
      } catch (error) {
        console.error(`refs ${pageNumber} failed`, error instanceof Error ? error.message : error);
      }
      if (repaired % 10 === 0) await pdf.cleanup();
    }
    console.log(`repair empty done, rechecked ${repaired}`);
  } finally {
    ocr.close();
    transport.abort();
  }
} else if (process.argv[2] === "--scan") {
  const stat = subaruManualPdfStat();
  if (!stat) throw new Error("PDF не найден");
  GlobalWorkerOptions.workerSrc = pathToFileURL(
    path.resolve("node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href;
  const transport = new FileRangeTransport(stat.path, stat.bytes);
  const pdf = (await getDocument({
    range: transport,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 65536,
  }).promise) as Pdf;
  const ocr = new OcrSession();
  holdLock();
  try {
    await scanRefPages(pdf, ocr);
  } finally {
    ocr.close();
    transport.abort();
  }
} else if (entryArg?.endsWith("build-headers.mts")) {
  const lockPath = dataPaths().lock;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  holdLock();
  try {
    await buildHeaders();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

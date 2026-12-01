import fs from "node:fs";
import { Readable } from "node:stream";
import { manualAccessDenied, requireSubaruManualAccess } from "@/lib/subaru-manual/guard";
import { subaruManualPdfStat } from "@/lib/subaru-manual/paths";

/** pdf.js asks for small pieces. A response still cannot carry the whole manual. */
const MAX_RANGE_BYTES = 4 * 1024 * 1024;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function rangeBounds(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (!startRaw && !endRaw) return null;

  let start = 0;
  let end = size - 1;
  if (!startRaw && endRaw) {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
  } else {
    start = Number(startRaw);
    end = endRaw ? Number(endRaw) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

function head(size: number) {
  return new Response(null, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Accept-Ranges": "bytes",
      "Content-Length": String(size),
      "Cache-Control": "private, max-age=86400",
    },
  });
}

export async function HEAD() {
  const access = await requireSubaruManualAccess();
  if (manualAccessDenied(access)) return access;
  const stat = subaruManualPdfStat();
  if (!stat) return NextResponseMissing();
  return head(stat.bytes);
}

export async function GET(request: Request) {
  const access = await requireSubaruManualAccess();
  if (manualAccessDenied(access)) return access;
  const stat = subaruManualPdfStat();
  if (!stat) return NextResponseMissing();

  const requested = request.headers.get("range");
  if (!requested) {
    return Response.json(
      { error: "Мануал открывается по главам и не скачивается одним файлом." },
      { status: 403 },
    );
  }

  const bounds = rangeBounds(requested, stat.bytes);
  if (!bounds || bounds.end - bounds.start + 1 > MAX_RANGE_BYTES) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${stat.bytes}` },
    });
  }

  const stream = fs.createReadStream(stat.path, { start: bounds.start, end: bounds.end });
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 206,
    headers: {
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${bounds.start}-${bounds.end}/${stat.bytes}`,
      "Content-Length": String(bounds.end - bounds.start + 1),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function NextResponseMissing() {
  return Response.json({ error: "PDF мануала не найден" }, { status: 404 });
}

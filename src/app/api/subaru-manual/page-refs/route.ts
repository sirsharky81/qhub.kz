import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { manualAccessDenied, requireSubaruManualAccess } from "@/lib/subaru-manual/guard";
import { enqueuePageOcr, headerPaths } from "@/lib/subaru-manual/header-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type StoredRefs = {
  status: string;
  refs: { target: string; rects: { x: number; y: number; w: number; h: number }[] }[];
};

function readRefs(file: string): StoredRefs | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as StoredRefs;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const access = await requireSubaruManualAccess();
  if (manualAccessDenied(access)) return access;
  const page = Number(new URL(request.url).searchParams.get("page"));
  if (!Number.isInteger(page) || page < 1) {
    return NextResponse.json({ status: "error", refs: [] }, { status: 400 });
  }
  const file = path.join(headerPaths().refs, `${page}.json`);
  const ready = readRefs(file);
  if (ready) return NextResponse.json(ready);

  enqueuePageOcr(page);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const next = readRefs(file);
    if (next) return NextResponse.json(next);
  }
  return NextResponse.json({ status: "pending", refs: [] });
}

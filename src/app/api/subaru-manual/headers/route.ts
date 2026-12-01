import { NextResponse } from "next/server";
import { manualAccessDenied, requireSubaruManualAccess } from "@/lib/subaru-manual/guard";
import { getHeaderStatus } from "@/lib/subaru-manual/header-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const access = await requireSubaruManualAccess();
  if (manualAccessDenied(access)) return access;
  return NextResponse.json(getHeaderStatus(), {
    headers: { "Cache-Control": "no-store" },
  });
}

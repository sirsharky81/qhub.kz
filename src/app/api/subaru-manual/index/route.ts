import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin/session";
import { manualAccessDenied, requireSubaruManualAccess } from "@/lib/subaru-manual/guard";
import { getManualIndexStatus } from "@/lib/subaru-manual/index-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const access = await requireSubaruManualAccess();
  if (manualAccessDenied(access)) return access;
  const rebuild =
    new URL(request.url).searchParams.get("rebuild") === "1" && (await isAdminAuthenticated());
  const status = getManualIndexStatus({ rebuild });
  return NextResponse.json(status, {
    headers: { "Cache-Control": "no-store" },
  });
}

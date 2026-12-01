import { NextResponse } from "next/server";
import { MessengerAuthError, assertMessengerSession } from "@/lib/messenger/guard";
import { isSubaruManualPhoneAllowed } from "./access";

export async function requireSubaruManualAccess(): Promise<{ phone: string } | NextResponse> {
  try {
    const { phone } = await assertMessengerSession();
    if (!(await isSubaruManualPhoneAllowed(phone))) {
      return NextResponse.json(
        { error: "Этот номер не допущен к мануалу. Доступ выдаёт администратор." },
        { status: 403 },
      );
    }
    return { phone };
  } catch (err) {
    if (err instanceof MessengerAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Не удалось проверить доступ" }, { status: 500 });
  }
}

export function manualAccessDenied(
  result: { phone: string } | NextResponse,
): result is NextResponse {
  return result instanceof NextResponse;
}

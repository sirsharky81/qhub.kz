import { NextResponse } from "next/server";
import { MessengerAuthError, assertMessengerSession } from "@/lib/messenger/guard";
import { isSubaruManualPhoneAllowed } from "@/lib/subaru-manual/access";

export async function GET() {
  try {
    const { phone } = await assertMessengerSession();
    const allowed = await isSubaruManualPhoneAllowed(phone);
    if (!allowed) {
      return NextResponse.json(
        {
          allowed: false,
          phone,
          error: "Этот номер не допущен к мануалу. Доступ выдаёт администратор.",
        },
        { status: 403 },
      );
    }
    return NextResponse.json({ allowed: true, phone });
  } catch (err) {
    if (err instanceof MessengerAuthError) {
      return NextResponse.json({ allowed: false, error: err.message }, { status: err.status });
    }
    console.error("[subaru-manual/access]", err);
    return NextResponse.json({ allowed: false, error: "Не удалось проверить доступ" }, { status: 500 });
  }
}

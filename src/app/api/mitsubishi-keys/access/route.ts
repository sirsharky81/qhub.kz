import { withCors } from "@/lib/api/cors";
import { MessengerAuthError, assertMessengerSession } from "@/lib/messenger/guard";
import { isMitsubishiKeysPhoneAllowed } from "@/lib/mitsubishi-keys/access";

export async function GET(request: Request) {
  try {
    const { phone } = await assertMessengerSession();
    const allowed = await isMitsubishiKeysPhoneAllowed(phone);
    if (!allowed) {
      return withCors(
        Response.json(
          {
            allowed: false,
            phone,
            reason: "not_whitelisted",
            error: "Этот номер не допущен к прописке ключей Mitsubishi KOS. Попросите администратора добавить номер.",
          },
          { status: 403 },
        ),
        request,
      );
    }
    return withCors(Response.json({ allowed: true, phone }), request);
  } catch (err) {
    if (err instanceof MessengerAuthError) {
      return withCors(
        Response.json(
          {
            allowed: false,
            reason: "unauthenticated",
            error: "Войдите по номеру телефона в Messenger, чтобы открыть прописку ключей Mitsubishi.",
          },
          { status: 401 },
        ),
        request,
      );
    }
    return withCors(Response.json({ allowed: false, error: "Ошибка проверки доступа" }, { status: 500 }), request);
  }
}

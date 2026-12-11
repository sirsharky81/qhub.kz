import { isAdminAuthenticated } from "@/lib/admin/session";
import { isVoiceConfig } from "@/lib/subaru-voice/config";
import { loadVoiceConfig, readVoiceBody, saveVoiceConfig, voiceJson } from "@/lib/subaru-voice/server";

export async function GET() {
  if (!(await isAdminAuthenticated())) return voiceJson({ error: "Unauthorized" }, 401);
  try {
    return voiceJson(await loadVoiceConfig());
  } catch {
    return voiceJson({ error: "Настройки недоступны" }, 503);
  }
}

export async function PUT(request: Request) {
  if (!(await isAdminAuthenticated())) return voiceJson({ error: "Unauthorized" }, 401);
  const config = await readVoiceBody(request);
  if (!isVoiceConfig(config)) return voiceJson({ error: "Проверьте модели и лимиты" }, 400);
  try {
    await saveVoiceConfig(config);
    return voiceJson(config);
  } catch {
    return voiceJson({ error: "Не удалось сохранить настройки" }, 503);
  }
}

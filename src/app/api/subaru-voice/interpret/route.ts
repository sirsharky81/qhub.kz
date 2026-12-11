import { explainVoiceQuestion } from "@/lib/subaru-voice/providers.server";
import {
  enabledModels, isVoiceQuestion, loadVoiceConfig, readVoiceBody, takeVoiceQuota, voiceJson,
} from "@/lib/subaru-voice/server";

export async function GET() {
  try {
    return voiceJson({ models: enabledModels(await loadVoiceConfig()) });
  } catch {
    return voiceJson({ models: [] });
  }
}

function unavailable(status: number) {
  return voiceJson({ error: "Облачный ответ недоступен" }, status);
}

export async function POST(request: Request) {
  const input = await readVoiceBody(request);
  if (!isVoiceQuestion(input)) return unavailable(400);
  try {
    const config = await loadVoiceConfig();
    if (!enabledModels(config).some(({ model }) => model === input.model)) return unavailable(403);
    if (!(await takeVoiceQuota(request, config.requestsPerMinute))) return unavailable(429);
    const answer = await explainVoiceQuestion(input, config.maxOutputTokens, request.signal);
    return answer ? voiceJson({ answer }) : unavailable(502);
  } catch {
    // Never expose or log provider errors: they may include the caller's key.
    return unavailable(503);
  }
}

import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { getClientIp } from "@/lib/rate-limit";
import { isRedisConfigured, redisExpire, redisGetJson, redisIncr, redisSet } from "@/lib/redis/commands";
import { DEFAULT_VOICE_CONFIG, isVoiceConfig, VOICE_MODELS, type VoiceConfig } from "./config";
import { canPreview, type CloudQuestion } from "./question";

const CONFIG_KEY = "qhub:subaru-voice:config";

export async function loadVoiceConfig(): Promise<VoiceConfig> {
  if (!isRedisConfigured()) return DEFAULT_VOICE_CONFIG;
  const config = await redisGetJson<unknown>(CONFIG_KEY);
  return isVoiceConfig(config) ? config : DEFAULT_VOICE_CONFIG;
}

export async function saveVoiceConfig(config: VoiceConfig) {
  if (!isRedisConfigured()) throw new Error("Redis unavailable");
  await redisSet(CONFIG_KEY, JSON.stringify(config));
}

export function enabledModels(config: VoiceConfig) {
  return config.enabled ? VOICE_MODELS.filter(({ model }) => config.models.includes(model)) : [];
}

// The shared limiter fails open. Paid requests require a successful counter
// increment, with a single fixed-minute budget across all models for this IP.
export async function takeVoiceQuota(request: Request, limit: number) {
  const ip = getClientIp(request);
  const id = createHash("sha256").update(isIP(ip) ? ip : "unknown").digest("hex");
  const key = `qhub:subaru-voice:rl:${Math.floor(Date.now() / 60_000)}:${id}`;
  const count = await redisIncr(key);
  if (count === 1) await redisExpire(key, 120);
  return count > 0 && count <= limit;
}

export function voiceJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function readVoiceBody(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  try {
    const bytes = new Uint8Array(4096);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    return null;
  }
}

export type VoiceQuestion = (typeof VOICE_MODELS)[number] & CloudQuestion & {
  apiKey: string;
};

export function isVoiceQuestion(value: unknown): value is VoiceQuestion {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 5) return false;
  const { provider, model, apiKey, question, codes } = value as VoiceQuestion;
  return (
    VOICE_MODELS.some((entry) => entry.model === model && entry.provider === provider) &&
    typeof apiKey === "string" && /^[A-Za-z0-9._-]{12,512}$/.test(apiKey) &&
    !(provider === "gemini" ? apiKey.startsWith("sk-") : apiKey.startsWith("AIza")) &&
    canPreview({ question, codes }) && !question.normalize("NFKC").includes(apiKey)
  );
}

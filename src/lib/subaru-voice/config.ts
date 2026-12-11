export const VOICE_MODELS = [
  { provider: "openai", model: "gpt-5.4-mini" },
  { provider: "openai", model: "gpt-5.4-nano" },
  { provider: "gemini", model: "gemini-3.1-flash-lite" },
  { provider: "gemini", model: "gemini-2.5-flash" },
] as const;

export interface VoiceConfig {
  enabled: boolean;
  models: string[];
  requestsPerMinute: number;
  maxOutputTokens: number;
}

export const VOICE_LIMITS = {
  requestsPerMinute: { min: 1, max: 60 },
  maxOutputTokens: { min: 64, max: 1024 },
};

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  enabled: false,
  models: [],
  requestsPerMinute: 5,
  maxOutputTokens: 256,
};

export function isVoiceConfig(value: unknown): value is VoiceConfig {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return false;
  const { enabled, models, requestsPerMinute, maxOutputTokens } = value as VoiceConfig;
  return (
    typeof enabled === "boolean" &&
    Array.isArray(models) && (!enabled || models.length > 0) &&
    models.length === new Set(models).size &&
    models.every((name) => VOICE_MODELS.some(({ model }) => model === name)) &&
    Number.isInteger(requestsPerMinute) &&
    requestsPerMinute >= VOICE_LIMITS.requestsPerMinute.min &&
    requestsPerMinute <= VOICE_LIMITS.requestsPerMinute.max &&
    Number.isInteger(maxOutputTokens) &&
    maxOutputTokens >= VOICE_LIMITS.maxOutputTokens.min &&
    maxOutputTokens <= VOICE_LIMITS.maxOutputTokens.max
  );
}

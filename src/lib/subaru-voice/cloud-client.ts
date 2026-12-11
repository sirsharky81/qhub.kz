import { canPreview, type CloudQuestion } from "./question";

export { canPreview, type CloudQuestion };
export type CloudModel = { provider: "openai" | "gemini"; model: string };
export class CloudError extends Error {}

const endpoint = "/api/subaru-voice/interpret";

function isModel(value: unknown): value is CloudModel {
  return !!value && typeof value === "object" &&
    "provider" in value && (value.provider === "openai" || value.provider === "gemini") &&
    "model" in value && typeof value.model === "string" && !!value.model.trim();
}

// One request per user action. Don't follow redirects with a personal key, retry,
// or surface arbitrary provider error bodies in the UI.
async function request(signal: AbortSignal, body?: string) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 20_000);
  try {
    const response = await fetch(endpoint, {
      method: body ? "POST" : "GET",
      ...(body && { headers: { "Content-Type": "application/json" }, body }),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status === 429) throw new CloudError("Лимит запросов исчерпан.");
    if (response.status === 401 || response.status === 403) throw new CloudError("Проверьте ключ и доступ к модели.");
    if (!response.ok) throw new CloudError("Запрос отклонён. Проверьте вопрос, модель и ключ.");
    const data: unknown = await response.json();
    controller.signal.throwIfAborted();
    return data;
  } catch (error) {
    if (signal.aborted || error instanceof CloudError) throw error;
    throw new CloudError(controller.signal.aborted ? "Время ожидания истекло." : "Облако недоступно.");
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}

export async function loadModels(signal: AbortSignal) {
  const data = await request(signal);
  if (!data || typeof data !== "object" || !("models" in data) || !Array.isArray(data.models)) return [];
  return data.models.filter(isModel);
}

export async function interpret(
  { provider, model }: CloudModel,
  apiKey: string,
  { question, codes }: CloudQuestion,
  signal: AbortSignal,
) {
  if (!apiKey.trim() || question.includes(apiKey.trim()) || !isModel({ provider, model }) || !canPreview({ question, codes })) {
    throw new CloudError("Проверьте вопрос, модель и ключ.");
  }
  const data = await request(signal, JSON.stringify({ provider, model, apiKey: apiKey.trim(), question, codes }));
  if (!data || typeof data !== "object" || !("answer" in data) || typeof data.answer !== "string" || !data.answer.trim()) {
    throw new CloudError("Нет ответа от модели.");
  }
  return data.answer.trim();
}

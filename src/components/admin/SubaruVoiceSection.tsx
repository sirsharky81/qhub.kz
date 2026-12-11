"use client";

import { useEffect, useState } from "react";
import { isVoiceConfig, VOICE_LIMITS, VOICE_MODELS, type VoiceConfig } from "@/lib/subaru-voice/config";

const endpoint = "/api/admin/subaru-voice";

export function SubaruVoiceSection() {
  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const data = await res.json();
        if (!res.ok || !isVoiceConfig(data)) throw new Error();
        if (!controller.signal.aborted) setConfig(data);
      } catch {
        if (!controller.signal.aborted) setMessage("Не удалось загрузить настройки");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const settings = {
      enabled: form.has("enabled"),
      models: form.getAll("models"),
      requestsPerMinute: Number(form.get("requestsPerMinute")),
      maxOutputTokens: Number(form.get("maxOutputTokens")),
    };
    if (!isVoiceConfig(settings)) return setMessage("Выберите хотя бы одну модель или отключите ИИ");
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(endpoint, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
      });
      if (!res.ok) throw new Error();
      setConfig(settings);
      setMessage("Настройки сохранены");
    } catch {
      setMessage("Не удалось сохранить настройки");
    } finally {
      setSaving(false);
    }
  }

  if (!config) return <p className="text-sm text-gray-600">{message || "Загрузка…"}</p>;
  return (
    <form onSubmit={save} onChange={() => setMessage("")}
      className="rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-900">
      <fieldset disabled={saving} className="space-y-4">
        <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" name="enabled" defaultChecked={config.enabled} />
          Разрешить облачные пояснения
        </label>
        <p className="text-xs text-gray-600">
          Базовые команды работают без ИИ. Запросы оплачивает владелец личного API-ключа.
          Денежный лимит задаётся у провайдера.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {VOICE_MODELS.map(({ provider, model }) => (
            <label key={model} className="flex items-center gap-2">
              <input type="checkbox" name="models" value={model} defaultChecked={config.models.includes(model)} />
              {provider === "openai" ? "OpenAI" : "Gemini"} · {model}
            </label>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            Запросов в минуту на IP
            <input type="number" required name="requestsPerMinute" {...VOICE_LIMITS.requestsPerMinute}
              defaultValue={config.requestsPerMinute} className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2" />
          </label>
          <label>
            Максимум токенов на ответ
            <input type="number" required name="maxOutputTokens" {...VOICE_LIMITS.maxOutputTokens}
              defaultValue={config.maxOutputTokens} className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2" />
          </label>
        </div>
        <button type="submit" className="rounded-xl bg-gray-900 px-4 py-2 font-semibold text-white disabled:opacity-50">
          {saving ? "Сохранение…" : "Сохранить"}
        </button>
        <p role="status" className="text-gray-600 empty:hidden">{message}</p>
      </fieldset>
    </form>
  );
}

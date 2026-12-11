"use client";

import {
  useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore,
} from "react";
import {
  canPreview, CloudError, interpret, loadModels, type CloudModel, type CloudQuestion,
} from "@/lib/subaru-voice/cloud-client";
import {
  hasMicrophoneApi, hasRussianVoice, listenOnce, speakRussian, subscribeToVoices,
} from "@/lib/subaru-voice/speech";

interface Props {
  ask: (text: string, signal: AbortSignal) => Promise<{ answer: string; cloud?: CloudQuestion }>;
  alertText: string | null;
  resetId: number;
  watchLabel: string | null;
  stopWatch: () => void;
}

const phrases = ["Температура двигателя", "Какое напряжение?", "Какие ошибки?", "Помощь"];
const providerName = { openai: "OpenAI", gemini: "Google Gemini" };
const preference = "subaru.voice.model";
const pending = {
  mic: "Слушаю · до 8 секунд",
  local: "Обрабатываю…",
  models: "Загружаю модели…",
  cloud: "Жду ответ модели…",
};
const secondary = "min-h-9 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:border-gray-400 disabled:opacity-50";
const primary = "min-h-11 rounded-lg bg-gray-900 px-3 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40";
const field = "min-h-11 min-w-0 rounded-lg border border-gray-300 bg-white px-2.5 text-base text-gray-900 focus:border-gray-900 focus:outline-none sm:text-sm";
const unavailable = () => false;

export function VoicePanel(props: Props) {
  const [muted, setMuted] = useState(false);
  const [open, setOpen] = useState(false);
  // A new vehicle/connection gets fresh answers, requests, consent and credentials.
  return <VoiceSession key={props.resetId} {...props} muted={muted} setMuted={setMuted} open={open} setOpen={setOpen} />;
}

function VoiceSession({
  ask, alertText, watchLabel, stopWatch, muted, setMuted, open, setOpen,
}: Props & { muted: boolean; setMuted: (value: boolean) => void; open: boolean; setOpen: (value: boolean) => void }) {
  const mic = useSyncExternalStore(subscribeToVoices, hasMicrophoneApi, unavailable);
  const voice = useSyncExternalStore(subscribeToVoices, hasRussianVoice, unavailable);
  const [micConsent, setMicConsent] = useState(false);
  const [confirmMic, setConfirmMic] = useState(false);
  const [draft, setDraft] = useState("");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [explanation, setExplanation] = useState("");
  const [preview, setPreview] = useState<CloudQuestion>();
  const [models, setModels] = useState<CloudModel[]>([]);
  const [model, setModel] = useState<CloudModel>();
  const [apiKey, setApiKey] = useState("");
  const [notice, setNotice] = useState("");
  const [audioError, setAudioError] = useState(false);
  const [phase, setPhase] = useState<keyof typeof pending>();
  const job = useRef<AbortController | null>(null);
  const stopAudio = useRef<(() => void) | undefined>(undefined);
  const mutedNow = useRef(muted);
  const askNow = useRef(ask);
  const busy = !!phase;
  const cloudOpen = models.length > 0;
  const recipient = model && `${providerName[model.provider]} · ${model.model}`;

  // Live polling or a scan can start during the eight seconds of dictation.
  useLayoutEffect(() => {
    askNow.current = ask;
    mutedNow.current = muted;
  }, [ask, muted]);

  const silence = useCallback(() => {
    stopAudio.current?.();
    stopAudio.current = undefined;
  }, []);

  const cancel = useCallback(() => {
    job.current?.abort();
    job.current = null;
    silence();
    setPhase(undefined);
    setConfirmMic(false);
  }, [silence]);

  useLayoutEffect(() => {
    const hide = () => {
      cancel();
      setPreview(undefined);
    };
    const visibility = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      job.current?.abort();
      job.current = null;
      silence();
    };
  }, [cancel, silence]);

  function speak(text: string) {
    silence();
    // Mute may have changed while the local or cloud answer was pending.
    if (mutedNow.current || document.hidden) return;
    setAudioError(false);
    stopAudio.current = speakRussian(text, () => setAudioError(true));
  }

  const announce = useEffectEvent((text: string) => {
    if (muted || document.hidden || !voice) return;
    if (phase === "mic") cancel();
    speak(text);
  });
  useEffect(() => {
    if (!alertText || document.hidden) return;
    // Don't replay when the user unmutes or the voice list changes.
    const timeout = setTimeout(() => announce(alertText), 0);
    return () => clearTimeout(timeout);
  }, [alertText]);

  async function run(kind: keyof typeof pending, task: (signal: AbortSignal) => Promise<void>) {
    if (job.current || document.hidden) return;
    silence();
    setConfirmMic(false);
    setNotice("");
    setPhase(kind);
    const controller = new AbortController();
    job.current = controller;
    try {
      await task(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (kind === "cloud" || kind === "models") {
        const message = error instanceof CloudError ? error.message : "Облако недоступно.";
        setNotice(`${message} Доступны базовые команды. Автоповтора нет.`);
        setModel(undefined);
        setApiKey("");
      } else {
        setNotice("Не удалось получить ответ. Попробуйте ещё раз.");
      }
    } finally {
      if (job.current === controller) {
        job.current = null;
        setPhase(undefined);
      }
    }
  }

  function submit(input?: string) {
    if (input !== undefined && !input.trim()) return;
    void run(input === undefined ? "mic" : "local", async (signal) => {
      setPreview(undefined);
      setExplanation("");
      setQuestion("");
      setAnswer("");
      let text = input?.trim();
      if (!text) {
        try {
          text = await listenOnce(signal);
        } catch (error) {
          if (!signal.aborted) setNotice(error instanceof Error ? error.message : "Введите вопрос вручную.");
          return;
        }
        if (signal.aborted || document.hidden) return;
        setPhase("local");
      }
      setQuestion(text);
      setDraft("");
      const result = await askNow.current(text, signal);
      if (signal.aborted || document.hidden) return;
      setAnswer(result.answer);
      speak(result.answer);
      if (result.cloud) {
        if (canPreview(result.cloud)) {
          setPreview({ question: result.cloud.question, codes: [...result.cloud.codes] });
        } else {
          setNotice("Для облака задайте короткий вопрос без VIN, команд адаптера и журналов.");
        }
      }
    });
  }

  function chooseModel(next?: CloudModel) {
    cancel();
    try {
      if (next) localStorage.setItem(preference, next.model);
      else localStorage.removeItem(preference);
    } catch { /* Private browsing: preferences are optional. */ }
    setModel(next);
    setApiKey("");
    setExplanation("");
    setNotice("");
  }

  function toggleCloud() {
    if (cloudOpen) {
      chooseModel();
      setModels([]);
      return;
    }
    void run("models", async (signal) => {
      const list = await loadModels(signal);
      if (signal.aborted || document.hidden) return;
      if (!list.length) throw new CloudError("Нет доступных моделей.");
      setModels(list);
      try {
        const last = localStorage.getItem(preference);
        setModel(list.find((item) => item.model === last));
      } catch { /* The user can always select a model manually. */ }
    });
  }

  function sendOnce() {
    if (!model || !preview || !apiKey.trim()) return;
    void run("cloud", async (signal) => {
      setPreview(undefined);
      const text = await interpret(model, apiKey, preview, signal);
      if (signal.aborted || document.hidden) return;
      setExplanation(text);
      speak(text);
    });
  }

  return (
    <section aria-label="Голосовой помощник Subaru" className="mb-3 min-w-0 space-y-2.5 rounded-xl border border-gray-200 bg-white p-3 text-xs text-gray-900 sm:p-3.5">
      <div className="flex items-center gap-2">
        <button type="button" className="min-h-11 min-w-0 flex-1 text-left" aria-expanded={open} onClick={() => {
          if (open) cancel();
          setOpen(!open);
        }}>
          <span className="text-sm font-bold">Голосовой помощник <span aria-hidden="true">{open ? "▴" : "▾"}</span></span>
          <span className="mt-0.5 block text-[11px] text-gray-600">
            {recipient ? `Базовый + ${recipient}` : "Базовый · без платных API"}
          </span>
        </button>
        {(open || watchLabel) && <button type="button" aria-pressed={muted} className={secondary} onClick={() => {
          silence();
          setMuted(!muted);
        }}>
          {muted ? "Включить звук" : "Выключить звук"}
        </button>}
        {mic && (
          <button type="button" aria-label={phase === "mic" ? "Отменить запись" : "Задать вопрос голосом"}
            disabled={busy && phase !== "mic"}
            className={`grid size-11 shrink-0 place-items-center rounded-lg text-white disabled:opacity-40 ${phase === "mic" ? "bg-red-700" : "bg-emerald-700 hover:bg-emerald-800"}`}
            onClick={() => {
              setOpen(true);
              if (phase === "mic") cancel();
              else if (micConsent) submit();
              else setConfirmMic(!confirmMic);
            }}>
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              {phase === "mic" ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /> : (
                <><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" /></>
              )}
            </svg>
          </button>
        )}
        {!mic && !open && <button type="button" className={secondary} onClick={() => setOpen(true)}>Открыть</button>}
      </div>
      {watchLabel && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-emerald-950">
          <span><strong>Оповещение:</strong> {watchLabel}</span>
          <button type="button" className={secondary} onClick={stopWatch}>Отключить</button>
        </div>
      )}
      {alertText && <p role="alert" className="rounded-lg bg-amber-50 p-2.5 font-semibold text-amber-950">{alertText}</p>}
      {open && <>
      <form className="flex gap-1.5" onSubmit={(event) => {
        event.preventDefault();
        submit(draft);
      }}>
        <input className={`${field} flex-1`} aria-label="Вопрос помощнику" placeholder="Ваш вопрос" value={draft}
          maxLength={400} disabled={busy} autoComplete="off" enterKeyHint="send" onFocus={silence}
          onChange={(event) => { setDraft(event.target.value); setPreview(undefined); }} />
        <button type="submit" className={primary} disabled={busy || !draft.trim()}>Спросить</button>
      </form>
      {confirmMic && (
        <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 leading-relaxed text-emerald-950">
          <p>Браузер может отправлять речь своему онлайн-сервису для распознавания. QHub не получает аудио. Разрешить до конца сеанса?</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={primary} onClick={() => { setMicConsent(true); submit(); }}>Разрешить и говорить</button>
            <button type="button" className={secondary} onClick={() => setConfirmMic(false)}>Ввести текст</button>
          </div>
        </div>
      )}
      <div className="space-y-1 text-[11px] leading-snug text-gray-600">
        <p>{mic ? "Микрофон браузера · возможна онлайн-обработка." : "Распознавание речи в браузере недоступно."} Можно надиктовать вопрос на клавиатуре.</p>
        {!voice && <p>Нет русского голоса на устройстве. Ответы доступны текстом.</p>}
        {voice && audioError && <p>Не удалось озвучить ответ. Нажмите «Повторить».</p>}
        {micConsent && <button type="button" className="py-1 underline" onClick={() => {
          if (phase === "mic") cancel();
          setMicConsent(false);
        }}>Отозвать согласие на распознавание</button>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {phrases.map((phrase) => (
          <button type="button" key={phrase} className={secondary} disabled={busy} onClick={() => submit(phrase)}>{phrase}</button>
        ))}
      </div>
      {phase && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 px-2.5 py-1.5">
          <span role="status" className="font-semibold">{pending[phase]}</span>
          <button type="button" className={secondary} onClick={cancel}>Отмена</button>
        </div>
      )}
      {question && (
        <div className="space-y-1.5 rounded-lg bg-gray-50 p-2.5 leading-relaxed wrap-anywhere">
          <p className="text-gray-600">{question}</p>
          <div aria-live="polite" className="space-y-1.5 whitespace-pre-wrap">
            {answer && <p className="font-medium">{answer}</p>}
            {explanation && <p className="border-t border-gray-200 pt-1.5"><strong>{recipient} · мнение ИИ</strong><br />{explanation}</p>}
          </div>
          {voice && answer && <button type="button" className={secondary} disabled={busy || muted} onClick={() => speak(explanation || answer)}>Повторить</button>}
        </div>
      )}
      {notice && <p role="status" className="rounded-lg bg-amber-50 p-2.5 text-amber-950">{notice}</p>}

      <div className="space-y-2 border-t border-gray-100 pt-2">
        <button type="button" className="min-h-9 text-left font-semibold text-emerald-800" aria-expanded={cloudOpen}
          disabled={busy && phase !== "cloud"} onClick={toggleCloud}>
          {cloudOpen ? "Отключить облако" : preview ? "Объяснить в облаке · личный ключ" : "Умный режим · облако с личным ключом"}
        </button>
        {cloudOpen && (
          <div className="space-y-2 leading-relaxed">
            <p className="text-gray-600">Команды выполняются локально. Только с вашего согласия QHub передаст выбранному провайдеру вопрос, коды ошибок и ваш API-ключ. Оплата по тарифу владельца ключа.</p>
            <select aria-label="Облачная модель" className={`${field} w-full`} value={model ? models.indexOf(model) : ""}
              onChange={(event) => chooseModel(models[Number(event.target.value)])}>
              <option value="" disabled>Выберите модель</option>
              {models.map((item, i) => (
                <option value={i} key={`${item.provider}:${item.model}`}>{providerName[item.provider]} · {item.model}</option>
              ))}
            </select>
            {model && (
              <>
                <div className="flex gap-1.5">
                  <input type="password" aria-label={`API-ключ ${providerName[model.provider]}`} placeholder="Личный API-ключ"
                    className={`${field} flex-1`} value={apiKey} disabled={phase === "cloud"} maxLength={512}
                    autoComplete="off" spellCheck={false} autoCapitalize="none" onChange={(event) => setApiKey(event.target.value)} />
                  <button type="button" className={secondary} disabled={!apiKey} onClick={() => chooseModel()}>Забыть ключ</button>
                </div>
                <p className="text-[11px] text-gray-600">Ключ только в памяти этой страницы. При смене модели он удаляется.</p>
                {preview && (
                  <div className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-950 wrap-anywhere">
                    <p className="font-semibold">Получатель: {recipient} через QHub</p>
                    <p className="whitespace-pre-wrap">Вопрос: {preview.question}</p>
                    <p>Коды: {preview.codes.join(", ") || "нет"}</p>
                    <p>Запрос по вашему ключу может быть платным. Отмена не гарантирует возврат средств.</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={primary} disabled={busy || !apiKey.trim()} onClick={sendOnce}>Согласен, отправить один раз</button>
                      <button type="button" className={secondary} onClick={() => setPreview(undefined)}>Не отправлять</button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
      </>}
    </section>
  );
}

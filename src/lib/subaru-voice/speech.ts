// Safari and Chromium expose different names for the same experimental API.
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;

function recognitionApi() {
  const browser = window as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export function hasMicrophoneApi() {
  return !!recognitionApi();
}

const noSpeech = "Не расслышал вопрос. Повторите или введите текст.";
const recognitionErrors: Record<string, string> = {
  "no-speech": noSpeech,
  "not-allowed": "Нет доступа к микрофону. Проверьте разрешения браузера.",
  "service-not-allowed": "Браузер запретил распознавание речи.",
  "audio-capture": "Микрофон занят или недоступен.",
  network: "Сервис распознавания речи недоступен. Проверьте сеть.",
  "language-not-supported": "Браузер не поддерживает распознавание русской речи.",
};

// Invoke only inside a user gesture after explaining the browser's audio service.
export function listenOnce(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const Api = recognitionApi();
    if (!Api || signal.aborted || document.hidden) {
      reject(new Error("Распознавание речи недоступно."));
      return;
    }

    let recognition: Recognition | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let done = false;
    function finish(text: string, error = noSpeech) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (recognition) {
        recognition.onresult = recognition.onerror = recognition.onend = null;
        try {
          recognition.abort();
        } catch {
          // Some engines throw when already stopped.
        }
      }
      if (text) resolve(text);
      else reject(new Error(error));
    }
    function cancel() {
      finish("", "Отменено.");
    }
    try {
      recognition = new Api();
      recognition.lang = "ru-RU";
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.onresult = ({ results }) => {
        const result = results[0];
        if (result?.isFinal) finish(result[0]?.transcript?.trim() ?? "");
      };
      recognition.onerror = ({ error }) => finish("", recognitionErrors[error] ?? "Не удалось распознать речь.");
      recognition.onend = () => finish("");
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => finish("", "Прошло 8 секунд. Нажмите микрофон ещё раз."), 8000);
      recognition.start();
    } catch {
      finish("", "Не удалось включить микрофон.");
    }
  });
}

function russianVoice() {
  try {
    return window.speechSynthesis?.getVoices().find(
      (voice) => voice.localService && /^ru(?:[-_]|$)/i.test(voice.lang),
    );
  } catch {
    return undefined;
  }
}

export function hasRussianVoice() {
  return !!window.SpeechSynthesisUtterance && !!russianVoice();
}

export function subscribeToVoices(notify: () => void) {
  const synth = window.speechSynthesis;
  synth?.addEventListener?.("voiceschanged", notify);
  return () => synth?.removeEventListener?.("voiceschanged", notify);
}

// Never fall back to a remote voice or the device's default language.
export function speakRussian(text: string, onError: () => void) {
  const voice = russianVoice();
  if (!voice || document.hidden) return;
  const synth = window.speechSynthesis;
  try {
    const message = new window.SpeechSynthesisUtterance(text);
    message.lang = "ru-RU";
    message.voice = voice;
    let active = true;
    message.onend = () => { active = false; };
    message.onerror = () => {
      if (active) onError();
      active = false;
    };
    synth.speak(message);
    return () => {
      if (!active) return;
      active = false;
      synth.cancel();
    };
  } catch {
    onError();
  }
}

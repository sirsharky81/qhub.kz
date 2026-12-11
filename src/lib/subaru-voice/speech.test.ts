import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasMicrophoneApi, hasRussianVoice, listenOnce, speakRussian } from "./speech";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { hidden: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

class Recognition {
  start = vi.fn();
  abort = vi.fn();
  onerror!: (event: { error: string }) => void;
  onend!: () => void;
  onresult!: (event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;
}

function browser() {
  const mic = new Recognition();
  vi.stubGlobal("window", { webkitSpeechRecognition: class { constructor() { return mic; } } });
  return mic;
}

describe("single browser dictation", () => {
  it("uses a final Russian transcript, then detaches before aborting", async () => {
    const mic = browser();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(hasMicrophoneApi()).toBe(true);
    const result = listenOnce(new AbortController().signal);
    expect(mic).toMatchObject({ lang: "ru-RU", continuous: false, interimResults: false });
    expect(mic.start).toHaveBeenCalledOnce();
    mic.onresult({ results: [{ isFinal: false, 0: { transcript: "ввод" } }] });
    expect(mic.abort).not.toHaveBeenCalled();
    mic.onresult({ results: [{ isFinal: true, 0: { transcript: "  Помощь " } }] });
    await expect(result).resolves.toBe("Помощь");
    expect(mic.abort).toHaveBeenCalledOnce();
    expect(mic.onend).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("times out even when the browser emits no events", async () => {
    const mic = browser();
    const result = listenOnce(new AbortController().signal);
    vi.advanceTimersByTime(7999);
    expect(mic.abort).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await expect(result).rejects.toThrow("8 секунд");
    expect(mic.abort).toHaveBeenCalledOnce();
  });

  it.each(["abort", "error", "end", "start"])("stops and ignores late events on %s", async (cause) => {
    const mic = browser();
    const controller = new AbortController();
    if (cause === "start") mic.start.mockImplementation(() => { throw new Error(); });
    const result = listenOnce(controller.signal);
    const late = mic.onresult;
    if (cause === "abort") controller.abort();
    if (cause === "error") mic.onerror({ error: "not-allowed" });
    if (cause === "end") mic.onend();
    late?.({ results: [{ isFinal: true, 0: { transcript: "поздно" } }] });
    await expect(result).rejects.toThrow();
    expect(mic.abort).toHaveBeenCalledOnce();
    expect(mic.onresult).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("doesn't start in a hidden tab or without a recognition API", async () => {
    const mic = browser();
    vi.stubGlobal("document", { hidden: true });
    await expect(listenOnce(new AbortController().signal)).rejects.toThrow();
    expect(mic.start).not.toHaveBeenCalled();
    vi.stubGlobal("window", {});
    expect(hasMicrophoneApi()).toBe(false);
  });
});

describe("device speech", () => {
  it("only speaks with a local Russian voice and ignores cancellation errors", () => {
    const voices = [{ lang: "ru-RU", localService: false }, { lang: "en-US", localService: true }];
    const synth = { getVoices: () => voices, speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal("window", { speechSynthesis: synth, SpeechSynthesisUtterance: class {} });
    const onError = vi.fn();
    expect(hasRussianVoice()).toBe(false);
    speakRussian("Ответ", onError);
    expect(synth.speak).not.toHaveBeenCalled();
    voices.push({ lang: "ru-RU", localService: true });
    expect(hasRussianVoice()).toBe(true);
    const stop = speakRussian("Ответ", onError);
    const message = synth.speak.mock.calls[0][0];
    expect(message).toMatchObject({ lang: "ru-RU", voice: voices[2] });
    stop?.();
    message.onerror();
    expect(synth.cancel).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    vi.stubGlobal("document", { hidden: true });
    speakRussian("Оповещение", onError);
    expect(synth.speak).toHaveBeenCalledOnce();
  });
});

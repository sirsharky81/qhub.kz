import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canPreview, interpret, loadModels } from "./cloud-client";

const model = { provider: "openai", model: "gpt-4.1-mini" } as const;
const key = "fake-test-key";
const preview = { question: "Что общего у этих ошибок?", codes: ["P0301", "B1234"] };
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("cloud request boundary", () => {
  it("loads only valid models without a key or a question", async () => {
    request.mockResolvedValue(Response.json({ models: [model, null, { ...model, provider: "other" }] }));
    await expect(loadModels(new AbortController().signal)).resolves.toEqual([model]);
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("/api/subaru-voice/interpret");
    expect(options?.method).toBe("GET");
    expect(options?.body).toBeUndefined();
  });

  it("preview has no side effects and POST includes only explicitly allowed fields", async () => {
    const input = { ...preview, vin: "private", log: "raw" };
    expect(canPreview(input)).toBe(true);
    expect(canPreview({ ...input, question: "Почему связаны B1234 и C1122?" })).toBe(true);
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValue(Response.json({ answer: "  Ответ  " }));
    await expect(interpret(model, key, input, new AbortController().signal)).resolves.toBe("Ответ");
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("/api/subaru-voice/interpret");
    expect(options).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" });
    expect(JSON.parse(String(options?.body))).toEqual({ ...model, apiKey: key, ...preview });
  });

  it.each([
    "JF2SKABC012345678", "VIN: JF2 SKABC 012345678", "JF2 SKABC 012345678", "ATZ", "AT SH 7E0", "04",
    "что значит 22F190?", "01 0C", "7E8 03 41 05 7C", "отчёт\nномер", "sk-abcdef",
  ])("blocks identifiers, secrets and raw commands: %s", async (question) => {
    const input = { question, codes: [] };
    expect(canPreview(input)).toBe(false);
    await expect(interpret(model, key, input, new AbortController().signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("won't submit a key embedded in text, an invalid DTC or an empty key", async () => {
    const signal = new AbortController().signal;
    await expect(interpret(model, key, { ...preview, question: key }, signal)).rejects.toThrow();
    await expect(interpret(model, key, { ...preview, codes: ["7E0"] }, signal)).rejects.toThrow();
    await expect(interpret(model, " ", preview, signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([401, 429, 500, 200])("never retries or shows unsafe error bodies for %i", async (status) => {
    request.mockResolvedValue(Response.json({ error: key }, { status }));
    await expect(interpret(model, key, preview, new AbortController().signal)).rejects.not.toThrow(key);
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(["cancel", "timeout"])("aborts a pending POST on %s without retry", async (reason) => {
    vi.useFakeTimers();
    request.mockImplementation((_, options) => new Promise((_, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new Error("interrupted")));
    }));
    const controller = new AbortController();
    const result = interpret(model, key, preview, controller.signal);
    if (reason === "cancel") controller.abort();
    else vi.advanceTimersByTime(20_000);
    await expect(result).rejects.toThrow();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

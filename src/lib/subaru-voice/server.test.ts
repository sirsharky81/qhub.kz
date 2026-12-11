import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as adminGet, PUT } from "@/app/api/admin/subaru-voice/route";
import { GET, POST } from "@/app/api/subaru-voice/interpret/route";
import { isAdminAuthenticated } from "@/lib/admin/session";
import { isRedisConfigured, redisExpire, redisGetJson, redisIncr, redisSet } from "@/lib/redis/commands";
import { DEFAULT_VOICE_CONFIG } from "./config";

vi.mock("@/lib/admin/session", () => ({ isAdminAuthenticated: vi.fn() }));
vi.mock("@/lib/redis/commands", () => ({
  isRedisConfigured: vi.fn(), redisGetJson: vi.fn(), redisSet: vi.fn(), redisIncr: vi.fn(), redisExpire: vi.fn(),
}));

const upstream = vi.fn<typeof fetch>();
const config = {
  enabled: true, models: ["gpt-5.4-mini", "gemini-3.1-flash-lite"], requestsPerMinute: 3, maxOutputTokens: 180,
};
const input = {
  provider: "openai", model: config.models[0], apiKey: "sk-user-secret-test",
  question: "Что общего у этих ошибок?", codes: ["P0123", "U0100", "C00AF"],
};
const answer = "Для уточнения причины недостаточно данных.";

function request(body: unknown, method = "POST", signal?: AbortSignal) {
  return new Request("https://example.test/", {
    method, signal, headers: { "content-type": "application/json", "x-real-ip": "192.0.2.1" },
    body: JSON.stringify(body),
  });
}

function completion(content: unknown) {
  return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", upstream);
  vi.stubEnv("OPENAI_API_KEY", "not-the-users-key");
  vi.mocked(isRedisConfigured).mockReturnValue(true);
  vi.mocked(redisGetJson).mockResolvedValue(config);
  vi.mocked(redisIncr).mockResolvedValue(1);
  vi.mocked(isAdminAuthenticated).mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Subaru voice configuration", () => {
  it("requires an admin session to read or change settings", async () => {
    vi.mocked(isAdminAuthenticated).mockResolvedValue(false);
    expect((await adminGet()).status).toBe(401);
    expect((await PUT(request(config, "PUT"))).status).toBe(401);
    expect(redisGetJson).not.toHaveBeenCalled();
    expect(redisSet).not.toHaveBeenCalled();
  });

  it("saves only approved settings, exposing only enabled model pairs publicly", async () => {
    expect(await (await PUT(request(config, "PUT"))).json()).toEqual(config);
    expect(redisSet).toHaveBeenCalledWith("qhub:subaru-voice:config", JSON.stringify(config));
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ models: [
      { provider: "openai", model: config.models[0] }, { provider: "gemini", model: config.models[1] },
    ] });
  });

  it("rejects extra fields, unapproved models and out-of-range limits", async () => {
    for (const patch of [{ models: ["custom"] }, { models: [] }, { apiKey: input.apiKey },
      { requestsPerMinute: 0 }, { requestsPerMinute: 1.5 }, { maxOutputTokens: 99999 }, { enabled: "yes" }]) {
      expect((await PUT(request({ ...config, ...patch }, "PUT"))).status).toBe(400);
    }
    expect(redisSet).not.toHaveBeenCalled();
  });

  it("fails closed on missing, corrupt, disabled or inaccessible settings", async () => {
    vi.mocked(redisGetJson).mockResolvedValue(null);
    expect(await (await adminGet()).json()).toEqual(DEFAULT_VOICE_CONFIG);
    for (const value of [null, { ...config, apiKey: "bad" }, { ...config, enabled: false }]) {
      vi.mocked(redisGetJson).mockResolvedValue(value);
      expect(await (await GET()).json()).toEqual({ models: [] });
      expect((await POST(request(input))).status).toBe(403);
    }
    vi.mocked(redisGetJson).mockRejectedValue(new Error());
    expect(await (await GET()).json()).toEqual({ models: [] });
    expect((await POST(request(input))).status).toBe(503);
    vi.mocked(isRedisConfigured).mockReturnValue(false);
    expect((await PUT(request(config, "PUT"))).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe("Subaru cloud explanations", () => {
  it("rejects mismatched providers, unapproved requests, VINs, raw context and invalid codes", async () => {
    for (const patch of [
      { provider: "gemini" }, { model: "../custom" }, { apiKey: "" }, { apiKey: "key\r\nX-Other: value" },
      { question: " " }, { question: input.apiKey }, { question: "VIN 4S4BTGUD1R1234567" },
      { question: "Что значит 4s4btgud1r1234567?" }, { question: "7E8 06 41 00 BE 3E" },
      { question: "4S4-BTGUD1R-1234567" }, { question: "AT Z" }, { question: "0x7E0 22 FF" },
      { question: "P0101 P0102 P0103 P0104 P0105 P0106 P0107" },
      { question: "x".repeat(5000) }, { context: {} }, { codes: ["P4123"] }, { codes: ["P0123-00"] },
      { codes: [123] }, { codes: Array(9).fill("P0123") }, { codes: undefined },
    ]) {
      expect((await POST(request({ ...input, ...patch }))).status).toBe(400);
    }
    expect((await POST(request({ ...input, model: "gpt-5.4-nano" }))).status).toBe(403);
    expect(redisIncr).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("accepts eight distinct DTCs including a code repeated in the question", async () => {
    upstream.mockResolvedValue(completion(answer));
    const codes = [...input.codes, "B0001", "P0102", "P0103", "P0104", "P0105"];
    expect((await POST(request({ ...input, question: "Что значит P0123?", codes }))).ok).toBe(true);
  });

  it("enforces quotas before spending and fails closed if counting fails", async () => {
    vi.mocked(redisIncr).mockResolvedValueOnce(4).mockRejectedValueOnce(new Error());
    expect((await POST(request(input))).status).toBe(429);
    expect((await POST(request(input))).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("sends the personal key only in the OpenAI header, never in the prompt or Redis", async () => {
    upstream.mockResolvedValue(completion(answer));
    const response = await POST(request(input));
    expect(await response.json()).toEqual({ answer });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(upstream).toHaveBeenCalledOnce();
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init).toMatchObject({ redirect: "error", cache: "no-store", headers: { Authorization: `Bearer ${input.apiKey}` } });
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: input.model, store: false, max_completion_tokens: config.maxOutputTokens });
    expect(JSON.parse(body.messages[1].content)).toEqual({ question: input.question, codes: input.codes });
    expect(init?.body).not.toContain(input.apiKey);
    expect(redisIncr).toHaveBeenCalledWith(expect.stringMatching(/^qhub:subaru-voice:rl:\d+:[a-f0-9]{64}$/));
    expect(redisExpire).toHaveBeenCalledWith(vi.mocked(redisIncr).mock.calls[0][0], 120);
    expect(redisSet).not.toHaveBeenCalled();
  });

  it("uses the fixed Gemini endpoint with a header key and token cap", async () => {
    upstream.mockResolvedValue(Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: answer }] } }] }));
    const apiKey = "AIza-test-personal";
    const response = await POST(request({ ...input, provider: "gemini", model: config.models[1], apiKey }));
    expect(await response.json()).toEqual({ answer });
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent");
    expect(JSON.parse(String(init?.body)).generationConfig.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
    expect(init).toMatchObject({ redirect: "error", headers: { "x-goog-api-key": apiKey } });
    expect(init?.body).not.toContain(apiKey);
    expect(JSON.parse(String(init?.body)).generationConfig.maxOutputTokens).toBe(config.maxOutputTokens);
  });

  it("rejects actions, key echoes, upstream failures and redirects without leaking or retrying", async () => {
    const log = vi.spyOn(console, "error");
    for (const response of [
      completion('{"action":"clear"}'), completion(input.apiKey), completion(null),
      Response.json({ choices: [{ finish_reason: "tool_calls", message: { content: answer } }] }),
      new Response(input.apiKey, { status: 401 }), Response.redirect("https://example.test/"),
      new Error(input.apiKey),
    ]) {
      upstream.mockClear();
      if (response instanceof Error) upstream.mockRejectedValueOnce(response);
      else upstream.mockResolvedValueOnce(response);
      const result = await POST(request(input));
      expect(result.ok).toBe(false);
      expect(await result.json()).toEqual({ error: "Облачный ответ недоступен" });
      expect(upstream).toHaveBeenCalledOnce();
    }
    expect(log).not.toHaveBeenCalled();
  });

  it("does not send cancelled requests", async () => {
    const response = await POST(request(input, "POST", AbortSignal.abort()));
    expect(response.ok).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("forwards cancellation and discards late text", async () => {
    const controller = new AbortController();
    upstream.mockImplementationOnce(async () => {
      controller.abort();
      return completion(answer);
    });
    expect((await POST(request(input, "POST", controller.signal))).ok).toBe(false);
    expect(upstream.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});

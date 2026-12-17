import { describe, expect, it, vi } from "vitest";
import {
  buildKosKeyRegisterFrame,
  decodeKosKeyStatusByte,
  encodeMitsubishiKosPin,
  extractKosRoutineStatusByte,
  finishKosRegistration,
  normalizeKosPin,
  normalizeKosSecurityCode,
  parseKosKeyCountFrom2161,
  parseKosVinFrom1A90,
  registerKosKey,
  runKosPreflightCheck,
  runKosSecurityInfoCheck,
} from "../mitsubishi-kos-keys";
import type { ObdBleSession } from "../obd-session";

describe("mitsubishi-kos-keys protocol", () => {
  it("encodes 4-hex-digit KOS PIN per MutDiag.dll 0x060004E7 mode=1", () => {
    expect(encodeMitsubishiKosPin("8A42")).toBe("C82A7412");
    expect(encodeMitsubishiKosPin("0146")).toBe("C0217416");
    expect(encodeMitsubishiKosPin("0000")).toBe("C0207010");
    expect(encodeMitsubishiKosPin("FFFF")).toBe("CF2F7F1F");
    expect(encodeMitsubishiKosPin(" 8a 42 ")).toBe("C82A7412");
  });

  it("rejects invalid PIN and Security Code inputs", () => {
    expect(() => normalizeKosPin("8A4")).toThrow(/4 HEX/);
    expect(() => normalizeKosPin("8A4G")).toThrow(/4 HEX/);
    expect(() => normalizeKosSecurityCode("12345")).toThrow(/6 HEX/);
    expect(normalizeKosSecurityCode("")).toBe("000000");
    expect(normalizeKosSecurityCode("a1 b2 c3")).toBe("A1B2C3");
  });

  it("builds exact 9-byte 31 2B and 31 2C frames", () => {
    expect(buildKosKeyRegisterFrame("first", "8A42")).toBe("31 2B C8 2A 74 12 00 00 00");
    expect(buildKosKeyRegisterFrame("additional", "8A42")).toBe("31 2C C8 2A 74 12 00 00 00");
    expect(buildKosKeyRegisterFrame("first", "0146", "112233")).toBe("31 2B C0 21 74 16 11 22 33");
  });

  it("decodes KOS routine status bytes ($00..$8F)", () => {
    expect(decodeKosKeyStatusByte(0x01).ok).toBe(true);
    expect(decodeKosKeyStatusByte(0x00).severity).toBe("retry");
    expect(decodeKosKeyStatusByte(0x05).severity).toBe("fatal");
    expect(decodeKosKeyStatusByte(0x8a).severity).toBe("lockout");
    expect(decodeKosKeyStatusByte(0x8b).severity).toBe("lockout");
    expect(decodeKosKeyStatusByte(0x8c).severity).toBe("fatal");
  });

  it("parses VIN from 1A 90 and key count from 21 61", () => {
    const vinAscii = "JMBXTGK1WJZ001234";
    const payload = [0x90, ...Array.from(vinAscii).map((ch) => ch.charCodeAt(0))];
    expect(parseKosVinFrom1A90(payload)).toBe(vinAscii);
    expect(parseKosKeyCountFrom2161([0x61, 0x02])).toBe(2);
    expect(extractKosRoutineStatusByte([0x2b, 0x00, 0x00, 0x05], 4)).toBe(0x05);
    expect(extractKosRoutineStatusByte([0x2b, 0x8a], 4)).toBe(0x8a);
  });

  it("executes full preflight -> security check -> 1st key -> 2nd key -> finish sequence", async () => {
    const sent: Array<{ tx: string; rx: string; cmd: string }> = [];
    const vinBytes = Array.from("JMBXTGK1WJZ001234").map((ch) => ch.charCodeAt(0));

    const mockSession = {
      getElm: () => ({
        sendCommand: vi.fn().mockResolvedValue("12.8V"),
      }),
      sendUds: vi.fn(async (_proto: string, tx: string, rx: string, cmd: string) => {
        sent.push({ tx, rx, cmd });
        if (tx === "773" && cmd === "10 92") return { raw: "50 92", parsed: { kind: "positive", payload: [0x92] } };
        if (tx === "773" && cmd === "31 30 30") return { raw: "71 30 00", parsed: { kind: "positive", payload: [0x30, 0x00] } };
        if (tx === "773" && cmd === "1A 90") return { raw: "5A 90 ...", parsed: { kind: "positive", payload: [0x90, ...vinBytes] } };
        if (tx === "773" && cmd === "21 61") {
          const count = sent.some((s) => s.cmd.startsWith("31 2C")) ? 2 : 1;
          return { raw: `61 61 0${count}`, parsed: { kind: "positive", payload: [0x61, count] } };
        }
        if (tx === "773" && (cmd === "21 6D" || cmd === "21 6E")) {
          return { raw: "61 6D 00 00", parsed: { kind: "positive", payload: [0x6d, 0x00, 0x00] } };
        }
        if (tx === "773" && cmd === "31 09") return { raw: "71 09 00 00 01", parsed: { kind: "positive", payload: [0x09, 0x00, 0x00, 0x01] } };
        if (tx === "773" && cmd === "31 0A") return { raw: "71 0A 00 00 00 00 01", parsed: { kind: "positive", payload: [0x0a, 0x00, 0x00, 0x00, 0x00, 0x01] } };
        if (tx === "7E0" && cmd === "10 92") return { raw: "50 92", parsed: { kind: "positive", payload: [0x92] } };
        if (tx === "7E0" && cmd === "31 06") return { raw: "71 06 01", parsed: { kind: "positive", payload: [0x06, 0x01] } };
        if (tx === "773" && cmd.startsWith("31 2B")) return { raw: "71 2B 00 00 01", parsed: { kind: "positive", payload: [0x2b, 0x00, 0x00, 0x01] } };
        if (tx === "773" && cmd.startsWith("31 2C")) return { raw: "71 2C 00 00 01", parsed: { kind: "positive", payload: [0x2c, 0x00, 0x00, 0x01] } };
        if (tx === "773" && cmd === "10 81") return { raw: "50 81", parsed: { kind: "positive", payload: [0x81] } };
        return { raw: "NO DATA", parsed: { kind: "empty", payload: [] } };
      }),
    } as unknown as ObdBleSession;

    const pre = await runKosPreflightCheck(mockSession);
    expect(pre.kosResponded).toBe(true);
    expect(pre.batteryVolts).toBe(12.8);
    expect(pre.vin).toBe("JMBXTGK1WJZ001234");
    expect(pre.registeredKeyCount).toBe(1);

    const sec = await runKosSecurityInfoCheck(mockSession);
    expect(sec.ok).toBe(true);
    expect(sec.engineSyncOk).toBe(true);

    const first = await registerKosKey(mockSession, "first", "8A42");
    expect(first.ok).toBe(true);
    expect(sent.some((s) => s.cmd === "31 2B C8 2A 74 12 00 00 00")).toBe(true);

    const second = await registerKosKey(mockSession, "additional", "8A42");
    expect(second.ok).toBe(true);
    expect(second.registeredKeyCount).toBe(2);
    expect(sent.some((s) => s.cmd === "31 2C C8 2A 74 12 00 00 00")).toBe(true);

    const fin = await finishKosRegistration(mockSession);
    expect(fin.ok).toBe(true);
    expect(fin.registeredKeyCount).toBe(2);
  });

  it("reports wrong PIN ($8A) with lockout warning", async () => {
    const mockSession = {
      sendUds: vi.fn(async (_proto: string, _tx: string, _rx: string, cmd: string) => {
        if (cmd === "10 92") return { raw: "50 92", parsed: { kind: "positive", payload: [0x92] } };
        return { raw: "71 2B 00 00 8A", parsed: { kind: "positive", payload: [0x2b, 0x00, 0x00, 0x8a] } };
      }),
    } as unknown as ObdBleSession;

    const res = await registerKosKey(mockSession, "first", "1234");
    expect(res.ok).toBe(false);
    expect(res.status?.severity).toBe("lockout");
    expect(res.status?.code).toBe(0x8a);
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  buildCatalogMutRequestHex,
  buildCatalogMutStopRequestHex,
  executeCatalogMutStep,
} from "../mitsubishi-mut-catalog-executor";
import type { Elm327Client } from "../elm327";

describe("buildCatalogMutRequestHex", () => {
  it("builds KWP 30 and 31 frames with local id and req tail", () => {
    expect(
      buildCatalogMutRequestHex({
        udsServiceId: 0x30,
        localId: 0x07,
        reqMsg: "01",
      }),
    ).toBe("300701");
    expect(
      buildCatalogMutRequestHex({
        udsServiceId: 0x31,
        localId: 0x14,
        reqMsg: "0100",
      }),
    ).toBe("31140100");
  });

  it("uses 4-digit hex DID for UDS 0x2F / 0x2E / 0x22 and builds stop frames", () => {
    expect(
      buildCatalogMutRequestHex({
        udsServiceId: 0x2f,
        localId: 0x0149,
        reqMsg: "0300",
      }),
    ).toBe("2f01490300");
    expect(buildCatalogMutStopRequestHex({ udsServiceId: 0x2f, localId: 0x0149 })).toBe("2f014900");
    expect(buildCatalogMutStopRequestHex({ udsServiceId: 0x30, localId: 0x07 })).toBe("300700");
  });

  it("uses upload hex for large 3B calibration payloads", () => {
    expect(
      buildCatalogMutRequestHex(
        { udsServiceId: 0x3b, localId: 0x08, reqMsg: "PLACEHOLDER" },
        "AABBCC",
      ),
    ).toBe("3b08AABBCC");
  });
});

describe("executeCatalogMutStep interactive UDS 0x2F hold", () => {
  it("opens 10 03, sends 2F start, stops cleanly with 2F <did> 00 and closes with 10 01", async () => {
    const sent: string[] = [];
    const elm = {
      setCanHeader: vi.fn(async () => {}),
      sendCommand: vi.fn(async () => "OK"),
      sendPayload: vi.fn(async (hex: string) => {
        sent.push(hex);
        if (hex === "1003") return "50 03";
        if (hex === "2f01490300") return "6F 01 49 03 00";
        if (hex === "2f014900") return "6F 01 49 00";
        if (hex === "1001") return "50 01";
        return "7E 00";
      }),
    } as unknown as Elm327Client;

    let stopNow = false;
    const res = await executeCatalogMutStep(elm, {
      txCanId: "74D",
      rxCanId: "76D",
      preferUds: true,
      step: {
        id: "5150001-act-1",
        itemNo: 1,
        nameEn: "Steering vibration drive",
        nameRu: "Вибрация руля",
        udsServiceId: 0x2f,
        localId: 0x0149,
        reqMsg: "0300",
        actType: 1,
      },
      shouldStop: () => stopNow,
      sleep: async () => {
        stopNow = true;
      },
    });

    expect(res.success).toBe(true);
    expect(sent).toEqual(["1003", "2f01490300", "2f014900", "1001"]);
  });
});
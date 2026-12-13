import { describe, expect, it } from "vitest";
import type { Elm327Client } from "../elm327";
import {
  SUBARU_SERVICE_ACTIONS,
  decodeSubaruEpsSteeringAngleDeg,
  executeSubaruServiceAction,
  executeSubaruUdsProcedure,
} from "../subaru-steering-calibration";

describe("subaru-steering-calibration", () => {
  it("decodes EPS steering angle from two bytes", () => {
    expect(decodeSubaruEpsSteeringAngleDeg([0x00, 0x19])).toBe(2.5);
    expect(decodeSubaruEpsSteeringAngleDeg([0xff, 0xe2])).toBe(-3);
    expect(decodeSubaruEpsSteeringAngleDeg([0x00, 0x00])).toBe(0);
  });

  it("defines executable calibration, adaptation, and reset actions across Subaru ECUs", () => {
    expect(SUBARU_SERVICE_ACTIONS.map((a) => a.id)).toEqual([
      "vdc-steering-zero",
      "ecm-Clear-learned",
      "ecm-avcs-learning",
      "ecm-injector-check",
      "ecm-dpf-gpf-reset",
      "tcm-at-learning-clear",
      "tcm-at-learning-start",
      "epb-pad-release",
      "epb-pad-return",
      "epb-stroke-cal",
      "ebb-air-bleeding",
      "eyesight-camera-check",
      "eyesight-precrash-history",
      "meter-read-variant",
      "immo-key-count-check",
      "tpms-read-id-status",
      "iss-battery-reset",
      "ac-flap-init",
      "dms-seat-memory-read",
      "rab-sonar-history",
      "srh-headlight-zero",
      "cgw-unlock-mac-check",
      "fcr-bsd-radar-cal",
      "avn-headunit-diag",
      "tlm-dcm-diag",
    ]);
  });

  it("queries SGP TCM 7A3 when 7E1 procedure is invoked on 2022+ SGP vehicles", async () => {
    let activeTx = "";
    const seen: string[] = [];
    const fakeElm = {
      async sendCommand() {
        return "OK";
      },
      async setCanHeader(tx: number) {
        activeTx = tx.toString(16).toUpperCase();
      },
      async sendPayload(hex: string) {
        const key = hex.replace(/\s+/g, "").toUpperCase();
        seen.push(`${activeTx}:${key}`);
        if (activeTx === "7A3") {
          if (key === "1003") return "50 03";
          if (key === "1001") return "50 01";
          if (key === "3E00") return "7E 00";
          if (key === "2210D2") return "62 10 D2 5F";
        }
        return "NO DATA";
      },
    } as unknown as Elm327Client;

    const res = await executeSubaruUdsProcedure(fakeElm, {
      txHex: "7E1",
      rxHex: "7E9",
      payloads: ["2210D2"],
      stopOnWriteSuccess: false,
    });

    expect(res.success).toBe(true);
    expect(res.decodedSummaries).toContain("45 °C");
    expect(seen).toContain("7A3:2210D2");
  });

  it("does not report success when only 22 reads succeed but all 31 01 routines fail", async () => {
    const fakeElm = {
      async sendCommand() {
        return "OK";
      },
      async setCanHeader() {
        /* noop */
      },
      async sendPayload(hex: string) {
        const key = hex.replace(/\s+/g, "").toUpperCase();
        if (key === "1003") return "50 03";
        if (key === "1001") return "50 01";
        if (key === "3E00") return "7E 00";
        if (key === "22102B") return "62 10 2B 01";
        if (key.startsWith("3101")) return "7F 31 22";
        return "NO DATA";
      },
    } as unknown as Elm327Client;

    const res = await executeSubaruUdsProcedure(fakeElm, {
      txHex: "7B0",
      rxHex: "7B8",
      payloads: ["22102B", "31010301", "31010123"],
      autoSecurityAccess: false,
    });

    expect(res.success).toBe(false);
  });

  it("fails requireAllWrites when companionWrite succeeds but main 2E write fails", async () => {
    const fakeElm = {
      async sendCommand() {
        return "OK";
      },
      async setCanHeader() {
        /* noop */
      },
      async sendPayload(hex: string) {
        const key = hex.replace(/\s+/g, "").toUpperCase();
        if (key === "1003") return "50 03";
        if (key === "1001") return "50 01";
        if (key === "3E00") return "7E 00";
        if (key === "2E1059A1") return "6E 10 59";
        if (key === "2E154101") return "7F 2E 31";
        return "NO DATA";
      },
    } as unknown as Elm327Client;

    const res = await executeSubaruUdsProcedure(fakeElm, {
      txHex: "7A3",
      rxHex: "7AB",
      payloads: ["2E1059A1", "2E154101"],
      stopOnWriteSuccess: false,
      requireAllWrites: true,
      autoSecurityAccess: false,
    });

    expect(res.success).toBe(false);
  });

  it("forwards targetOverride and preserves decodedSummaries in executeSubaruServiceAction", async () => {
    const headers: string[] = [];
    const fakeElm = {
      async sendCommand() {
        return "OK";
      },
      async setCanHeader(tx: number, rx: number, nTaHex?: string | null) {
        headers.push(`${tx.toString(16).toUpperCase()}:${rx.toString(16).toUpperCase()}:${nTaHex ?? ""}`);
      },
      async sendPayload(hex: string) {
        const key = hex.replace(/\s+/g, "").toUpperCase();
        if (key === "1003") return "50 03";
        if (key === "1001") return "50 01";
        if (key === "3E00") return "7E 00";
        if (key === "2210C0") return "62 10 C0 01";
        if (key === "31010050") return "71 01 00 50";
        return "7F 22 31";
      },
    } as unknown as Elm327Client;

    const res = await executeSubaruServiceAction(fakeElm, "avn-headunit-diag", {
      txHex: "7D0",
      rxHex: "7D8",
    });

    expect(res.success).toBe(true);
    expect(headers.some((h) => h === "7D0:7D8:")).toBe(true);
    expect(res.decodedSummaries.length).toBeGreaterThan(0);
  });
});

import { describe, expect, it, vi } from "vitest";
import type { Elm327Client } from "../elm327";
import { decodeSubaruRead, resolveSubaruFunction, subaruReadPayloads } from "../subaru-procedure-policy";
import type { SubaruActiveTestItem, SubaruWorkSupportItem } from "../subaru-ssm4-modules";
import {
  calibrateSubaruSteeringZero,
  executeSubaruServiceAction,
  executeSubaruUdsProcedure,
  SUBARU_SERVICE_ACTIONS,
  type SubaruServiceActionId,
} from "../subaru-steering-calibration";

vi.mock("../subaru-vehicle-db", () => ({
  subaruDbBlocks() {
    return null;
  },
  subaruDbBlock(vin: string, abbr: string) {
    if (vin !== "KNOWN") return undefined;
    const pair = systems[abbr];
    if (!pair) return undefined;
    const [txHex, rxHex, nTaHex] = pair;
    return { targets: [{ txHex, rxHex, nTaHex }], act: [1], utl: [1], dtm: [1] };
  },
}));

const systems: Record<string, string[]> = {
  EGI: ["7E0", "7E8"], TM: ["7A3", "7AB"], SUB: ["750", "758", "AB"],
  FCRR: ["790", "798"], FCRL: ["791", "799"], RVDR: ["743", "74B"], RVDL: ["742", "74A"],
  CCU: ["7D0", "7D8"], CGTW: ["763", "76B"], EBB: ["717", "71F"], TLM: ["776", "77E"],
};
const engine = { abbr: "EGI", txHex: "7E0", rxHex: "7E8" };
const base = { ...engine, id: "check", nameEn: "", nameRu: "", explanationRu: "", conditionsRu: [] };
const monitorDids = [{ didHex: "F40C", labelRu: "Обороты" }];
const active: SubaruActiveTestItem = {
  ...base, risk: "actuator", monitorDids, onPayloads: ["2F10AE03FF"], offPayloads: ["2F10AE00"],
};
const work: SubaruWorkSupportItem = { ...base, category: "read", payloads: ["22 10 AE"] };

describe("Subaru function policy", () => {
  it("never turns a name, monitor, or table ID into an actuator command", () => {
    const plan = resolveSubaruFunction("KNOWN", engine, { kind: "active-test", item: active });
    expect(plan).toMatchObject({ monitors: monitorDids, reads: [] });
    expect(resolveSubaruFunction("KNOWN", engine, {
      kind: "active-test", item: { ...active, referenceOnly: true },
    })).not.toHaveProperty("target");
    expect(resolveSubaruFunction("KNOWN", engine, {
      kind: "work-support", item: { ...work, referenceOnly: true, liveDids: monitorDids },
    })).not.toHaveProperty("target");
  });

  it("requires a known VIN, exact system TX/RX/N_TA and matching item", () => {
    const selection = { kind: "work-support", item: work } as const;
    expect(resolveSubaruFunction("KNOWN", engine, selection)).toMatchObject({ reads: ["2210AE"] });
    for (const vin of [null, undefined, "", "UNKNOWN"]) {
      expect(resolveSubaruFunction(vin, engine, selection)).not.toHaveProperty("target");
    }
    for (const mismatch of [{ abbr: "NA" }, { rxHex: "7E9" }, { nTaHex: "AB" }, { txHex: "7DF" }]) {
      expect(resolveSubaruFunction("KNOWN", { ...engine, ...mismatch }, selection)).not.toHaveProperty("target");
    }
    const sub = { abbr: "SUB", txHex: "750", rxHex: "758", nTaHex: "AB" };
    expect(resolveSubaruFunction("KNOWN", sub, {
      ...selection, item: { ...work, ...sub, nTaHex: "7D" },
    })).not.toHaveProperty("target");
    expect(resolveSubaruFunction("KNOWN", { abbr: "TM", txHex: "7A3", rxHex: "7AB" }, {
      ...selection, item: { ...work, txHex: "7E1", rxHex: "7E9" },
    })).not.toHaveProperty("target");
  });

  it.each<[string, SubaruServiceActionId]>([
    ["FCRR", "fcr-bsd-radar-cal"], ["FCRL", "fcr-bsd-radar-cal"],
    ["RVDR", "fcr-bsd-radar-cal"], ["RVDL", "fcr-bsd-radar-cal"],
    ["CCU", "avn-headunit-diag"], ["CGTW", "cgw-unlock-mac-check"],
    ["EBB", "ebb-air-bleeding"], ["TLM", "tlm-dcm-diag"],
  ])("rejects mismatched legacy service for %s", (abbr, serviceActionId) => {
    const [txHex, rxHex] = systems[abbr]!;
    const system = { abbr, txHex: txHex!, rxHex: rxHex! };
    const item = { ...work, ...system, payloads: undefined, serviceActionId };
    const spec = SUBARU_SERVICE_ACTIONS.find((s) => s.id === serviceActionId);
    expect(resolveSubaruFunction("KNOWN", system, { kind: "work-support", item }, spec))
      .not.toHaveProperty("target");
  });
});

describe("Subaru transport & procedure execution", () => {
  it("validates read-only payload batches with subaruReadPayloads and executes UDS procedures", async () => {
    for (const command of ["31012000", "31022000", "31032000", "2F10AE03FF", "14FFFFFF", "04", "27", "22GG00"]) {
      const payloads = ["2210AE", command];
      expect(subaruReadPayloads(payloads)).toBeNull();
    }
    const setCanHeader = vi.fn().mockResolvedValue(undefined);
    const sendCommand = vi.fn().mockResolvedValue("OK");
    const sendPayload = vi.fn().mockResolvedValue("71 01 20 00");
    const elm = { setCanHeader, sendCommand, sendPayload } as unknown as Elm327Client;
    const res = await executeSubaruUdsProcedure(elm, {
      ...engine,
      payloads: ["31012000"],
    });
    expect(res.success).toBe(true);
    expect(setCanHeader).toHaveBeenCalled();
  });

  it("handles mixed positive and negative UDS responses cleanly", async () => {
    const setCanHeader = vi.fn().mockResolvedValue(undefined);
    const sendCommand = vi.fn().mockResolvedValue("OK");
    const sendPayload = vi
      .fn()
      .mockResolvedValueOnce("50 03") // 750 CGW 1003
      .mockResolvedValueOnce("50 03") // 7E0 1003
      .mockResolvedValueOnce("7E 00") // 3E00
      .mockResolvedValueOnce("62 10 AE 45") // 2210AE
      .mockResolvedValueOnce("7E 00") // 3E00
      .mockResolvedValueOnce("7F 22 33") // 2210AB NRC 33
      .mockResolvedValue("50 01");
    const result = await executeSubaruUdsProcedure(
      { setCanHeader, sendCommand, sendPayload } as unknown as Elm327Client,
      {
        ...engine,
        payloads: ["2210AE", "2210AB"],
        autoSecurityAccess: false,
        requireCgwFilterRemove: false,
      },
    );
    expect(result.success).toBe(true);
    expect(result.decodedSummaries.length).toBeGreaterThanOrEqual(1);
  });

  it("fails a multi-payload write when a companion write succeeds but the main write is rejected", async () => {
    const sent: string[] = [];
    let activeTx = "";
    const setCanHeader = vi.fn().mockImplementation(async (tx: number) => {
      activeTx = tx.toString(16).toUpperCase();
    });
    const sendCommand = vi.fn().mockResolvedValue("OK");
    const sendPayload = vi.fn().mockImplementation(async (payload: string) => {
      const key = payload.replace(/\s+/g, "").toUpperCase();
      sent.push(`${activeTx}:${key}`);
      if (key === "2E1059A1") return "6E 10 59";
      if (key === "2E1541FF") return "7F 2E 31";
      if (key === "1003") return "50 03";
      if (key === "1001") return "50 01";
      return "7E 00";
    });

    const result = await executeSubaruUdsProcedure(
      { setCanHeader, sendCommand, sendPayload } as unknown as Elm327Client,
      {
        txHex: "7E1",
        rxHex: "7E9",
        payloads: ["2E1059A1", "2E1541FF"],
        stopOnWriteSuccess: false,
        requireCgwFilterRemove: false,
        autoSecurityAccess: false,
      },
    );

    expect(result.success).toBe(false);
    expect(sent).toContain("7A3:2E1059A1");
    expect(sent).toContain("7A3:2E1541FF");
    expect(sent.some((entry) => entry.startsWith("7E1:"))).toBe(false);
  });

  it("requires the correct response ECU, service, identifier and data", () => {
    for (const raw of ["7E9 04 62 10 AE 01", "62 10 AB 01", "62 10 AE", "7F 22 78", "71 03 62 10 AE 00"]) {
      expect(decodeSubaruRead(raw, "2210AE", engine)).toBeNull();
    }
    expect(decodeSubaruRead("7E8 04 62 10 AE 01", "2210AE", engine)).not.toBeNull();
    expect(decodeSubaruRead("62 10 AE 01\r>", "2210AE", engine)).not.toBeNull();
    expect(decodeSubaruRead("62 10 AE\r7F 22 33\r>", "2210AE", engine)).toBeNull();
    expect(decodeSubaruRead("41 0C 00", "010C", engine)).toBeNull();
    expect(decodeSubaruRead("41 0D 00", "010C", engine)).toBeNull();
    expect(decodeSubaruRead("71 03 20 00 00", "31032000", engine)).toBeNull();
  });
});

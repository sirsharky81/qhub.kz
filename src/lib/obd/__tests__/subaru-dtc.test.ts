import { describe, expect, it } from "vitest";
import { ObdBleSession, type ModuleDtcTarget } from "../obd-session";
import { lookupSubaruDtc, parseSubaruDtcRead } from "../subaru-dtc";
import { clearAndVerifySubaruTarget } from "../subaru-scan";
import { getSubaruBlockScanStatus, getSubaruScanTargets } from "../subaru-ssm4-modules";
import { formatUdsPayload, parseUdsDtcs1902 } from "../uds";

const target: ModuleDtcTarget = {
  tx: 0x7e0, rx: 0x7e8, title: "Test", dtcDbIds: [12111], safetyCritical: false, canSafeClear: true,
};

function offline(replies: Record<string, string[]>) {
  const session = new ObdBleSession();
  const sent: string[] = [];
  Object.assign(session, {
    phase: "adapter",
    elm: {
      useUdsProfile: async () => {},
      setCanHeader: async () => {},
      sendCommand: async () => "OK",
      sendPayload: async (command: string) => {
        sent.push(command);
        return replies[command]?.shift() ?? "NO DATA";
      },
    },
  });
  return { session, sent };
}

describe("SSM4 module DTCs", () => {
  it("looks up only linked databases, with exact failure types before base codes", () => {
    expect(lookupSubaruDtc([12000], "P000A", 0x01)).toContain("распределительного вала");
    expect(lookupSubaruDtc([12111], "P000A", 0x01)).toBeUndefined();
    expect(lookupSubaruDtc([12111], "P0D38", 0x14, "en")).toContain("Short to Ground or Open");
    expect(lookupSubaruDtc([12111], "P0D38", 0x15)).toBeUndefined();
    expect(lookupSubaruDtc([12111], "P0D38")).toBeUndefined();
    expect(lookupSubaruDtc([12111], "P0D5C", 0)).toBeTruthy();
    expect(lookupSubaruDtc([12111], "P0D5C", 1)).toBeUndefined();
    expect(lookupSubaruDtc([12000], "U3F00")).toBeUndefined();
    expect(lookupSubaruDtc([12041], "11")).toBeTruthy();
    expect(lookupSubaruDtc([12041], "P0080")).toBeUndefined();
  });

  it("retains the third byte and rejects partial records as a whole", () => {
    const payload = [2, 255, 0x0d, 0x38, 0x12, 1];
    expect(parseUdsDtcs1902(payload)[0]).toMatchObject({ code: "P0D38", failureType: 0x12 });
    expect(parseUdsDtcs1902([...payload, 0x01])).toEqual([]);
    expect(formatUdsPayload([2, 255, 1], 0x19)).toContain("Неполный");
  });

  it.each([
    "00B\r0:5902FF0D3812\r1:010D381428AAAA\r>",
    "7E8 10 0B 59 02 FF 0D 38 12\r7E8 21 01 0D 38 14 28 00 00",
    "100B5902FF0D3812\r21010D3814280000",
    "1902FF\r7F 19 78\r5902FF0D3812010D381428",
  ])("keeps two failure types and their separate labels: %s", (raw) => {
    const read = parseSubaruDtcRead(raw, target);
    expect(read.dtcReadStatus).toBe("ok");
    expect(read.dtcs).toMatchObject([
      { code: "P0D38-12", failureType: 0x12, active: true, description: expect.stringContaining("вспомогательную") },
      { code: "P0D38-14", failureType: 0x14, active: false, description: expect.stringContaining("на массу") },
    ]);
  });

  it.each([
    "59", "59 02", "59 0A FF", "59 02 FF 01", "59 02 FF 01 71 00 01 A",
    "59 02 FF 01 71 00 01 A8 02", "59 02 FF\rBUFFER FULL", "07 59 02 FF",
    "00B\r0:5902FF017100\r1:01", "00B\r0:5902FF017100\r2:010D381401",
    "7E8 10 0B 59 02 FF 01 71 00\r7E8 22 01 0D 38 14 01 00 00",
    "7E8 10 0B 59 02 FF 01 71 00\r7E9 21 01 0D 38 14 01 00 00",
    "7F 19 78", "7F 19", "62 F1 59 02 FF",
  ])("does not report a clean scan or partial codes: %s", (raw) => {
    expect(parseSubaruDtcRead(raw, target)).toMatchObject({ dtcReadStatus: "incomplete", dtcs: [] });
  });

  it.each(["43", "43 01 71", "43 02 01 71", "43 00 01 71", "43 01 00 00"])(
    "rejects incomplete or inconsistent CAN Mode 03 counts: %s", (raw) => {
      expect(parseSubaruDtcRead(raw, target, 3)).toMatchObject({ dtcReadStatus: "incomplete", dtcs: [] });
    },
  );
});

describe("Subaru session DTC results", () => {
  const wilderness = getSubaruScanTargets({ vin: "4S4BTGUD2R3123456" });

  it("reads, clears and verifies a 2024 Wilderness module without a 2024 XML profile", async () => {
    const block = wilderness.find((t) => t.key === "7C4")!;
    const { session, sent } = offline({ "1902AF": ["59 02 FF 94 A1 00 09", "59 02 FF"], "14FFFFFF": ["54"] });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [block], "subaru");
    expect(getSubaruBlockScanStatus(report)).toBe("current");
    const result = await clearAndVerifySubaruTarget(session, block, report, () => false);
    expect(getSubaruBlockScanStatus(result ?? undefined)).toBe("no_dtc");
    expect(sent.filter((cmd) => ["1902AF", "14FFFFFF", "04"].includes(cmd)))
      .toEqual(["1902AF", "14FFFFFF", "1902AF"]);
  });

  it.each(["7E0", "7E1"])("uses only the stored-code service for an OBD-only response from %s", async (key) => {
    const block = wilderness.find((t) => t.key === key)!;
    const { session, sent } = offline({ "03": ["43 01 01 71", "43 00"], "04": ["44"] });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [block], "subaru");
    expect(report).toMatchObject({ dtcReadService: 0x03, dtcs: [{ code: "P0171" }] });
    const result = await clearAndVerifySubaruTarget(session, block, report, () => false);
    expect(getSubaruBlockScanStatus(result ?? undefined)).toBe("no_stored");
    expect(sent.filter((cmd) => ["1902AF", "14FFFFFF", "03", "04"].includes(cmd)))
      .toEqual(["1902AF", "03", "04", "03"]);
  });

  it.each([
    ["NO DATA", "no_response"], ["59 02 FF", "ok"], ["7F 19 11", "unsupported"],
    ["7F 19 22", "refused"], ["7F 19 78", "incomplete"], ["59 02 FF 01", "incomplete"],
  ])("reports %s as %s", async (raw, dtcReadStatus) => {
    const { session, sent } = offline({ "1902AF": [raw], "03": raw === "NO DATA" ? [] : ["43 00"] });
    const reports = await session.scanAllModuleDtcs("6", undefined, undefined, [target], "subaru");
    expect(reports[0]).toMatchObject({ dtcReadStatus, dtcs: [], responded: raw !== "NO DATA" });
    expect(sent).not.toContain("07");
    if (dtcReadStatus === "incomplete") expect(sent).not.toContain("03");
    if (raw === "7F 19 78") expect(sent).not.toContain("1003");
  });

  it("preserves the NRC and closes the extended session on a silent retry", async () => {
    const { session, sent } = offline({ "1902AF": ["7F 19 22"], "1003": ["50 03"] });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [target], "subaru");
    expect(report).toMatchObject({ dtcReadStatus: "refused", responded: true });
    expect(sent).toContain("1001");
  });

  it("decodes the target-specific dictionary after a successful retry", async () => {
    const { session, sent } = offline({ "1902AF": ["7F 19 7E", "5902FF0D381401"], "1003": ["50 03"] });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [target], "subaru");
    expect(report?.dtcs[0]).toMatchObject({ code: "P0D38-14", description: expect.stringContaining("на массу") });
    expect(sent).not.toContain("03");
  });

  it("uses a complete stored-code fallback without claiming it is current", async () => {
    const { session } = offline({ "03": ["43 01 01 71"] });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [target], "subaru");
    expect(report).toMatchObject({ dtcReadStatus: "ok", dtcs: [{ code: "P0171", active: false }] });
  });

  it("does not report a clean module from an empty emissions list alone", async () => {
    const { session } = offline({ "03": ["43 00"] });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [target], "subaru");
    expect(report?.dtcReadStatus).toBe("incomplete");
  });

  it("does not clear emissions readiness separately before Subaru UDS clear", async () => {
    const { session, sent } = offline({ "14FFFFFF": ["54"] });
    await session.clearModuleDtcsSafe("6", "7E0", "7E8", undefined, "subaru");
    expect(sent).toEqual(["1003", "14FFFFFF", "1001"]);
  });

  it("respects a catalog target disabling the emissions fallback", async () => {
    const { session, sent } = offline({ "03": ["43 00"] });
    const [report] = await session.scanAllModuleDtcs(
      "6", undefined, undefined, [{ ...target, mode03Fallback: false }], "subaru",
    );
    expect(report?.dtcReadStatus).toBe("no_response");
    expect(sent).toEqual(["1902AF"]);
  });

  it("never enters or closes a KWP session for Subaru clear", async () => {
    const { session, sent } = offline({ "14FFFFFF": ["7F 14 22"] });
    await expect(session.clearModuleDtcsSafe("6", "783", "78B", null, "subaru")).rejects.toThrow("7F 14");
    expect(sent).toEqual(["1003", "14FFFFFF", "1001"]);
  });

  it("retains the existing Mitsubishi clear fallback", async () => {
    const { session, sent } = offline({ "14FFFFFF": ["7F 14 22"], "14FF00": ["54"] });
    await expect(session.clearModuleDtcsSafe("6", "620", "504")).resolves.toContain("KWP");
    expect(sent).toContain("1081");
  });

  it("handles extended-addressing multi-frame DTCs, 7F 19 78 retry, and skips 22F197/22F18E during Subaru scan", async () => {
    // 750:XX extended ISO-TP multi-frame (10 hex chars in frame 0, 12 hex chars in frame 1)
    const extRead = parseSubaruDtcRead("00B\r0:5902FF0D38\r1:12010D381428", target);
    expect(extRead.dtcReadStatus).toBe("ok");
    expect(extRead.dtcs).toHaveLength(2);

    // 59 02 00 availability mask with 0 DTCs and null-padded 00 00 00 00 slots
    expect(parseSubaruDtcRead("59 02 00", target).dtcReadStatus).toBe("ok");
    expect(parseSubaruDtcRead("59 02 FF 00 00 00 00", target)).toMatchObject({ dtcReadStatus: "ok", dtcs: [] });

    // 7F 19 78\rNO DATA followed by delayed positive response on retry, without 22F197/22F18E bleed
    const { session, sent } = offline({
      "1902AF": ["7F 19 78\rNO DATA", "59 02 FF 0D 38 12 01"],
    });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [target], "subaru");
    expect(report).toMatchObject({ dtcReadStatus: "ok", dtcs: [{ code: "P0D38-12", active: true }] });
    expect(sent).not.toContain("22F197");
    expect(sent).not.toContain("22F18E");
  });

  it("opens 10 03 and retries 19 02 AF / 19 02 09 on SGP powertrain 7A2/7A3 when default session is silent", async () => {
    const egi7a2 = wilderness.find((t) => t.key === "7A2")!;
    const { session, sent } = offline({
      "1902AF": ["NO DATA", "7F 19 12"],
      "1003": ["50 03"],
      "190209": ["59 02 FF"],
    });
    const [report] = await session.scanAllModuleDtcs("6", undefined, undefined, [egi7a2], "subaru");
    expect(report).toMatchObject({ dtcReadStatus: "ok", responded: true, dtcs: [] });
    expect(sent).toContain("1003");
    expect(sent).toContain("190209");
    expect(sent).toContain("1001");

    // Header-prefixed indexed length (even length 7AA00B)
    const hdrMulti = parseSubaruDtcRead("7AA 00B\r7AA 0:5902FF0D3812\r7AA 1:010D381428AAAA\r>", {
      rx: 0x7aa,
      dtcDbIds: [12111],
    });
    expect(hdrMulti.dtcReadStatus).toBe("ok");
    expect(hdrMulti.dtcs).toHaveLength(2);
  });
});

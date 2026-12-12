import { describe, expect, it, vi } from "vitest";
import type { ModuleDtcReport } from "../obd-session";
import { clearAndVerifySubaruTarget, reportsByTarget, subaruScanCsv } from "../subaru-scan";
import {
  canClearSubaruReport, decodeSubaruVinInfo, getAllSubaruBlockProfiles, SUBARU_ALL_DTC_TARGETS,
  getSubaruBlockScanStatus, getSubaruScanTargets, isSubaruTxSafeToClear,
  pickSubaruSystemReport, subaruTargetReportKey, validSubaruVinChecksum,
} from "../subaru-ssm4-modules";
import data from "../subaru-vehicle-db.generated.json";
import { subaruDbBlocks } from "../subaru-vehicle-db";

const vin = "4S4BTANC6N3123456";
const targets = getSubaruScanTargets({ vin });
const profiles = getAllSubaruBlockProfiles({ vin });
const fault: ModuleDtcReport = {
  txHex: "7A2", rxHex: "7AA", title: "Engine", canSafeClear: true, safetyCritical: false,
  responded: true, dtcReadStatus: "ok", rawStatus: "", systemName: null, partNumber: null,
  dtcs: [{ code: "P0102-11", description: "MAF", statusByte: 1, active: true }],
};
const engine = targets.find((t) => t.key === "7A2")!;

describe("Subaru VIN → menus → scan → verification", () => {
  it("uses only physical targets and menus of each imported VIN row", () => {
    for (const key of Object.keys(data.lookup)) {
      const context = { vin: `${key.slice(1).padEnd(8, "A")}1${key[0]}3123456` };
      const blocks = subaruDbBlocks(context.vin)!;
      const menu = getAllSubaruBlockProfiles(context);
      const scan = getSubaruScanTargets(context);
      expect(menu.map((p) => p.system.abbr)).toEqual(blocks.map((b) => b.abbr));
      const linked = blocks.filter((b) => b.dtc.length).flatMap((b) => b.targets)
        .map((t) => subaruTargetReportKey(t.txHex, t.nTaHex));
      expect(scan.map((t) => t.key)).toEqual([...new Set(linked)]);
      expect(scan.some((t) => t.key === "750")).toBe(false);
      for (const p of menu) {
        const unique = (items: readonly { id: string }[]) => new Set(items.map((i) => i.id)).size;
        expect(unique(p.signals), `${key}:${p.system.abbr}`).toBe(p.signals.length);
        expect(unique(p.customizeItems)).toBe(p.customizeItems.length);
        expect(p.activeTests.every((a) => !a.onPayloads && !a.offPayloads)).toBe(true);
        expect(p.workSupport.every((w) => !w.serviceActionId &&
          (!w.payloads || w.payloads.every((s) => s === "22F190")))).toBe(true);
      }
    }
  });

  it("uses independent DTM, DTC, ACT, UTL and CTM tables and excludes transferred coding", () => {
    const get = (abbr: string) => profiles.find((p) => p.system.abbr === abbr)!;
    const wilderness24 = getAllSubaruBlockProfiles({ vin: "4S4BTGUD2R3123456" });
    expect(targets.find((t) => t.abbr === "CCU")?.dtcDbIds).toEqual([12610]);
    expect(wilderness24.find((p) => p.system.abbr === "MC")?.signals.length).toBeGreaterThan(100);
    expect(wilderness24.find((p) => p.system.abbr === "MC")?.workSupport.some((w) => /selection of parameter|confirm on parameter/i.test(w.nameEn))).toBe(false);
    expect(get("EGI").activeTests.length).toBeGreaterThan(50);
    expect(get("EGI").workSupport.some((w) => w.nameEn === "Entry VIN" && !w.referenceOnly)).toBe(true);
    expect(get("RAB").tabs).not.toContain("active-test");
    expect(get("MET").workSupport).toEqual([]);
    expect(get("ES").workSupport.some((w) => /selection of parameter|confirm on parameter/i.test(w.nameEn))).toBe(false);
    expect(get("ES").customizeItems.some((c) => c.didHex.startsWith("35"))).toBe(false);
    expect(get("AC").customizeItems.length).toBeGreaterThan(0);
    expect(get("BIU").customizeItems.length).toBeGreaterThan(10);
  });

  it("keeps unidentified, ambiguous and invalid-checksum targets read-only", () => {
    expect(validSubaruVinChecksum(vin)).toBe(true);
    expect(validSubaruVinChecksum("1M8GDM9AXKP042788")).toBe(true);
    expect(decodeSubaruVinInfo("JF2ZZ0000N0000000")?.vehicle).toBeNull();
    for (const value of [null, "4S4BTANC1N3123456", "JF2ZZABC6RH123456", "4S4BTGUD0R3123456"]) {
      expect(getSubaruScanTargets({ vin: value }).some((t) => t.canSafeClear)).toBe(false);
    }
    expect(getSubaruScanTargets({ vin: "JF1VA1A1XM9123456" }).find((t) => t.key === "7E0")?.canSafeClear).toBe(false);
    expect(isSubaruTxSafeToClear("750")).toBe(false);
    expect(isSubaruTxSafeToClear("7DF")).toBe(false);
    expect(isSubaruTxSafeToClear("750", "FF")).toBe(false);
  });

  it.each(["4S4BTGUD6P3123456", "4S4BTGUD2R3123456", "4S4BTGUD5S3123456", "JF2SLABC5SH123456"])(
    "resolves exact 23MY–25MY SSM4 profiles and enables DTC clear: %s", (value) => {
      expect(subaruDbBlocks(value)?.length).toBeGreaterThan(30);
      const scan = getSubaruScanTargets({ vin: value });
      const target = scan.find((t) => t.key === fault.txHex)!;
      expect(target.dtcDbIds).toEqual([12002]);
      expect(canClearSubaruReport(fault, target)).toBe(true);
      expect(canClearSubaruReport({ ...fault, dtcReadStatus: "refused" }, target)).toBe(false);
      expect(canClearSubaruReport(fault, scan.find((t) => t.key === "7E0"))).toBe(false);
      expect(scan.find((t) => t.key === "785")?.dtcDbIds).toEqual([12645]);
      expect(scan.find((t) => t.key === "750:90")?.canSafeClear).toBe(true);
    },
  );

  it.each(["4S4BTGUDXL3123454", "4S4BTGUD3T3123456", "JF2SKABCXLH123456", "JF2SLABC3TH123456"])(
    "retains standard DTC read/clear on a recognized Subaru outside the XML years: %s", (value) => {
      expect(subaruDbBlocks(value)).toBeNull();
      const scan = getSubaruScanTargets({ vin: value });
      const target = scan.find((t) => t.key === fault.txHex)!;
      expect(target.dtcDbIds).toBeUndefined();
      expect(canClearSubaruReport(fault, target)).toBe(true);
      expect(canClearSubaruReport({ ...fault, dtcReadStatus: "refused" }, target)).toBe(false);
      expect(canClearSubaruReport(fault, scan.find((t) => t.key === "7E0"))).toBe(false);
      expect(scan.find((t) => t.key === "751")?.canSafeClear).toBe(false);
      expect(scan.find((t) => t.key === "750:90")?.canSafeClear).toBe(true);
      for (const previous of SUBARU_ALL_DTC_TARGETS) {
        if (previous.tx === 0x750) continue; // extended endpoints only
        expect(scan.some((t) => t.tx === previous.tx && t.rx === previous.rx), previous.abbr).toBe(true);
      }
    },
  );

  it("allows a manually selected Subaru without inventing a VIN profile", () => {
    const scan = getSubaruScanTargets({ vehicleId: "bt-outback-sgp" });
    expect(canClearSubaruReport(fault, scan.find((t) => t.key === "7A2"))).toBe(true);
    expect(getSubaruScanTargets({ vehicleId: "unknown" }).some((t) => t.canSafeClear)).toBe(false);
  });

  it("resolves the 21MY WRX display and does not route the vacuum pump to the other engine address", () => {
    const context = { vin: "JF1VA1A1XM9123456" };
    const menu = getAllSubaruBlockProfiles(context);
    expect(menu.find((p) => p.system.abbr === "CCU")?.signals.length).toBeGreaterThan(0);
    expect(menu.find((p) => p.system.abbr === "SMTC")?.signals.length).toBeGreaterThan(0);
    const pump = menu.find((p) => p.system.abbr === "BVP")!.system;
    expect(pickSubaruSystemReport(pump, reportsByTarget([fault]), context)).toBeUndefined();
    expect(getSubaruScanTargets(context).find((t) => t.key === "7E0")?.systemIds)
      .toEqual(["sys-egi", "sys-bvp"]);
  });

  it("never merges gateway nodes, drops failure types, or marks refused reads clean", () => {
    const driver = { ...fault, txHex: "750", rxHex: "758", nTaHex: "90" };
    const passenger = { ...driver, nTaHex: "91", dtcs: [], dtcReadStatus: "refused" as const };
    const reports = reportsByTarget([driver, passenger]);
    const pwd = profiles.find((p) => p.system.abbr === "PWD")!;
    expect(pickSubaruSystemReport(pwd.system, reports, { vin })).toBe(driver);
    expect(canClearSubaruReport(driver, targets.find((t) => t.key === "750:91"))).toBe(false);
    expect(getSubaruBlockScanStatus(passenger)).toBe("refused");
    expect(getSubaruBlockScanStatus({ ...passenger, dtcReadStatus: undefined })).toBe("incomplete");
    const csv = subaruScanCsv(vin, targets, reports);
    expect(csv).toMatch(/750:90.*P0102-11/);
    expect(csv).toMatch(/750:91.*refused/);
  });

  it("clears only the confirmed endpoint once and verifies on that very endpoint", async () => {
    const session = {
      clearModuleDtcsSafe: vi.fn().mockResolvedValue("OK"),
      scanAllModuleDtcs: vi.fn().mockResolvedValue([{ ...fault, dtcs: [] }]),
    };
    const stopped = () => false;
    for (const invalid of [
      { ...fault, rxHex: "7E8" }, { ...fault, dtcs: [] },
      { ...fault, dtcReadStatus: "incomplete" as const }, { ...fault, canSafeClear: false },
    ]) {
      expect(await clearAndVerifySubaruTarget(session, engine, invalid, stopped)).toBeNull();
    }
    const result = await clearAndVerifySubaruTarget(session, engine, fault, stopped);
    expect(session.clearModuleDtcsSafe).toHaveBeenCalledTimes(1);
    expect(session.clearModuleDtcsSafe).toHaveBeenCalledWith("6", "7A2", "7AA", undefined, "subaru", 0x19);
    expect(session.scanAllModuleDtcs).toHaveBeenCalledWith("6", undefined, stopped, [engine], "subaru");
    expect(getSubaruBlockScanStatus(result ?? undefined)).toBe("no_dtc");
    session.scanAllModuleDtcs.mockResolvedValue([{ ...fault, txHex: "7E0", dtcs: [] }]);
    expect(await clearAndVerifySubaruTarget(session, engine, fault, stopped)).toBeNull();
  });
});

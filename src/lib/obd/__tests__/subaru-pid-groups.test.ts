import { describe, expect, it } from "vitest";
import { parseGroup } from "../../../../scripts/import-subaru-open.mjs";
import { subaruPidGroups } from "../subaru-pid-groups";
import { SSM4_FULL_SYSTEMS } from "../subaru-ssm4-catalog";
import { getSubaruBlockProfile } from "../subaru-ssm4-modules";

function sample(reference: string) {
  const header = Buffer.alloc(70);
  header.writeUInt32LE(56, 6);
  header.writeUInt16LE(1, 68);
  const strings = ["Температура", reference, "°C"].flatMap((s) => {
    const bytes = Buffer.from(s, "utf16le");
    return [Buffer.from([bytes.length, 0]), bytes];
  });
  const tail = Buffer.alloc(34);
  tail.writeUInt16LE(1234);
  tail[24] = 4;
  const data = Buffer.concat([header, ...strings, tail]);
  data.writeUInt32LE(data.length - 6);
  return data;
}

describe("SSM4 list import", () => {
  it("keeps the address width, unit and item number, even without a DID", () => {
    expect(parseGroup(sample("$05"))?.items[0]).toMatchObject({ address: "05", itemId: 1234, unit: "°C" });
    expect(parseGroup(sample("$F405:ECT"))?.items[0].address).toBe("F405");
    expect(parseGroup(sample(""))?.items[0].address).toBeNull();
  });

  it("rejects malformed lengths, wrong counts and partial records", () => {
    const data = sample("$10D2");
    expect(parseGroup(data.subarray(0, -2))).toBeNull();
    data.writeUInt16LE(2, 68);
    expect(parseGroup(data)).toBeNull();
    data.writeUInt16LE(1, 68);
    data.writeUInt16LE(255, 70);
    expect(parseGroup(data)).toBeNull();
  });
});

const outback = "4S4BTANC1N3123456";
const wilderness = "4S4BTGUD2R3123456";
function profile(abbr: string, vin: string) {
  const system = SSM4_FULL_SYSTEMS.find((s) => s.abbr === abbr)!;
  return getSubaruBlockProfile(system, { vin });
}

describe("SSM4 monitor filters", () => {
  it("selects existing parameters in list order, keeping distinct packed fields", () => {
    const { system, signals } = profile("TM", outback);
    const groups = subaruPidGroups(system, signals, outback);
    const tm = groups.find((g) => g.id === "ssm4:TM")!;
    expect(tm.signals[0]).toMatchObject({ addressOrDid: "F401", bitIndex: 7 });
    expect(tm.signals[1]).toMatchObject({ addressOrDid: "F401", bitMask: 127 });
    expect(tm.signals.some((s) => s.addressOrDid === "10D2")).toBe(true);
    const wrong = { ...tm.signals[0], id: "other", bitIndex: 6 };
    const filtered = subaruPidGroups(system, [wrong, ...tm.signals.slice(1)], outback);
    expect(filtered.flatMap((g) => g.signals)).not.toContain(wrong);
  });

  it("does not apply transmission lists to another ECU or invent absent fields", () => {
    const { system, signals } = profile("EGI", outback);
    const groups = subaruPidGroups(system, signals, outback);
    expect(groups.some((g) => g.id === "ssm4:InspectionResultsIdlingData")).toBe(true);
    expect(groups.some((g) => g.id === "ssm4:TM")).toBe(false);
    expect(subaruPidGroups(system, profile("TM", outback).signals, outback)).toEqual([]);
    expect(subaruPidGroups(system, [], outback)).toEqual([]);
  });

  it.each([outback, wilderness])("is a strict view over the existing signal set for %s", (vin) => {
    const { system, signals } = profile("TM", vin);
    const groups = subaruPidGroups(system, signals, vin);
    expect(groups.some((g) => g.id === "ssm4:TM")).toBe(true);
    for (const group of groups) {
      expect(group.signals.length).toBeGreaterThan(1);
      expect(group.signals.every((s) => signals.includes(s))).toBe(true);
      expect(new Set(group.signals).size).toBe(group.signals.length);
    }
  });
});

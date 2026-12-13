import { describe, expect, it } from "vitest";
import { subaruDbBlock, subaruDbBlocks } from "../subaru-vehicle-db";

const outback = "4S4BTANC1N3123456";
const outback24 = "4S4BTGUD2R3123456";
const vin = (prefix: string, year = "N") => `${prefix.padEnd(8, "A")}1${year}3123456`;

describe("NA SSM4 vehicle database", () => {
  it("preserves ordered ECU alternatives and each database's own prefixes", () => {
    expect(subaruDbBlocks(outback)).toHaveLength(37);
    expect(subaruDbBlocks(outback24)).toHaveLength(38);
    expect(subaruDbBlocks(vin("4S3BW"))).toBe(subaruDbBlocks(outback));
    expect(subaruDbBlocks(vin("4S3BW", "R"))).toBe(subaruDbBlocks(outback24));
    expect(subaruDbBlock(outback.toLowerCase(), "egi")?.targets).toEqual([
      { txHex: "7A2", rxHex: "7AA" },
      { txHex: "7E0", rxHex: "7E8" },
    ]);
    expect(subaruDbBlock(outback, "TPM")?.dtm).toEqual([12073, 12071]);
    expect(subaruDbBlock(outback, "MET")?.act).toEqual([12445, 12440]);
    expect(subaruDbBlock(outback, "CCU")).toMatchObject({ dtm: [12535], dtc: [12610] });
    expect(subaruDbBlock(outback, "SAS")?.dtm).toEqual([]);
    expect(subaruDbBlock(outback, "IMMB")?.targets).toEqual([
      { txHex: "750", rxHex: "769", nTaHex: "C1" },
    ]);
    expect(subaruDbBlock(outback, "MC")).toBeUndefined();
    expect(subaruDbBlock(outback24, "MC")?.targets).toEqual([
      { txHex: "785", rxHex: "78D" },
    ]);
    expect(subaruDbBlock(outback, "MFD")).toBeUndefined();
  });

  it("keeps unified keyless, split keyless and coexisting displays distinct", () => {
    const sk21 = vin("JF2SK", "M");
    const sk22 = vin("JF2SK");
    const sl25 = vin("JF2SL", "S");
    expect(subaruDbBlock(sk21, "SMTC")?.targets[0].txHex).toBe("751");
    expect(subaruDbBlock(sk21, "SMTP")).toBeUndefined();
    expect(subaruDbBlock(sk22, "SMTC")?.targets[0].txHex).toBe("7B4");
    expect(subaruDbBlock(sk22, "SMTP")?.targets[0].txHex).toBe("7C1");
    expect(subaruDbBlock(sk22, "CCU")?.dtm).toEqual([12535]);
    expect(subaruDbBlock(sk22, "MFD")?.dtm).toEqual([12450]);
    expect(subaruDbBlock(sl25, "MC")?.targets[0].txHex).toBe("785");
    expect(subaruDbBlock(sl25, "PRG")?.targets[0]).toEqual({ txHex: "757", rxHex: "75F" });
    expect(subaruDbBlock(vin("JF1VA", "M"), "CCU")?.dtm).toEqual([12450]);
    expect(subaruDbBlock(vin("JF1VA", "M"), "EGI")?.dtm).toEqual([12002]);
    expect(subaruDbBlock(vin("JF1VB"), "PRG")?.targets).toEqual([
      { txHex: "750", rxHex: "758", nTaHex: "7D" },
      { txHex: "757", rxHex: "75F" },
    ]);
    expect(subaruDbBlock(vin("JF1ZD"), "TPM")?.targets[0].nTaHex).toBe("2A");
    expect(subaruDbBlock(vin("4S4WM"), "PRG")?.targets[0].nTaHex).toBe("7D");
  });

  it.each(["M", "N", "P"])("uses the exact sixth-character code for GT/GK in %s", (year) => {
    const hybrid = vin("JF2GTD", year);
    expect(subaruDbBlock(hybrid, "HPCM")?.dtm).toEqual([12108]);
    expect(subaruDbBlock(hybrid, "TM")).toBeUndefined();
    for (const prefix of ["4S3GKA", "4S3GTA", "JF2GTA"]) {
      expect(subaruDbBlock(vin(prefix, year), "HPCM")).toBeUndefined();
      expect(subaruDbBlock(vin(prefix, year), "TM")?.dtm).toEqual([12022]);
    }
  });

  it("resolves 2024 GU Crosstrek / Impreza with explicit WMI and sixth character", () => {
    for (const prefix of ["4S3GUA", "4S4GUA", "JF1GUA", "JF2GUA"]) {
      const gu = vin(prefix, "R");
      expect(subaruDbBlock(gu, "MC")?.targets[0].txHex).toBe("785");
      expect(subaruDbBlock(gu, "ALW")?.targets).toEqual([
        { txHex: "750", rxHex: "758", nTaHex: "B0" },
        { txHex: "755", rxHex: "75D" },
      ]);
    }
  });

  it("does not infer a profile from a partial, malformed or unsupported VIN", () => {
    for (const value of [
      undefined, null, "", outback.slice(0, 16), outback + "9", outback.replace("ANC", "AIQ"),
      vin("4S4BT", "T"), vin("JF1ZD", "M"), vin("JF1VA"),
      vin("JF1VB", "M"), vin("JF2GTH"), vin("JF2SL", "R"), vin("4S4BS"), vin("JH4BT"),
      vin("JF2SZ"), vin("4S4WX"),
    ]) {
      expect(subaruDbBlocks(value)).toBeNull();
      expect(subaruDbBlock(value, "EGI")).toBeUndefined();
    }
  });

  it("resolves model + modelYear profiles up to 2025 MY and EU/15-20MY profiles", () => {
    expect(subaruDbBlocks(null, { vehicleId: "bt-outback-sgp", modelYear: 2022 })).toHaveLength(37);
    expect(subaruDbBlocks(null, { vehicleId: "bt-outback-sgp", modelYear: 2024 })).toHaveLength(38);
    expect(subaruDbBlocks(null, { vehicleId: "bt-outback-sgp", modelYear: 2025 })).toHaveLength(38);
    expect(subaruDbBlock(null, "MC", { vehicleId: "bt-outback-sgp", modelYear: 2025 })?.targets[0]?.txHex).toBe("785");
    // EU 2024 Outback (JF1BT) now resolves its own 40-block EU SSM4 profile
    expect(subaruDbBlocks(vin("JF1BT", "R"), { vehicleId: "bt-outback-sgp", modelYear: 2024 })).toHaveLength(40);
    // NA 2020 Outback (4S4BT L) and 2018 Outback (4S4BS J) now resolve directly from NA SSM4 XML
    expect(subaruDbBlocks(vin("4S4BT", "L"))).toHaveLength(37);
    expect(subaruDbBlocks(vin("4S4BS", "J"))?.length).toBeGreaterThanOrEqual(20);
  });
});

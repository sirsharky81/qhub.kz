import { describe, expect, it } from "vitest";
import {
  decodeSubaruEyesightDidByte,
  getEyesightDidSpecList,
} from "../subaru-eyesight-did-dictionary";

describe("subaru-eyesight-did-dictionary", () => {
  it("decodes market bytes for 3502 and 3094", () => {
    expect(decodeSubaruEyesightDidByte("3502", "20")).toContain("США");
    expect(decodeSubaruEyesightDidByte("3502", "30")).toContain("Канада");
    expect(decodeSubaruEyesightDidByte("3094", "02")).toContain("США");
    expect(decodeSubaruEyesightDidByte("3094", "03")).toContain("Канада");
    expect(decodeSubaruEyesightDidByte("3501", "A5")).toBe("0xA5");
  });

  it("lists BTAEYR8 35xx DIDs with Y-Yw values including US and Canada on 3502", () => {
    const specs = getEyesightDidSpecList({
      schema: "35xx",
      appliedModel: "BTAEYR8",
      liveDidMap: { "3502": "20", "3501": "A5" },
    });
    expect(specs).toHaveLength(16);
    expect(specs[0]?.meta.did).toBe("3501");
    const market = specs.find((s) => s.meta.did === "3502");
    expect(market?.options.map((v) => v.hex)).toEqual(["20", "30"]);
    expect(market?.options.find((v) => v.hex === "20")?.exampleOptions).toEqual(
      expect.arrayContaining(["U45D", "U4TD", "U45J"]),
    );
    expect(market?.options.find((v) => v.hex === "30")?.exampleOptions).toEqual(
      expect.arrayContaining(["C0QF"]),
    );
    const grade = specs.find((s) => s.meta.did === "3504");
    expect(grade?.options.map((v) => v.hex)).toEqual(expect.arrayContaining(["C6", "C7"]));
  });

  it("lists BTACYR8 legacy 309x market bytes and keeps a live byte missing from Y-Yw", () => {
    const specs = getEyesightDidSpecList({
      schema: "309x",
      appliedModel: "BTACYR8",
      liveDidMap: { "3094": "02", "309D": "FF" },
    });
    expect(specs).toHaveLength(13);
    const market = specs.find((s) => s.meta.did === "3094");
    expect(market?.options.map((v) => v.hex)).toEqual(["02", "03"]);
    const others = specs.find((s) => s.meta.did === "309D");
    expect(others?.options.map((v) => v.hex)).toEqual(expect.arrayContaining(["00", "08", "FF"]));
  });

  it("does not mix 35xx catalog bytes into a 309x read", () => {
    const specs = getEyesightDidSpecList({
      schema: "309x",
      appliedModel: "BTAEYR8",
      liveDidMap: { "3094": "03" },
    });
    const market = specs.find((s) => s.meta.did === "3094");
    expect(market?.options.map((v) => v.hex)).toEqual(["03"]);
  });
});

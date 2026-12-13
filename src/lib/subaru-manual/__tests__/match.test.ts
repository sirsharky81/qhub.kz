import { describe, expect, it } from "vitest";
import { manualHref } from "@/lib/subaru-manual/links";
import {
  engineFamilyFromVin,
  extractDtcProcedures,
  extractHeaders,
  extractRefTargets,
  headerFromOcr,
  outlineSpans,
  rankDtcHits,
  rankProcedureHits,
  readingSpan,
  refHotspots,
  resolveManualTarget,
  searchManual,
} from "@/lib/subaru-manual/match";
import type { DtcRecord, OutlineNode, SectionRecord } from "@/lib/subaru-manual/types";

const SECTIONS: SectionRecord[] = [
  { chapter: "ENGINE (DIAGNOSTICS)(H4DO)", section: "Inspection Mode", page: 5000 },
  { chapter: "COMMON (DIAGNOSTICS)", section: "Clear memory", page: 11240 },
  { chapter: "TRANSMISSION (DIAGNOSTICS)", section: "Diagnostic Trouble Code (DTC)", page: 7300 },
  { chapter: "WIRING SYSTEM", section: "Engine Electrical System", page: 4627 },
];

const OUTLINE: OutlineNode[] = [
  {
    title: "WIRING SYSTEM",
    page: 4386,
    children: [{ title: "Engine Electrical System", page: 4627, children: [] }],
  },
];

describe("subaru manual refs", () => {
  it("reads Ref. to targets and ignores them as section headers", () => {
    const text =
      "3. Perform the corresponding inspection mode. Ref. to ENGINE (DIAGNOSTICS) (H4DO)>Inspection Mode. 4. Read the DTC. Ref. to COMMON (DIAGNOSTICS)>Clear memory.";
    expect(extractRefTargets(text)).toEqual([
      "ENGINE (DIAGNOSTICS) (H4DO)>Inspection Mode",
      "COMMON (DIAGNOSTICS)>Clear memory",
    ]);
    expect(extractRefTargets("Ref to EyeSight>Stereo Camera")).toEqual(["EyeSight>Stereo Camera"]);
    expect(
      extractRefTargets(
        "Ref. to CONTINUOUSLY VARIABLE\nTRANSMISSION(TR690)>Transmission Mounting System>REMOVAL > PITCHING STOPPER. 9. Next.",
      ),
    ).toEqual(["CONTINUOUSLY VARIABLE TRANSMISSION(TR690)>Transmission Mounting System>REMOVAL > PITCHING STOPPER"]);
    expect(extractRefTargets("Ref. to INTAKE Duct>REMOVAL > INTAKE DUCT NO. 1.")).toEqual([
      "INTAKE Duct>REMOVAL > INTAKE DUCT NO. 1",
    ]);
    expect(
      extractRefTargets(
        "Ref. to POWER STEERING (DIAGNOSTICS)>Inspection Mode Ref. to POWER STEERING (DIAGNOSTICS)>Diagnostic Trouble Code (DTC).",
      ),
    ).toEqual([
      "POWER STEERING (DIAGNOSTICS)>Inspection Mode",
      "POWER STEERING (DIAGNOSTICS)>Diagnostic Trouble Code (DTC)",
    ]);
    expect(
      extractRefTargets(
        "Ref. to INTAKE>Intake Duct>REMOVAL 6. Disconnect the hose. Ref. to CONTROL SYSTEMS>Select Lever>REMOVAL.",
      ),
    ).toEqual(["INTAKE>Intake Duct>REMOVAL", "CONTROL SYSTEMS>Select Lever>REMOVAL"]);
    expect(extractHeaders(text)).toEqual([]);
  });

  it("keeps the real chapter header on the same page as a reference", () => {
    const text =
      "ENGINE (DIAGNOSTICS)(H4DO) > Inspection Mode PROCEDURE 1. CHECK. Ref. to COMMON (DIAGNOSTICS)>Clear memory.";
    expect(extractHeaders(text)).toEqual([
      { chapter: "ENGINE (DIAGNOSTICS)(H4DO)", section: "Inspection Mode" },
    ]);
  });

  it("resolves a diagnostics path when OCR swaps one letter", () => {
    const sections: SectionRecord[] = [
      { chapter: "POWER STEERING (DIAGNOSTICS)", section: "lnspection Mode", page: 8127 },
      { chapter: "POWER STEERING (DIAGNOSTICS)", section: "Diagnostic Trouble Code (DTC)", page: 8144 },
    ];
    expect(resolveManualTarget("POWER STEERING (DIAGNOSTICS)>lnsoection Mode", sections, [])?.page).toBe(8127);
    expect(resolveManualTarget("POWER STEERING (DIAGNOSTICS)>Diaanostic Trouble Code (DTC)", sections, [])?.page).toBe(
      8144,
    );
  });

  it("resolves a reference with a space before the engine suffix", () => {
    const hit = resolveManualTarget(
      "ENGINE (DIAGNOSTICS) (H4DO)>Inspection Mode",
      SECTIONS,
      OUTLINE,
    );
    expect(hit?.page).toBe(5000);
  });

  it("opens the DTC list when the reference continues to LIST", () => {
    const hit = resolveManualTarget(
      "TRANSMISSION (DIAGNOSTICS)>Diagnostic Trouble Code (DTC)>LIST",
      SECTIONS,
      [],
    );
    expect(hit?.page).toBe(7300);
  });

  it("falls back to an outline bookmark", () => {
    const hit = resolveManualTarget("WIRING SYSTEM>Engine Electrical System", [], OUTLINE);
    expect(hit?.page).toBe(4627);
  });

  it("keeps the naturally aspirated chapter apart from the turbo chapter", () => {
    const outline: OutlineNode[] = [
      { title: "ENGINE (DIAGNOSTICS)(H4DO)", page: 4882, children: [] },
      { title: "ENGINE (DIAGNOSTICS)(H4DOTC)", page: 6216, children: [] },
    ];
    expect(resolveManualTarget("ENGINE (DIAGNOSTICS)(H4DO)>Basic Diagnostic Procedure", [], outline)?.page).toBe(4882);
    expect(resolveManualTarget("ENGINE (DIAGNOSTICS)(H4DOTC)>Basic Diagnostic Procedure", [], outline)?.page).toBe(6216);
  });

  it("opens a repair chapter when the slash in its name was stored as a comma", () => {
    const outline: OutlineNode[] = [
      { title: "STARTING, CHARGING SYSTEMS(H4DO)", page: 1087, children: [] },
      { title: "STARTING, CHARGING SYSTEMS(H4DOTC)", page: 1917, children: [] },
    ];
    expect(resolveManualTarget("STARTING/CHARGING SYSTEMS(H4DO)>Battery>INSPECTION", [], outline)?.page).toBe(1087);
  });

  it("follows the last named section in a Ref path and stays in the repair book", () => {
    const sections: SectionRecord[] = [
      { chapter: "EyeSight", section: "EyeSight System", page: 4272 },
      { chapter: "EyeSight", section: "Stereo Camera", page: 4274 },
      { chapter: "EyeSight", section: "Stereo Camera > REMOVAL", page: 4274 },
      { chapter: "EyeSight", section: "PROCEDURE", page: 4304 },
      { chapter: "EyeSight (DIAGNOSTICS)", section: "Stereo Camera", page: 9484 },
    ];
    const outline: OutlineNode[] = [
      {
        title: "Outback Getting Started Guide",
        page: 1,
        children: [{ title: "EYESIGHT", page: 114, children: [{ title: "EYESIGHT® OVERVIEW", page: 114, children: [] }] }],
      },
      {
        title: "Repair Manual",
        page: 181,
        children: [{ title: "Body", page: 4000, children: [{ title: "EyeSight", page: 4266, children: [] }] }],
      },
      {
        title: "DIAGNOSTICS",
        page: 4882,
        children: [{ title: "EyeSight (DIAGNOSTICS)", page: 9342, children: [] }],
      },
    ];
    const hit = resolveManualTarget(
      "EyeSight>EyeSight System>PROCEDURE > STEREO CAMERA",
      sections,
      outline,
    );
    expect(hit?.page).toBe(4274);
    expect(hit?.title).toContain("Stereo Camera");
    expect(
      resolveManualTarget("EyeSi9ht>EyeSi9ht System>PROCEDURE > STEREO \u0421\u0410\u041c\u0415\u0418", sections, outline)?.page,
    ).toBe(4274);
    expect(
      resolveManualTarget("EyeSight>EyeSight System>PROCEDURE > STEREO CAMERA", [], outline)?.page,
    ).toBe(4266);
  });

  it("opens the DTC procedure named in the reference instead of the code list", () => {
    const hit = resolveManualTarget(
      "ENGINE (DIAGNOSTICS)(H4DOTC)>Diagnostic Procedure with Diagnostic Trouble Code (DTC)>DTC P1604 STARTABILITY MALFUNCTION",
      [{ chapter: "ENGINE (DIAGNOSTICS)(H4DOTC)", section: "Diagnostic Procedure with Diagnostic Trouble Code (DTC)", page: 6305 }],
      [],
      [{ code: "P1604", title: "STARTABILITY MALFUNCTION", chapter: "ENGINE (DIAGNOSTICS)(H4DOTC)", page: 6408 }],
    );
    expect(hit?.page).toBe(6408);
  });

  it("reads a scanned page header and the operation under it", () => {
    expect(headerFromOcr("FUEL INJECTION (FUEL SYSTEMS)(H4DO) > Engine Coolant Temperature Sensor\nREMOVAL")).toEqual({
      section: "Engine Coolant Temperature Sensor",
      operation: "REMOVAL",
    });
    expect(headerFromOcr("FUEL INJECTION > NOTE > BATTERY\nRef. to something long enough to be a sentence here")).toBeNull();
  });

  it("gives a clicked chapter every page until the next chapter", () => {
    const spans = outlineSpans(
      [
        {
          title: "Engine",
          page: 379,
          children: [
            { title: "FUEL INJECTION (FUEL SYSTEMS)(H4DO)", page: 379, children: [] },
            { title: "MECHANICAL(H4DO)", page: 626, children: [] },
          ],
        },
      ],
      900,
    );
    expect(spans.find((span) => span.title.endsWith("FUEL INJECTION (FUEL SYSTEMS)(H4DO)"))).toMatchObject({
      start: 379,
      end: 625,
    });
    expect(spans.find((span) => span.title === "Engine")).toMatchObject({ start: 379, end: 900 });
  });

  it("keeps a trouble-code procedure open until the next code", () => {
    const span = readingSpan(
      [{ title: "ENGINE (DIAGNOSTICS)(H4DOTC)", page: 6216, children: [] }],
      [],
      6555,
      7080,
      [
        { code: "P0300", title: "MISFIRE", chapter: "ENGINE (DIAGNOSTICS)(H4DOTC)", page: 6555 },
        { code: "P0301", title: "CYLINDER 1", chapter: "ENGINE (DIAGNOSTICS)(H4DOTC)", page: 6562 },
      ],
    );
    expect(span).toMatchObject({ start: 6555, end: 6561 });
  });
});

describe("subaru manual DTC procedures", () => {
  const page =
    "Time needed for diagnosis: Less than 1 s. ENGINE (DIAGNOSTICS)(H4DO) > Diagnostic Procedure with Diagnostic Trouble Code (DTC) DTC P2184 ENGINE COOLANT TEMPERATURE SENSOR 2 CIRCUIT LOW 1 COMPONENT DESCRIPTION";

  it("reads the procedure title and not a code merely mentioned in the steps", () => {
    expect(extractDtcProcedures(page)).toEqual([
      {
        chapter: "ENGINE (DIAGNOSTICS)(H4DO)",
        code: "P2184",
        title: "ENGINE COOLANT TEMPERATURE SENSOR 2 CIRCUIT LOW",
      },
    ]);
    expect(
      extractDtcProcedures(
        "Besides DTC P0751, is any of the DTCs P0973 displayed? Ref. to TRANSMISSION (DIAGNOSTICS)>Diagnostic Trouble Code (DTC).",
      ),
    ).toEqual([]);
  });

  it("prefers the 2.4T chapter for Outback Wilderness VIN", () => {
    expect(engineFamilyFromVin("4S4BTGUD1R3270223")).toBe("H4DOTC");
    const hits: DtcRecord[] = [
      { code: "P0300", title: "NA", chapter: "ENGINE (DIAGNOSTICS)(H4DO)", page: 10 },
      { code: "P0300", title: "Turbo", chapter: "ENGINE (DIAGNOSTICS)(H4DOTC)", page: 40 },
      { code: "P0300", title: "CVT", chapter: "TRANSMISSION (DIAGNOSTICS)", page: 5 },
    ];
    const ranked = rankDtcHits(hits, {
      code: "P0300",
      module: "EGI",
      vin: "4S4BTGUD1R3270223",
    });
    expect(ranked.map((hit) => hit.chapter)).toEqual([
      "ENGINE (DIAGNOSTICS)(H4DOTC)",
      "ENGINE (DIAGNOSTICS)(H4DO)",
      "TRANSMISSION (DIAGNOSTICS)",
    ]);
  });

  it("places a hotspot over a split Ref. to line", () => {
    const spots = refHotspots(
      [
        { str: "Ref. to ENGINE (DIAGNOSTICS)", x: 10, y: 200, w: 40, h: 8 },
        { str: "(H4DO)>Inspection Mode.", x: 52, y: 200, w: 50, h: 8 },
      ],
      (target) => resolveManualTarget(target, SECTIONS, OUTLINE),
    );
    expect(spots).toHaveLength(1);
    expect(spots[0]?.page).toBe(5000);
    expect(spots[0]?.rects[0]?.w).toBeGreaterThan(40);
  });

  it("searches a code before section titles", () => {
    const hits = searchManual(
      {
        dtcs: [
          {
            code: "P2184",
            title: "ENGINE COOLANT TEMPERATURE SENSOR 2 CIRCUIT LOW",
            chapter: "ENGINE (DIAGNOSTICS)(H4DO)",
            page: 5997,
          },
        ],
        sections: SECTIONS,
        outline: OUTLINE,
      },
      "P2184",
    );
    expect(hits[0]?.kind).toBe("dtc");
    expect(hits[0]?.page).toBe(5997);
  });

  it("links Work Support & Active Test procedures to exact Subaru Manual sections (AT learning, AWD, Brake, Engine, EyeSight)", () => {
    const manualSections: SectionRecord[] = [
      { chapter: "BRAKE", section: "Air Bleeding", page: 2235 },
      { chapter: "CONTINUOUSLY VARIABLE TRANSMISSION(TR580)", section: "AWD ON/OFF Switching Mode", page: 2343 },
      { chapter: "CONTINUOUSLY VARIABLE TRANSMISSION(TR690)", section: "AWD ON/OFF Switching Mode", page: 2665 },
      { chapter: "EyeSight", section: "Stereo Adjustment, Inspection.", page: 4288 },
      { chapter: "ENGINE (DIAGNOSTICS)(H4DO)", section: "Work Support OPERATION", page: 5001 },
      { chapter: "ENGINE (DIAGNOSTICS)(H4DOTC)", section: "Work Support OPERATION", page: 6288 },
      { chapter: "TRANSMISSION (DIAGNOSTICS)", section: "Learning Control PROCEDURE Refer to CONTINUOUSLY VARIABLE TRANSMISSION", page: 7340 },
      { chapter: "BRAKE CONTROL (DIAGNOSTICS)", section: "Work Support", page: 8380 },
      { chapter: "AIR CONDITIONER(DIAGNOSTICS)", section: "Active Test", page: 8812 },
      { chapter: "AIR CONDITIONER(DIAGNOSTICS)", section: "Work Support", page: 8817 },
      { chapter: "EyeSight (DIAGNOSTICS)", section: "work Support", page: 9433 },
      { chapter: "COMMON (DIAGNOSTICS)", section: "Clear memory", page: 11235 },
      { chapter: "COMMON (DIAGNOSTICS)", section: "Work Support", page: 11241 },
    ];
    const idx = { sections: manualSections, outline: OUTLINE };

    // AT learning -> TRANSMISSION (DIAGNOSTICS) > Learning Control (p. 7340)
    const atLearn = rankProcedureHits(idx, {
      procedure: "AT learning mode",
      kind: "work-support",
      module: "TM",
      vin: "4S4BTGUD1R3270223",
    });
    expect(atLearn[0]?.page).toBe(7340);

    // AWD ON/OFF prefers TR690 for 2.4T Wilderness VIN and TR580 for 2.5 NA VIN
    expect(
      rankProcedureHits(idx, { procedure: "AWD ON/OFF Switching Mode", module: "TM", vin: "4S4BTGUD1R3270223" })[0]?.page,
    ).toBe(2665);
    expect(
      rankProcedureHits(idx, { procedure: "AWD ON/OFF Switching Mode", module: "TM", vin: "4S4BTANC1N3123456" })[0]?.page,
    ).toBe(2343);

    // Brake Maintenance Mode -> BRAKE CONTROL (DIAGNOSTICS) > Work Support (p. 8380)
    expect(
      rankProcedureHits(idx, { procedure: "Brake Maintenance Mode", module: "BC" })[0]?.page,
    ).toBe(8380);

    // Air Bleeding -> BRAKE > Air Bleeding (p. 2235)
    expect(
      rankProcedureHits(idx, { procedure: "Air Bleeding", module: "BC" })[0]?.page,
    ).toBe(2235);

    // Active Test on AC -> AIR CONDITIONER(DIAGNOSTICS) > Active Test (p. 8812)
    expect(
      rankProcedureHits(idx, { procedure: "Blower Fan Motor", kind: "active-test", module: "AC" })[0]?.page,
    ).toBe(8812);

    // manualHref builds clean query string with procedure, kind, module, vin
    const href = manualHref({
      procedure: "AT learning mode",
      kind: "work-support",
      module: "TM",
      vin: "4S4BTGUD1R3270223",
    });
    expect(href).toBe("/tools/subaru-manual?procedure=AT+learning+mode&kind=work-support&module=TM&vin=4S4BTGUD1R3270223");
  });
});

import { describe, expect, it } from "vitest";
import type { ModuleDtcReport } from "../obd-session";
import {
  SSM4_FULL_SYSTEMS,
  SSM4_SIGNALS,
  decodeSsm4SignalPayload,
} from "../subaru-ssm4-catalog";
import {
  EXCLUDED_SUBARU_CODING_WORK_IDS,
  SUBARU_ALL_DTC_TARGETS,
  classifySubaruDtcStatus,
  decodeSubaruVinInfo,
  formatSubaruUserValue,
  getAllSubaruBlockProfiles,
  getSubaruBlockProfile,
  getSubaruBlockScanStatus,
  getSubaruCandidateCanTargets,
  getSubaruScanTargets,
  isSubaruTxSafeToClear,
  pickSubaruSystemReport,
  sortSubaruScanReports,
} from "../subaru-ssm4-modules";

describe("subaru-ssm4-modules", () => {
  it("decodes Subaru VIN model, year, and plant country", () => {
    const outback = decodeSubaruVinInfo("4S4BTANC1N3123456");
    expect(outback?.vehicle?.id).toBe("bt-outback-sgp");
    expect(outback?.modelYear).toBe(2022);
    expect(outback?.plantCountry).toBe("США (SIA Lafayette)");

    const forester = decodeSubaruVinInfo("JF1SK7LL5KG012345");
    expect(forester?.vehicle?.id).toBe("sk-forester-sgp");
    expect(forester?.modelYear).toBe(2019);
    expect(forester?.plantCountry).toBe("Япония (Gunma)");
  });

  it("classifies Current vs History DTCs per ISO 14229 statusByte", () => {
    expect(
      classifySubaruDtcStatus({
        code: "P0300",
        active: true,
        description: "Misfire",
        statusByte: 0x09,
      }),
    ).toBe("current");
    expect(
      classifySubaruDtcStatus({
        code: "U0073",
        active: true, // parseUdsDtcs1902 sets active=true when bit3 (0x08) is set
        description: "Bus off",
        statusByte: 0x28,
      }),
    ).toBe("history");
  });

  it("sorts scan reports: Current -> History -> No DTC -> Unscanned -> Not Detected", () => {
    const mkReport = (
      txHex: string,
      responded: boolean,
      dtcs: ModuleDtcReport["dtcs"] = [],
    ): { id: string; report?: ModuleDtcReport } => ({
      id: txHex,
      report: {
        txHex,
        rxHex: "7FF",
        title: txHex,
        safetyCritical: false,
        canSafeClear: true,
        responded,
        dtcReadStatus: responded ? "ok" : "no_response",
        systemName: null,
        partNumber: null,
        diagVersion: null,
        dtcs,
        rawStatus: "",
      },
    });

    const sorted = sortSubaruScanReports([
      mkReport("765", false),
      mkReport("783", true, []),
      { id: "750" },
      mkReport("752", true, [{ code: "B1234", active: true, description: "Hist", statusByte: 0x28 }]),
      mkReport("7E0", true, [{ code: "P0102", active: true, description: "Curr", statusByte: 0x09 }]),
    ]);

    expect(sorted.map((x) => x.id)).toEqual(["7E0", "752", "783", "750", "765"]);
    expect(getSubaruBlockScanStatus(sorted[0]!.report)).toBe("current");
    expect(getSubaruBlockScanStatus(sorted[1]!.report)).toBe("history");
    expect(getSubaruBlockScanStatus(sorted[2]!.report)).toBe("no_dtc");
    expect(getSubaruBlockScanStatus(sorted[3]!.report)).toBe("unscanned");
    expect(getSubaruBlockScanStatus(sorted[4]!.report)).toBe("not_detected");
  });

  it("defines unique physical CAN targets and allows DTC clear on EPS/EyeSight/Head Unit", () => {
    const txSet = new Set(SUBARU_ALL_DTC_TARGETS.map((t) => t.tx));
    expect(txSet.size).toBe(SUBARU_ALL_DTC_TARGETS.length);
    expect(SUBARU_ALL_DTC_TARGETS.length).toBeGreaterThanOrEqual(27);
    expect(SUBARU_ALL_DTC_TARGETS.some((t) => t.tx === 0x7d5)).toBe(true);
    expect(SUBARU_ALL_DTC_TARGETS.some((t) => t.tx === 0x757)).toBe(true);
    expect(isSubaruTxSafeToClear("746")).toBe(true);
    expect(isSubaruTxSafeToClear("787")).toBe(true);
    expect(isSubaruTxSafeToClear("7D5")).toBe(true);
    expect(isSubaruTxSafeToClear("7E0")).toBe(true);
    expect(isSubaruTxSafeToClear("7B0")).toBe(true);
    expect(isSubaruTxSafeToClear("780")).toBe(true);
    for (const target of SUBARU_ALL_DTC_TARGETS) {
      expect(target.canSafeClear).toBe(true);
    }
  });

  it("strictly excludes Meter, EyeSight, and Immo functions already built in /tools/subaru-coding", () => {
    const allProfiles = getAllSubaruBlockProfiles();
    expect(allProfiles.length).toBe(SSM4_FULL_SYSTEMS.length);

    const met = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-met")!);
    expect(met.workSupport.length).toBe(0);
    expect(met.activeTests.length).toBeGreaterThan(0);

    const es = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-es")!);
    expect(es.workSupport.some((w) => EXCLUDED_SUBARU_CODING_WORK_IDS.has(w.id))).toBe(false);
    expect(es.workSupport.some((w) => /selection of parameter|confirm on parameter/i.test(w.nameEn))).toBe(false);
    expect(es.workSupport.some((w) => w.id === "es-clear-alk-learning")).toBe(true);
    expect(es.workSupport.some((w) => w.id === "es-forced-heater-fan")).toBe(true);

    for (const immoId of ["sys-immb", "sys-smtc", "sys-smtp"]) {
      const p = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === immoId)!);
      expect(p.workSupport.some((w) => EXCLUDED_SUBARU_CODING_WORK_IDS.has(w.id))).toBe(false);
      expect(
        p.workSupport.some((w) => /key registration|key deletion|remote engine start|telematics cm/i.test(w.nameEn)),
      ).toBe(false);
    }
  });

  it("hides DID, PID, .srp, and 3-digit CAN addresses from user-facing labels and formatted values", () => {
    const forbiddenRe = /\b(DID|PID|7[0-9A-F]{2})\b|\.srp/i;
    for (const target of SUBARU_ALL_DTC_TARGETS) {
      expect(target.title).not.toMatch(forbiddenRe);
    }
    for (const p of getAllSubaruBlockProfiles()) {
      for (const a of p.activeTests) {
        expect(`${a.nameEn} ${a.nameRu} ${a.explanationRu}`).not.toMatch(forbiddenRe);
        for (const m of a.monitorDids) {
          expect(m.labelRu).not.toMatch(forbiddenRe);
        }
      }
      for (const w of p.workSupport) {
        expect(`${w.nameEn} ${w.nameRu} ${w.explanationRu}`).not.toMatch(forbiddenRe);
        for (const m of w.liveDids ?? []) {
          expect(m.labelRu).not.toMatch(forbiddenRe);
        }
      }
      for (const c of p.cancelCodes) {
        expect(`${c.nameEn} ${c.nameRu} ${c.explanationRu}`).not.toMatch(forbiddenRe);
      }
    }

    expect(formatSubaruUserValue([0x10, 0x17, 0x55], 0x22, "7E1")).toBe("35 °C");
    expect(formatSubaruUserValue([0x10, 0xd2, 0x5f], 0x22, "7A3")).toBe("45 °C");
    expect(formatSubaruUserValue([0x11, 0x46, 0x03, 0x20], 0x22, "7A3")).toBe("800 об/мин");
    expect(formatSubaruUserValue([0x12, 0xb5, 0x01, 0x90], 0x22, "7A3")).toBe("400 мА");
    expect(formatSubaruUserValue([0x10, 0x1b, 0x30, 0x34], 0x22, "783")).toBe("12.34 В");
    expect(formatSubaruUserValue([0x10, 0x41, 0xff, 0xe2], 0x22, "746")).toBe("-3.0° (вправо)");
  });

  it("resolves SGP alternate CAN targets (7E1 -> 7A3/7E1) and picks best CVT report", () => {
    expect(getSubaruCandidateCanTargets("7E1", "7E9")).toEqual([
      { txHex: "7A3", rxHex: "7AB" },
      { txHex: "7E1", rxHex: "7E9" },
    ]);
    // A gateway without its N_TA must not fall back to a keyless module.
    expect(getSubaruCandidateCanTargets("750", "758")).toEqual([]);

    const picked = pickSubaruSystemReport(
      { txHex: "7E1" },
      {
        "7E1": {
          txHex: "7E1",
          rxHex: "7E9",
          title: "TM",
          safetyCritical: false,
          canSafeClear: true,
          responded: true,
          systemName: null,
          partNumber: null,
          diagVersion: null,
          dtcs: [],
          rawStatus: "",
        },
        "7A3": {
          txHex: "7A3",
          rxHex: "7AB",
          title: "TM2",
          safetyCritical: false,
          canSafeClear: true,
          responded: true,
          systemName: null,
          partNumber: null,
          diagVersion: null,
          dtcs: [{ code: "P0841", active: false, description: "CVT press", statusByte: 0x28 }],
          rawStatus: "",
        },
      },
    );
    expect(picked?.txHex).toBe("7A3");

    // Confirmed UDS 0x19 clean read (no_dtc) wins over OBD Mode 03 (no_stored) or incomplete alternate address
    const egiPicked = pickSubaruSystemReport(
      { txHex: "7E0", abbr: "EGI" },
      {
        "7E0": {
          txHex: "7E0",
          rxHex: "7E8",
          title: "EGI",
          safetyCritical: false,
          canSafeClear: true,
          responded: true,
          dtcReadStatus: "incomplete",
          dtcReadService: 0x03,
          systemName: null,
          partNumber: null,
          diagVersion: null,
          dtcs: [],
          rawStatus: "",
        },
        "7A2": {
          txHex: "7A2",
          rxHex: "7AA",
          title: "EGI",
          safetyCritical: false,
          canSafeClear: true,
          responded: true,
          dtcReadStatus: "ok",
          dtcReadService: 0x19,
          systemName: null,
          partNumber: null,
          diagVersion: null,
          dtcs: [],
          rawStatus: "",
        },
      },
    );
    expect(egiPicked?.txHex).toBe("7A2");

    // No target title/nameEn carries "вариант 1/2" suffixes
    for (const t of getSubaruScanTargets({ vin: "4S4BTGUD1R3270223" })) {
      expect(`${t.title} ${t.nameEn}`).not.toMatch(/вариант\s+\d/i);
    }
    for (const t of getSubaruScanTargets({})) {
      expect(`${t.title} ${t.nameEn}`).not.toMatch(/вариант\s+\d/i);
    }
  });

  it("isolates Data Monitor signals per SSM4 ECU block (TPMS 4 wheels on 753, zero TPMS on BIU 752, ISO-TP N_TA on 750)", () => {
    const profiles = getAllSubaruBlockProfiles();
    expect(profiles).toHaveLength(40);

    for (const p of profiles) {
      if (p.system.id === "sys-sas" || p.system.id === "sys-eam") {
        expect(p.signals.length, `${p.system.id} has no DTM in SSM4`).toBe(0);
      } else {
        expect(p.signals.length, `${p.system.id} should have verified DTM signals`).toBeGreaterThan(0);
      }
    }

    const tpm = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-tpm")!);
    expect(tpm.system.txHex).toBe("753");
    expect(tpm.signals.map((s) => s.id).slice(0, 4)).toEqual([
      "tpm-fl-pressure",
      "tpm-fr-pressure",
      "tpm-rr-pressure",
      "tpm-rl-pressure",
    ]);

    const biu = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-biu")!);
    expect(biu.system.txHex).toBe("752");
    expect(biu.signals.some((s) => /tpms|tire|шин/i.test(`${s.nameEn} ${s.nameRu}`))).toBe(false);
    expect(formatSubaruUserValue([0x10, 0x21, 166], 0x22, "752")).toBe("13.99 В");
    expect(formatSubaruUserValue([0x10, 0x22, 160, 165, 170, 175], 0x22, "753")).toContain("FL: 2.21 бар");

    // ISO-TP Extended sub-bus nodes on 750 keep their exact N_TA and do not collide
    const immb = SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-immb")!;
    expect(getSubaruCandidateCanTargets(immb.txHex, immb.rxHex, immb.nTaHex)).toEqual([
      { txHex: "750", rxHex: "769", nTaHex: "C1" },
    ]);
    const pwd = SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-pwd")!;
    expect(getSubaruCandidateCanTargets(pwd.txHex, pwd.rxHex, pwd.nTaHex)).toEqual([
      { txHex: "750", rxHex: "758", nTaHex: "90" },
    ]);
  });

  it("routes CAN targets and DTM profiles strictly by VIN / model / live scan (SSM4 VehicleSystem.xml)", () => {
    // 1. Outback VI BT (SGP Gen2: EGI=7A2, TM=7A3, PRG=757, SEAT=754, SMTP=7C1, SMTC=7B4, AC=7C4, CCU=7D0)
    const btCtx = { vin: "4S4BTANC1N3123456" };
    expect(getSubaruCandidateCanTargets("7E0", "7E8", undefined, btCtx)[0]).toEqual({
      txHex: "7A2",
      rxHex: "7AA",
    });
    expect(getSubaruCandidateCanTargets("7E1", "7E9", undefined, btCtx)[0]).toEqual({
      txHex: "7A3",
      rxHex: "7AB",
    });
    expect(getSubaruCandidateCanTargets("757", "75F", undefined, btCtx)[0]).toEqual({
      txHex: "757",
      rxHex: "75F",
    });
    expect(getSubaruCandidateCanTargets("754", "75C", undefined, btCtx)[0]).toEqual({
      txHex: "754",
      rxHex: "75C",
    });
    expect(getSubaruCandidateCanTargets("7C1", "7C9", undefined, btCtx)[0]).toEqual({
      txHex: "7C1",
      rxHex: "7C9",
    });

    // 2. Forester V SK 2019 MY (EU XML profile: EGI=7A2/7E0, TM=7A3/7E1, PRG=750:7D, SEAT=750:AB, SMT=751)
    const skCtx = { vin: "JF1SK7LL5KG012345" };
    expect(getSubaruCandidateCanTargets("7E0", "7E8", undefined, skCtx)).toEqual([
      { txHex: "7A2", rxHex: "7AA" },
      { txHex: "7E0", rxHex: "7E8" },
    ]);
    expect(getSubaruCandidateCanTargets("7E1", "7E9", undefined, skCtx)).toEqual([
      { txHex: "7A3", rxHex: "7AB" },
      { txHex: "7E1", rxHex: "7E9" },
    ]);
    expect(getSubaruCandidateCanTargets("757", "75F", undefined, skCtx)[0]).toEqual({
      txHex: "750",
      rxHex: "758",
      nTaHex: "7D",
    });
    expect(getSubaruCandidateCanTargets("754", "75C", undefined, skCtx)[0]).toEqual({
      txHex: "754",
      rxHex: "75C",
    });
    expect(getSubaruCandidateCanTargets("7B4", "7BC", undefined, skCtx)[0]).toEqual({
      txHex: "751",
      rxHex: "759",
    });

    // 3. Outback V BS 2016 MY (EU XML profile: AC=777, CCU=7D0, SMT=751)
    const bsCtx = { vin: "JF1BS9LC2GG012345" };
    expect(getSubaruCandidateCanTargets("7C4", "7CC", undefined, bsCtx)[0]).toEqual({
      txHex: "777",
      rxHex: "77F",
    });
    expect(getSubaruCandidateCanTargets("7D0", "7D8", undefined, bsCtx)[0]).toEqual({
      txHex: "7D0",
      rxHex: "7D8",
    });

    // 4. BRZ II ZD8 2023 MY (PS=7A1, EGI=7A2)
    const brzCtx = { vin: "JF1ZDBN11P8012345" };
    expect(decodeSubaruVinInfo(brzCtx.vin)?.vehicle?.id).toBe("zd8-brz");
    expect(getSubaruCandidateCanTargets("746", "74E", undefined, brzCtx)[0]).toEqual({
      txHex: "7A1",
      rxHex: "7A9",
    });

    // 5. Live scan `reportsByTx` promotes responding physical ECU ahead of static model guess
    const overrideCtx = {
      vin: "4S4BTANC1N3123456",
      reportsByTx: {
        "7E1": {
          txHex: "7E1",
          rxHex: "7E9",
          title: "TM",
          safetyCritical: false,
          canSafeClear: true,
          responded: true,
          systemName: null,
          partNumber: null,
          diagVersion: null,
          dtcs: [],
          rawStatus: "",
        },
      },
    };
    expect(getSubaruCandidateCanTargets("7E1", "7E9", undefined, overrideCtx)[0]).toEqual({
      txHex: "7E1",
      rxHex: "7E9",
    });

    // 6. Engine (`sys-egi`) uses 100% UDS 0x22 DIDs from 12002_DTM.xml (compatible with 7A2 and 7E0)
    const egi = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-egi")!, btCtx);
    expect(egi.signals.length).toBeGreaterThanOrEqual(40);
    expect(egi.signals.every((s) => s.protocol === "uds-22")).toBe(true);

    // 7. A/C (`sys-ac`) filters unsupported DIDs per chassis DTM (12401 vs 12404 vs 12405)
    const acSys = SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-ac")!;
    const acSj = getSubaruBlockProfile(acSys, { vin: "JF1SJ5LC5FG012345" });
    const acBs = getSubaruBlockProfile(acSys, bsCtx);
    const acBt = getSubaruBlockProfile(acSys, btCtx);
    expect(acSj.signals.some((s) => s.addressOrDid === "1222")).toBe(false);
    expect(acSj.signals.some((s) => s.addressOrDid === "1250")).toBe(false);
    expect(acBs.signals.some((s) => s.addressOrDid === "1222")).toBe(true);
    expect(acBs.signals.some((s) => s.addressOrDid === "1250")).toBe(false);
    expect(acBt.signals.some((s) => s.addressOrDid === "1250")).toBe(true);

    // 8. Keyless SMTP ($20xx) vs SMTC ($12xx/$13xx) & verified DTM scaling formulas
    const smtp = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-smtp")!);
    const smtc = getSubaruBlockProfile(SSM4_FULL_SYSTEMS.find((s) => s.id === "sys-smtc")!);
    expect(smtp.signals.every((s) => s.addressOrDid.startsWith("20"))).toBe(true);
    expect(smtc.signals.every((s) => /^1[23]/.test(s.addressOrDid))).toBe(true);

    const socSig = SSM4_SIGNALS.find((s) => s.id === "tcm-batt-soc")!;
    expect(decodeSsm4SignalPayload(socSig, [0x14, 0x72, 170])).toEqual({
      text: "85.0",
      numeric: 85,
    });
    const hgtSig = SSM4_SIGNALS.find((s) => s.id === "srh-front-height")!;
    expect(decodeSsm4SignalPayload(hgtSig, [0x10, 0x21, 128])?.text).toBe("2.51");
    const fscSpd = SSM4_SIGNALS.find((s) => s.id === "fsc-veh-speed")!;
    expect(decodeSsm4SignalPayload(fscSpd, [0x10, 0x29, 0x03, 0x80])).toEqual({
      text: "50.4",
      numeric: 50.4,
    });
    const injPw = SSM4_SIGNALS.find((s) => s.id === "eng-uds-inj-pw")!;
    expect(decodeSsm4SignalPayload(injPw, [0x10, 0xa3, 10])?.text).toBe("2.56");
  });
});

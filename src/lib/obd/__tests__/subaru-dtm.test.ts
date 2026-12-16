import { describe, expect, it } from "vitest";
import { subaruDtmSignals } from "../subaru-dtm";
import { DTM_TABLES } from "../subaru-dtm.generated";
import {
  SSM4_FULL_SYSTEMS,
  SSM4_SIGNALS,
  decodeSsm4SignalPayload as decode,
} from "../subaru-ssm4-catalog";

function system(abbr: string) {
  return SSM4_FULL_SYSTEMS.find((s) => s.abbr === abbr) ?? {
    ...SSM4_FULL_SYSTEMS[0], id: `sys-${abbr.toLowerCase()}`, abbr, ecuId: -1,
  };
}

function monitors(abbr: string, ...ids: number[]) {
  const ecu = system(abbr);
  const old = SSM4_SIGNALS.filter((s) => s.systemIds?.includes(ecu.id) ?? s.ecuId === ecu.ecuId);
  return subaruDtmSignals(ecu, ids, old);
}

describe("NA MY21/22 SSM4 monitor data", () => {
  it("uses the link, not ecuId; excludes legacy, hidden, conditioned, and foreign rows", () => {
    const egi = monitors("EGI", 12002);
    expect(egi.length).toBeGreaterThan(750);
    expect(egi).toBe(monitors("EGI", 12002, 12002));
    expect(egi.some((s) => ["2021", "F40B", "000C", "700C"].includes(s.addressOrDid))).toBe(false);
    expect(monitors("PS", 12002)).toEqual([]);
    expect(monitors("EGI", 12000)).toEqual([]);
    expect(monitors("TPM", 12072)).toEqual([]);
    expect(monitors("PS", 12411)).toEqual([]);
    expect(monitors("AC", 12405, 99999)).toEqual([]);
    expect(monitors("SMTP", 12231).every((s) => /^20/.test(s.addressOrDid))).toBe(true);
    expect(monitors("SMTC", 12231).every((s) => /^1[23]/.test(s.addressOrDid))).toBe(true);
    const ac = monitors("AC", 12401, 12405);
    expect(ac.some((s) => s.addressOrDid === "1221")).toBe(true);
    expect(ac.some((s) => s.addressOrDid === "1250")).toBe(false);
    expect(monitors("AC", 12405).some((s) => s.addressOrDid === "1250")).toBe(true);
  });

  it("applies Significant to offset and gain, sign-extends and checks both echo bytes", () => {
    const egi = monitors("EGI", 12002);
    const ignition = egi.find((s) => s.addressOrDid === "F40E")!;
    expect(decode(ignition, [0xf4, 0x0e, 125])?.numeric).toBe(-1.5);
    expect(decode(ignition, [0xf4, 0x0f, 125])).toBeNull();
    expect(decode(ignition, [0x70, 0x0e, 125])).toBeNull();
    const inj = egi.find((s) => s.id === "eng-uds-inj-pw")!;
    expect(decode(inj, [0x10, 0xa3, 10])?.text).toBe("2.56");
    const es = monitors("ES", 12425).find((s) => s.addressOrDid === "20A5")!;
    expect(decode(es, [0x20, 0xa5, 0x20, 0x03])?.numeric).toBe(800);
    const mc = monitors("MC", 12645).find((s) => s.addressOrDid === "1026")!;
    expect(decode(mc, [0x10, 0x26, 0xff, 0x9c])?.numeric).toBe(-0.474);
  });

  it("keeps distinct packed fields in the same byte and rejects truncated frames", () => {
    const fields = monitors("PS", 12418).filter((s) => s.addressOrDid === "101E");
    const frame = [0x10, 0x1e, 0, 7, 0x60, 0, 0, 2];
    expect(fields.map((s) => decode(s, frame)?.numeric)).toEqual([7, 3, 200]);
    expect(decode(fields[0], frame.slice(0, -1))).toBeNull();
    const switches = monitors("PWS", 12560).filter((s) => s.addressOrDid === "2001");
    expect(switches.map((s) => decode(s, [0x20, 1, 0x44, 0x80])?.numeric))
      .toEqual([0, 1, 1, 1, 0, 0]);
  });

  it("fixes window, master switch and seat enums in both fallback and linked profiles", () => {
    for (const list of [SSM4_SIGNALS, [
      ...monitors("PWD", 12471), ...monitors("PWS", 12560), ...monitors("VS", 12615),
    ]]) {
      const get = (id: string) => list.find((s) => s.id === id)!;
      expect(decode(get("pw-pos-status"), [0x10, 0x31, 2])?.text).toMatch(/закрыт/i);
      expect(decode(get("pw-init-status"), [0x10, 0x2b, 3])?.text).toMatch(/^инициализирован/i);
      expect(get("pws-drv-auto").nameEn).toMatch(/auto/i);
      expect(decode(get("pws-drv-auto-fault"), [0x20, 5, 0x80])?.text).toMatch(/^обнаружено/i);
      expect(decode(get("vs-vent-drv"), [0x10, 0x26, 0x13])?.text).toMatch(/EX-HIGH|очень высок/i);
      expect(decode(get("vs-vent-pas"), [0x10, 0x27, 4])?.text).toMatch(/неисправность/i);
    }
  });

  it("keeps TPMS order, all slots and both registered-ID lengths without shadow rows", () => {
    const tpm = monitors("TPM", 12073, 12071);
    expect(tpm.slice(0, 4).map((s) => s.id)).toEqual([
      "tpm-fl-pressure", "tpm-fr-pressure", "tpm-rr-pressure", "tpm-rl-pressure",
    ]);
    expect(tpm.filter((s) => s.addressOrDid === "1022")).toHaveLength(4);
    expect(decode(tpm[2], [0x10, 0x22, 160, 165, 170, 175])?.numeric).toBe(234.43);
    const ids = tpm.filter((s) => s.addressOrDid === "1028");
    expect(ids).toHaveLength(4);
    const payload = [0x10, 0x28, ...Array.from({ length: 16 }, (_, i) => i)];
    expect(decode(ids[3], payload)?.text).toBe("0C0D0E0F");
    expect(decode(ids[3], payload.slice(0, -4))?.text).toBe("090A0B");
    expect(decode(ids[3], payload.slice(0, -1))).toBeNull();

    // SGP TPMS 12073 DID $1021 bitfield (TPM10221): 0x0E=normal driving, 0x1C/0x1D=PAL position detect, 0x8E=low battery, 0x40=sensor fail
    const flStatus = monitors("TPM", 12073).find((s) => s.addressOrDid === "1021" && s.byteIndex === 0)!;
    expect(decode(flStatus, [0x10, 0x21, 0x0e, 0x0e, 0x0e, 0x0e])).toEqual({ text: "АКБ OK · Норма (движ.)", numeric: null });
    expect(decode(flStatus, [0x10, 0x21, 0x1d, 0x1c, 0x1d, 0x1d])).toEqual({ text: "АКБ OK · Поиск позиции", numeric: null });
    expect(decode(flStatus, [0x10, 0x21, 0x8e, 0x0e, 0x0e, 0x0e])).toEqual({ text: "АКБ разряжен! · Норма (движ.)", numeric: null });
    expect(decode(flStatus, [0x10, 0x21, 0x40, 0x0e, 0x0e, 0x0e])).toEqual({ text: "Ошибка датчика · Обучение LF", numeric: null });
  });

  it("produces only distinct, readable UDS fields for every linked owner including hybrid blocks", () => {
    expect(monitors("BECM", 12110).length).toBeGreaterThan(500);
    for (const [id, [owners]] of Object.entries(DTM_TABLES)) {
      for (const owner of owners) {
        const fields = monitors(owner, Number(id));
        expect(new Set(fields.map((s) => s.id)).size, `${owner} IDs`).toBe(fields.length);
        expect(fields.every((s) => s.protocol === "uds-22" && /^[\dA-F]{4}$/.test(s.addressOrDid)
          && s.systemIds?.includes(system(owner).id) && !!s.nameRu && !!s.nameEn
          && !/^(IDS_|-+$)/.test(s.nameEn) && s.div !== 0), `${owner} fields`).toBe(true);
      }
    }
  });
});

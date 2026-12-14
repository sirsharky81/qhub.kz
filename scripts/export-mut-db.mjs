/**
 * Regenerates dictionary/mut-diag-db.json from Mitsubishi MUT-III SE DiagDB.
 * Requires MUT install at C:/MUTSW_SE/MUT3_SE (or set MUT3_SE_ROOT).
 *
 * Usage (from repo root, with ETACS dictionary path):
 *   node scripts/export-mut-db.mjs
 *
 * Output defaults to ../etacs-coding dictionary on FCLOUD layout, or
 * ETACS_DICTIONARY_DIR/mut-diag-db.json when set.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MUT_ROOT = process.env.MUT3_SE_ROOT?.trim() || "C:/MUTSW_SE/MUT3_SE";
const envDict = process.env.ETACS_DICTIONARY_DIR?.trim();
const OUT_FILE = envDict
  ? path.join(path.resolve(envDict), "mut-diag-db.json")
  : path.resolve(__dirname, "../../etacs-coding/dictionary/mut-diag-db.json");

const lut = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  const v = i ^ 0x55;
  let r = 0;
  for (let b = 0; b < 8; b++) r = (r << 1) | ((v >>> b) & 1);
  lut[i] = r;
}

function decodeExdf(filePath) {
  const buf = fs.readFileSync(filePath);
  for (let i = 0; i < buf.length; i++) buf[i] = lut[buf[i]];
  return buf.toString("utf8").replace(/\x00/g, "");
}

function unesc(s = "") {
  return s
    .replace(/&#xA;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

if (!fs.existsSync(path.join(MUT_ROOT, "DiagDB/DiagSystem.exdf"))) {
  console.error(`MUT DiagDB not found at ${MUT_ROOT}`);
  process.exit(1);
}

console.log("1. Loading DiagLangH.exdf...");
const langH = decodeExdf(path.join(MUT_ROOT, "DiagDB/DiagLangH.exdf"));

function parseLangMapFast(tag, attr) {
  const map = new Map();
  const closeTag = `</${tag}>`;
  const attrRe = new RegExp(`<${tag} ${attr}="([^"]+)">`);
  for (const chunk of langH.split(closeTag)) {
    const id = chunk.match(attrRe)?.[1];
    if (!id) continue;
    const en = unesc(chunk.match(/<E>([\s\S]*?)<\/E>/)?.[1] || "");
    const ru = unesc(chunk.match(/<R>([\s\S]*?)<\/R>/)?.[1] || en);
    map.set(id, { en, ru: ru || en });
  }
  return map;
}

const sysNames = parseLangMapFast("system_name", "sid");
const funcNames = parseLangMapFast("function_name", "fid");
const dtcNames = parseLangMapFast("dtc_name", "did");
const groupNames = parseLangMapFast("group_name", "gid");
const itemNames = parseLangMapFast("item_name", "iid");
const unitNames = parseLangMapFast("unit_name", "uid");
const enumNames = parseLangMapFast("enum_name", "eid");
const rangeNames = parseLangMapFast("range_name", "rid");

console.log("2. Loading DiagSystem.exdf...");
const dsys = decodeExdf(path.join(MUT_ROOT, "DiagDB/DiagSystem.exdf"));
const diagCommon = decodeExdf(path.join(MUT_ROOT, "DiagDB/DiagCommon.exdf"));

const ecuNames = new Map();
for (const m of dsys.matchAll(/<ecu_list eid="(\d+)"><ecu_name>([^<]+)<\/ecu_name><\/ecu_list>/g)) {
  ecuNames.set(m[1], m[2]);
}
const sysKeyToYid = new Map();
for (const m of dsys.matchAll(/<syskey sid="(\d+)"><system yid="([^"]+)">/g)) {
  sysKeyToYid.set(m[1], m[2]);
}
const mutClasses = new Map();
for (const chunk of dsys.split("</mut_class_list>")) {
  const mid = chunk.match(/<mut_class_list mid="(\d+)">/)?.[1];
  if (mid) mutClasses.set(mid, chunk);
}

const TARGET_VEHICLES = [
  {
    vkey: "1108740010",
    sampleVin: "MMEMCY1XXNH003447",
    modelCodes: ["KS5W", "KR1W", "KS1W", "KR3W", "KS3W"],
    nameEn: "PAJERO SPORT / MONTERO SPORT III (2016–2025)",
    nameRu: "Mitsubishi Pajero Sport III (6B31 3.0 V6 / 4N15 2.4D)",
  },
  {
    vkey: "1107790064",
    sampleVin: "LL66HAB02NB025530",
    modelCodes: ["GF7W", "GF2W", "GF3W", "GF4W", "GF6W", "GF8W", "GG2W", "GG3W"],
    nameEn: "OUTLANDER III (2013–2024)",
    nameRu: "Mitsubishi Outlander III (4J11 2.0 / 4J12 2.4 / 6B31 3.0)",
  },
  {
    vkey: "1109760003",
    modelCodes: ["GN0W", "GM4W"],
    nameEn: "OUTLANDER IV (2022–2025)",
    nameRu: "Mitsubishi Outlander IV (GN0W / GM4W)",
  },
  {
    vkey: "1100760108",
    modelCodes: ["CW4W", "CW5W", "CW6W", "CW7W", "CW8W"],
    nameEn: "OUTLANDER XL / II (2007–2012)",
    nameRu: "Mitsubishi Outlander XL / II (CW4W / CW5W / CW6W)",
  },
  {
    vkey: "1207210007",
    modelCodes: ["GA1W", "GA2W", "GA3W", "GA4W", "GA6W", "GA8W"],
    nameEn: "ASX / RVR / OUTLANDER SPORT (2010–2024)",
    nameRu: "Mitsubishi ASX / RVR / Outlander Sport (GA#)",
  },
  {
    vkey: "1208900009",
    modelCodes: ["GK1W", "GK2W", "GK9W", "GL3W"],
    nameEn: "ECLIPSE CROSS (2018–2025)",
    nameRu: "Mitsubishi Eclipse Cross (GK1W / GK9W / GL3W)",
  },
  {
    vkey: "1208510010",
    modelCodes: ["KJ3T", "KK1T", "KK3T", "KL1T", "KL2T", "KL3T"],
    nameEn: "L200 / TRITON V (2015–2024)",
    nameRu: "Mitsubishi L200 / Triton V (KJ / KK / KL)",
  },
  {
    vkey: "1306100000",
    modelCodes: ["V83W", "V87W", "V88W", "V93W", "V97W", "V98W"],
    nameEn: "PAJERO / MONTERO IV (2007–2021)",
    nameRu: "Mitsubishi Pajero IV (V80 / V90)",
  },
  {
    vkey: "1104830031",
    modelCodes: ["CY2A", "CY3A", "CY4A", "CY5A", "CY6A", "CZ4A", "CX3A", "CX4A"],
    nameEn: "LANCER X (2007–2017)",
    nameRu: "Mitsubishi Lancer X (CY / CX / CZ)",
  },
  {
    vkey: "1109100007",
    modelCodes: ["CV1W", "CV2W", "CV4W", "CV5W"],
    nameEn: "DELICA D:5 (2007–2024)",
    nameRu: "Mitsubishi Delica D:5 (CV1W / CV5W)",
  },
];

const ecusByVehicle = {};
const allTargetExdfs = new Map();

for (const veh of TARGET_VEHICLES) {
  const idx = dsys.indexOf(`<vkey_list vid="${veh.vkey}">`);
  const vblock = idx >= 0 ? dsys.slice(idx, dsys.indexOf("</vkey_list>", idx)) : "";
  const ecus = [];

  for (const sm of vblock.matchAll(
    /<syskey_list sid="(\d+)"><mut_class>(\d+)<\/mut_class><app_flag>(\d+)<\/app_flag><\/syskey_list>/g,
  )) {
    const [, sid, mid] = sm;
    const yid = sysKeyToYid.get(sid) || "";
    const sname = sysNames.get(yid) || { en: yid, ru: yid };
    const mc = mutClasses.get(mid) || "";
    const proto = mc.match(/<protocol_id>([^<]+)<\/protocol_id>/)?.[1] || "";
    const dtcComMethod = Number(mc.match(/<dtc_commethod>(-?\d+)<\/dtc_commethod>/)?.[1] ?? 0);
    const tx = mc.match(/<tx_can_id>([^<]+)<\/tx_can_id>/)?.[1] || "";
    const rx = mc.match(/<rx_can_id>([^<]+)<\/rx_can_id>/)?.[1] || "";
    const dtcMaster = (mc.match(/<dtc_master>([^<]+)<\/dtc_master>/)?.[1] || "").padStart(2, "0");

    const ecuVariants = [...mc.matchAll(/<skey_list><ecu_id>(\d+)<\/ecu_id>([\s\S]*?)<\/skey_list>/g)].map((x) => {
      const ename = ecuNames.get(x[1]) || "";
      const exdfFile = ename ? `${ename}.exdf` : "";
      const diagVersions = [...x[2].matchAll(/<diag_version did="([^"]+)"><skey>(\d+)<\/skey><\/diag_version>/g)].map(
        (d) => ({
          diagVersionHex: `0x${d[1]}`,
          skey: d[2],
        }),
      );
      if (exdfFile && exdfFile !== "OPLESS.exdf") {
        if (!allTargetExdfs.has(exdfFile)) {
          allTargetExdfs.set(exdfFile, {
            file: exdfFile,
            dtcMid: dtcMaster,
            role: `${sname.en} (${sname.ru})`,
            skeys: new Set(),
          });
        }
        const entry = allTargetExdfs.get(exdfFile);
        const nonFallback = diagVersions.filter((dv) => dv.diagVersionHex !== "0xFFFF");
        if (nonFallback.length > 0) {
          for (const dv of nonFallback) entry.skeys.add(dv.skey);
        } else {
          for (const dv of diagVersions) entry.skeys.add(dv.skey);
        }
      }
      return { exdfFile, diagVersions };
    });

    ecus.push({
      sysKey: Number(sid),
      systemIdHex: yid,
      nameEn: sname.en,
      nameRu: sname.ru,
      protocolId: proto,
      dtcComMethod,
      txCanId: tx ? `0x${tx}` : null,
      rxCanId: rx ? `0x${rx}` : null,
      dtcMasterId: dtcMaster,
      variants: ecuVariants,
    });
  }

  ecusByVehicle[veh.vkey] = { ...veh, ecuCount: ecus.length, ecus };
}

const dtcByMaster = {};
for (const chunk of diagCommon.split("</dtc_master>")) {
  const mid = chunk.match(/<dtc_master mid="([^"]+)">/)?.[1];
  if (!mid) continue;
  const map = {};
  for (const dm of chunk.matchAll(/<dtc did="([^"]+)">\s*<dtc_id>(\d+)<\/dtc_id>/g)) {
    const code = dm[1];
    const did = dm[2];
    const tr = dtcNames.get(did) || { en: "", ru: "" };
    map[code] = { en: tr.en, ru: tr.ru || tr.en };
  }
  dtcByMaster[mid] = map;
}

function parseEcuExdf(entry) {
  const fullPath = path.join(MUT_ROOT, "DiagDB/Ecu", entry.file);
  if (!fs.existsSync(fullPath)) return null;
  const xml = decodeExdf(fullPath);

  const availableSkeys = [...xml.matchAll(/<skey sid="(\d+)">/g)].map((m) => m[1]);
  const prioritySkeys = ["220015009", "220015014", "226626201", "226626204", "10022701"];
  const targetSkeys = new Set();
  for (const ps of prioritySkeys) {
    if (availableSkeys.includes(ps)) targetSkeys.add(ps);
  }
  const vehicleSkeys = [...entry.skeys].filter((s) => availableSkeys.includes(s));
  for (const vs of vehicleSkeys) targetSkeys.add(vs);
  if (targetSkeys.size === 0 && availableSkeys.length > 0) {
    targetSkeys.add(availableSkeys[availableSkeys.length - 1]);
  }

  const profiles = {};
  for (const sid of targetSkeys) {
    const sIdx = xml.indexOf(`<skey sid="${sid}">`);
    if (sIdx < 0) continue;
    const sblock = xml.slice(sIdx, xml.indexOf("</skey>", sIdx));

    const quals = new Map();
    for (const qChunk of sblock.split("</qual_id>")) {
      const qid = qChunk.match(/<qual_id qid="(\d+)">/)?.[1];
      if (!qid) continue;
      const udsSid = Number(qChunk.match(/<sid>(-?\d+)<\/sid>/)?.[1] ?? -1);
      const lid = Number(qChunk.match(/<lid>(-?\d+)<\/lid>/)?.[1] ?? -1);
      const reqMsg = qChunk.match(/<req_msg>([^<]*)<\/req_msg>/)?.[1] || "";
      const unitId = qChunk.match(/<unit_id>(\d+)<\/unit_id>/)?.[1] || "0";
      const bytePos = Number(qChunk.match(/<byte_pos>(-?\d+)<\/byte_pos>/)?.[1] ?? -1);
      const byteLen = Number(qChunk.match(/<byte_len>(-?\d+)<\/byte_len>/)?.[1] ?? -1);
      const byteOrder = Number(qChunk.match(/<byte_order>(-?\d+)<\/byte_order>/)?.[1] ?? 2);
      const bitPos = Number(qChunk.match(/<bit_pos>(-?\d+)<\/bit_pos>/)?.[1] ?? -1);
      const bitLen = Number(qChunk.match(/<bit_len>(-?\d+)<\/bit_len>/)?.[1] ?? -1);
      const bitMaskRaw = qChunk.match(/<bit_mask>(-?\d+)<\/bit_mask>/)?.[1];
      const bitMask = bitMaskRaw != null ? Number(bitMaskRaw) : -1;
      const dataType = Number(qChunk.match(/<data_type>(-?\d+)<\/data_type>/)?.[1] ?? 0);
      const codeTypeRaw = qChunk.match(/<code_type>(-?\d+)<\/code_type>/)?.[1];
      const codeType = codeTypeRaw != null ? Number(codeTypeRaw) : undefined;
      const convType = Number(qChunk.match(/<conv_type>(-?\d+)<\/conv_type>/)?.[1] ?? 0);
      const parsedScales = [...qChunk.matchAll(/<scale_type>([\s\S]*?)<\/scale_type>/g)].map((sm) => {
        const body = sm[1];
        const lowBound = Number(body.match(/<low_bound>([^<]+)<\/low_bound>/)?.[1] ?? Number.NaN);
        const upBound = Number(body.match(/<up_bound>([^<]+)<\/up_bound>/)?.[1] ?? Number.NaN);
        const sFactor = Number(body.match(/<factor>([^<]+)<\/factor>/)?.[1] ?? 1);
        const sOffset = Number(body.match(/<offset>([^<]+)<\/offset>/)?.[1] ?? 0);
        const sFormat = Number(body.match(/<format>([^<]+)<\/format>/)?.[1] ?? 0);
        const rangeId = body.match(/<range_id>(\d+)<\/range_id>/)?.[1] || "0";
        const rTr = rangeId !== "0" ? rangeNames.get(rangeId) : undefined;
        return {
          lowBound,
          upBound,
          factor: sFactor,
          offset: sOffset,
          format: sFormat,
          ...(rTr?.en ? { textEn: rTr.en } : {}),
          ...(rTr?.ru || rTr?.en ? { textRu: rTr.ru || rTr.en } : {}),
        };
      });
      const firstScale = parsedScales[0];
      const factor = firstScale?.factor ?? 1;
      const offset = firstScale?.offset ?? 0;
      const format = firstScale?.format ?? 0;
      const validScales = parsedScales
        .filter((s) => Number.isFinite(s.lowBound) && Number.isFinite(s.upBound))
        .map(({ format: _fmt, ...rest }) => rest);
      const includeScales =
        validScales.length > 1 || validScales.some((s) => Boolean(s.textEn || s.textRu));
      const enums = [...qChunk.matchAll(/<enum_type>([\s\S]*?)<\/enum_type>/g)].map((em) => {
        const val = Number(em[1].match(/<enum_value>(-?\d+)<\/enum_value>/)?.[1] ?? 0);
        const str = unesc(em[1].match(/<enum_string>([\s\S]*?)<\/enum_string>/)?.[1] || "");
        const eid = em[1].match(/<enum_id>(\d+)<\/enum_id>/)?.[1] || "";
        const tr = enumNames.get(eid) || { en: str, ru: str };
        return { value: val, en: tr.en || str, ru: tr.ru || tr.en || str };
      });
      const uTr = unitNames.get(unitId) || { en: "", ru: "" };
      const paramTypeRaw = qChunk.match(/<param_list[^>]*>[\s\S]*?<type>(\d+)<\/type>/)?.[1];
      const paramType = paramTypeRaw != null ? Number(paramTypeRaw) : undefined;
      // MUT-III CstCodeType: 0 = BCD, 1 = Type_2C (signed), 2 = SignNumber (signed), 3 = UnsignNumber.
      const signed = codeType != null ? codeType === 1 || codeType === 2 : dataType === 1;
      const inputParam =
        paramType === 18 && enums.length > 0 && bytePos >= 1 && byteLen >= 1
          ? { bytePos, byteLen, options: enums }
          : undefined;
      quals.set(qid, {
        udsServiceId: udsSid > 0 ? `0x${udsSid.toString(16).toUpperCase().padStart(2, "0")}` : null,
        localId: lid >= 0 ? `0x${lid.toString(16).toUpperCase().padStart(2, "0")}` : null,
        reqMsg,
        unitEn: uTr.en,
        unitRu: uTr.ru || uTr.en,
        bytePos,
        byteLen,
        byteOrder,
        bitPos,
        bitLen,
        ...(bitMask >= 0 ? { bitMask } : {}),
        ...(codeType != null ? { codeType } : {}),
        signed,
        convType,
        factor,
        offset,
        decimals: format,
        enums: enums.length > 0 ? enums : undefined,
        scales: includeScales ? validScales : undefined,
        ...(inputParam ? { inputParam } : {}),
      });
    }

    const functions = [];
    for (const fChunk of sblock.split("</function>")) {
      const fid = fChunk.match(/<function fid="(\d+)">/)?.[1];
      if (!fid) continue;
      const fTr =
        funcNames.get(fid) || funcNames.get(String(Number(fid) % 100)) || { en: `Function ${fid}`, ru: `Функция ${fid}` };
      functions.push({ fid: Number(fid), nameEn: fTr.en, nameRu: fTr.ru });
    }

    const dataList = [];
    for (const dataFid of ["4", "55"]) {
      const fData = sblock.match(new RegExp(`<function fid="${dataFid}">([\\s\\S]*?)<\\/function>`))?.[1] || "";
      for (const im of fData.matchAll(/<item_list>([\s\S]*?)<\/item_list>/g)) {
        const no = Number(im[1].match(/<no>(\d+)<\/no>/)?.[1] ?? 0);
        const iid = im[1].match(/<item_lang_id>(\d+)<\/item_lang_id>/)?.[1] || "";
        const qid = im[1].match(/<qual_id>(\d+)<\/qual_id>/)?.[1] || "";
        const tr = itemNames.get(iid) || { en: iid, ru: iid };
        const q = quals.get(qid);
        if (!q) continue;
        dataList.push({ itemNo: no, nameEn: tr.en, nameRu: tr.ru, ...q });
      }
    }

    const freezeFrameData = [];
    for (const ffFid of ["402", "902"]) {
      const fFf = sblock.match(new RegExp(`<function fid="${ffFid}">([\\s\\S]*?)<\\/function>`))?.[1] || "";
      for (const im of fFf.matchAll(/<item_list>([\s\S]*?)<\/item_list>/g)) {
        const no = Number(im[1].match(/<no>(\d+)<\/no>/)?.[1] ?? 0);
        const iid = im[1].match(/<item_lang_id>(\d+)<\/item_lang_id>/)?.[1] || "";
        const qid = im[1].match(/<qual_id>(\d+)<\/qual_id>/)?.[1] || "";
        const blockNoRaw = im[1].match(/<block_no>(\d+)<\/block_no>/)?.[1];
        const blockNo = blockNoRaw != null ? Number(blockNoRaw) : undefined;
        const tr = itemNames.get(iid) || { en: iid, ru: iid };
        const q = quals.get(qid);
        if (!q) continue;
        freezeFrameData.push({
          itemNo: no,
          ...(blockNo != null ? { blockNo } : {}),
          nameEn: tr.en,
          nameRu: tr.ru,
          ...q,
        });
      }
    }

    const NON_SPECIAL_FIDS = new Set([
      "4",
      "55",
      "48",
      "60006",
      "54",
      "154",
      "402",
      "602",
      "902",
      "1708",
      "20000",
      "2808",
      "2908",
      "507",
      "63",
      "7",
      "77",
      // Dealer online PIN / multi-ECU security wizards (not single-frame Special Functions)
      "10908",
      "11008",
    ]);

    const HAS_JAPANESE_OR_DEV = /^Func ID:|[\u3040-\u30ff\u4e00-\u9faf]/;

    function buildFullHex(q) {
      if (!q?.udsServiceId) return "";
      const sid = Number.parseInt(q.udsServiceId, 16);
      const sidHex = sid.toString(16).padStart(2, "0");
      const is16Bit = sid === 0x22 || sid === 0x2e || sid === 0x2f;
      const lidHex =
        q.localId != null
          ? Number.parseInt(q.localId, 16).toString(16).padStart(is16Bit ? 4 : 2, "0")
          : "";
      const tail = (q.reqMsg || "").replace(/\s+/g, "").replace(/^0x/i, "");
      return `${sidHex}${lidHex}${tail}`;
    }

    function parseGroups(funcBody) {
      const groups = [];
      const byGid = new Map();
      for (const gm of funcBody.matchAll(/<group gid="([^"]+)">([\s\S]*?)<\/group>/g)) {
        const grpId = gm[1];
        const grpBody = gm[2];
        const rawItems = [...grpBody.matchAll(/<item_list>([\s\S]*?)<\/item_list>/g)].map((im) => {
          const b = im[1];
          const no = Number(b.match(/<no>(\d+)<\/no>/)?.[1] ?? 0);
          const gid = b.match(/<group_id>(\d+)<\/group_id>/)?.[1] || "";
          const iid = b.match(/<item_lang_id>(\d+)<\/item_lang_id>/)?.[1] || "";
          const qid = b.match(/<qual_id>(\d+)<\/qual_id>/)?.[1] || "";
          const actTypeRaw = b.match(/<act_type>(\d+)<\/act_type>/)?.[1];
          const actType = actTypeRaw != null ? Number(actTypeRaw) : undefined;
          const q = qid && qid !== "0" ? quals.get(qid) : undefined;
          return { no, gid, iid, qid, actType, q };
        });
        const entry = { grpId, rawItems };
        groups.push(entry);
        byGid.set(grpId, entry);
      }
      return { groups, byGid };
    }

    function toMonitorSignal(it, grpId) {
      if (!it.q || !it.q.udsServiceId || it.q.bytePos < 2 || it.q.byteLen < 1) return null;
      const hasItemName = it.iid && it.iid !== "0" && itemNames.has(it.iid);
      const tr =
        (hasItemName && itemNames.get(it.iid)) ||
        (it.gid && groupNames.get(it.gid)) ||
        groupNames.get(grpId) || { en: it.iid || grpId, ru: it.iid || grpId };
      if (!tr.en || tr.en === "NON" || HAS_JAPANESE_OR_DEV.test(tr.en) || HAS_JAPANESE_OR_DEV.test(tr.ru)) return null;
      const { reqMsg: _req, inputParam: _ip, ...rest } = it.q;
      return {
        itemNo: it.no,
        nameEn: tr.en,
        nameRu: tr.ru,
        ...rest,
      };
    }

    function extractFileBackupStep(funcBody) {
      const { groups } = parseGroups(funcBody);
      let readQ = null;
      let writeQ = null;
      for (const { rawItems } of groups) {
        for (const it of rawItems) {
          if (!it.q?.udsServiceId || it.q.localId == null) continue;
          if (!readQ && (it.q.udsServiceId === "0x21" || it.q.udsServiceId === "0x22" || it.q.udsServiceId === "0x1A")) {
            readQ = it.q;
          }
          if (!writeQ && (it.q.udsServiceId === "0x3B" || it.q.udsServiceId === "0x2E")) {
            writeQ = it.q;
          }
        }
      }
      if (!readQ && !writeQ) return [];
      const expectedBytes = writeQ?.reqMsg ? Math.floor(writeQ.reqMsg.replace(/\s+/g, "").length / 2) : 0;
      return [
        {
          itemNo: 1,
          nameEn: "Read / Write calibration file (Changed ECU)",
          nameRu: "Считать / записать файл калибровки (замена БУ)",
          udsServiceId: writeQ?.udsServiceId || readQ?.udsServiceId,
          localId: writeQ?.localId || readQ?.localId,
          reqMsg: writeQ?.reqMsg || "",
          fileBackup: {
            ...(readQ ? { readServiceId: readQ.udsServiceId, readLocalId: readQ.localId } : {}),
            ...(writeQ ? { writeServiceId: writeQ.udsServiceId, writeLocalId: writeQ.localId } : {}),
            expectedBytes,
          },
        },
      ];
    }

    function extractFunctionSteps(funcBody, defaultService, isActuator = false) {
      const { groups, byGid } = parseGroups(funcBody);
      // Identify monitor-only groups linked from act_type=1 action items (<group_id>1880001</group_id>)
      const linkedMonitorGids = new Set();
      if (!isActuator) {
        for (const { rawItems } of groups) {
          for (const it of rawItems) {
            if (it.actType === 1 && it.gid && byGid.has(it.gid)) {
              linkedMonitorGids.add(it.gid);
            }
          }
        }
      }

      const WRITE_SIDS = new Set(["0x30", "0x31", "0x3B", "0x2E", "0x2F", "0x14"]);
      const steps = [];
      const seenKeys = new Set();

      for (const { grpId, rawItems } of groups) {
        if (!isActuator && linkedMonitorGids.has(grpId)) continue;
        const executable = rawItems.filter((it) => it.q && it.q.udsServiceId);
        if (executable.length === 0) continue;

        const stopItem = executable.find((it) => it.actType === 2 || it.actType === 4);
        const stopReqHex = stopItem ? buildFullHex(stopItem.q) : "";
        const startItems = executable.filter((it) => it.actType === 1);
        const writeItems = executable.filter(
          (it) => it.actType !== 2 && it.actType !== 3 && it.actType !== 4 && WRITE_SIDS.has(it.q.udsServiceId),
        );
        const actionItems = isActuator
          ? startItems.length > 0
            ? startItems
            : executable.filter((it) => it.actType !== 2 && it.actType !== 3 && it.actType !== 4)
          : startItems.length > 0
            ? startItems
            : writeItems;

        if (actionItems.length > 0) {
          for (const it of actionItems) {
            const hasItemName = it.iid && it.iid !== "0" && itemNames.has(it.iid);
            const tr =
              (hasItemName && itemNames.get(it.iid)) ||
              (it.gid && groupNames.get(it.gid)) ||
              groupNames.get(grpId) || { en: it.iid || grpId, ru: it.iid || grpId };
            if (!tr.en || tr.en === "NON" || HAS_JAPANESE_OR_DEV.test(tr.en) || HAS_JAPANESE_OR_DEV.test(tr.ru)) continue;
            const dedupKey = `${it.q.udsServiceId}:${it.q.localId}:${it.q.reqMsg}:${tr.en}`;
            if (seenKeys.has(dedupKey)) continue;
            seenKeys.add(dedupKey);

            // Attach linked monitor table signals if this action points to a monitor group (e.g. 1880001)
            const monitorSignals = [];
            if (!isActuator && it.gid && byGid.has(it.gid)) {
              for (const mIt of byGid.get(it.gid).rawItems) {
                const sig = toMonitorSignal(mIt, it.gid);
                if (sig) monitorSignals.push(sig);
              }
            }

            steps.push({
              itemNo: it.no,
              groupId: it.gid || grpId || undefined,
              ...(it.actType != null ? { actType: it.actType } : {}),
              nameEn: tr.en,
              nameRu: tr.ru,
              udsServiceId: it.q.udsServiceId || defaultService,
              localId: it.q.localId || null,
              reqMsg: it.q.reqMsg || "",
              ...(stopReqHex ? { stopReqHex } : {}),
              ...(it.q.inputParam ? { inputParam: it.q.inputParam } : {}),
              ...(monitorSignals.length > 0 ? { monitorSignals } : {}),
            });
          }
        }
      }

      // If a Special Function has NO write/trigger actions (e.g., Readiness Test fid=17, IPT fid=4908),
      // collect all its readable signals into a single read-only display table instead of fake Execute buttons.
      if (!isActuator && steps.length === 0) {
        const monitorSignals = [];
        for (const { grpId, rawItems } of groups) {
          for (const it of rawItems) {
            const sig = toMonitorSignal(it, grpId);
            if (sig) monitorSignals.push(sig);
          }
        }
        if (monitorSignals.length > 0) {
          const first = monitorSignals[0];
          steps.push({
            itemNo: 1,
            nameEn: "Read data",
            nameRu: "Считать показания",
            readOnly: true,
            udsServiceId: first.udsServiceId,
            localId: first.localId,
            reqMsg: "",
            monitorSignals,
          });
        }
      }

      return steps;
    }

    const actuatorTests = [];
    for (const actFid of ["48", "60006"]) {
      const fAct = sblock.match(new RegExp(`<function fid="${actFid}">([\\s\\S]*?)<\\/function>`))?.[1] || "";
      if (!fAct) continue;
      actuatorTests.push(...extractFunctionSteps(fAct, actFid === "60006" ? "0x2F" : "0x30", true));
    }

    const specialFunctions = [];
    for (const fm of sblock.matchAll(/<function fid="(\d+)">([\s\S]*?)<\/function>/g)) {
      const fid = fm[1];
      const fidNum = Number(fid);
      if (NON_SPECIAL_FIDS.has(fid) || fidNum % 100 === 49 || fidNum >= 70000) continue;
      const items = fid === "10008" ? extractFileBackupStep(fm[2]) : extractFunctionSteps(fm[2], "0x31");
      if (items.length === 0) continue;
      specialFunctions.push({ fid: fidNum, items });
    }

    profiles[sid] = {
      skey: sid,
      functions,
      dataListCount: dataList.length,
      dataList,
      ...(freezeFrameData.length > 0
        ? { freezeFrameCount: freezeFrameData.length, freezeFrameData }
        : {}),
      actuatorTestCount: actuatorTests.length,
      actuatorTests,
      specialFunctions,
    };
  }

  return {
    exdfFile: entry.file,
    role: entry.role,
    dtcMasterId: entry.dtcMid,
    dtcCount: Object.keys(dtcByMaster[entry.dtcMid] || {}).length,
    availableSkeys,
    profiles,
  };
}

console.log(`4. Parsing ${allTargetExdfs.size} ECU .exdf files...`);
const ecuDefinitions = {};
const exportedDtcMasters = {};
for (const entry of allTargetExdfs.values()) {
  const parsed = parseEcuExdf(entry);
  if (parsed) {
    ecuDefinitions[entry.file] = parsed;
    if (dtcByMaster[entry.dtcMid]) exportedDtcMasters[entry.dtcMid] = dtcByMaster[entry.dtcMid];
    const pSummary = Object.values(parsed.profiles)
      .map((p) => `${p.skey}(DL:${p.dataListCount},Act:${p.actuatorTestCount},Spec:${p.specialFunctions.length})`)
      .join(", ");
    console.log(`  - ${entry.file}: ${pSummary}`);
  }
}

const out = {
  source: "Mitsubishi MUT-III SE",
  generatedAt: new Date().toISOString(),
  encryptionNote: "exdf: bitReverse8(b ^ 0x55)",
  ecusByVehicle,
  ecuDefinitions,
  dtcMasters: exportedDtcMasters,
};

const pretty = process.argv.includes("--pretty");
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, (pretty ? JSON.stringify(out, null, 2) : JSON.stringify(out)) + "\n");
console.log(`Saved ${OUT_FILE} (${(fs.statSync(OUT_FILE).size / (1024 * 1024)).toFixed(2)} MB).`);
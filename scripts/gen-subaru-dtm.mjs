/**
 * Generate expanded SSM4 read-only monitor tables + ALL FCLT PID groups:
 *   node scripts/gen-subaru-dtm.mjs [XML-Databases] [PIDGroups]
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { XMLParser } from "fast-xml-parser";

const DEFAULT_XML = join(homedir(), "Documents/Subaru-SSM4-Decoded/XML-Databases");
const DEFAULT_PG = join(homedir(), "Documents/Subaru-SSM4-Decoded/PIDGroups/NA/Data/PIDGroup");
const VEHICLE_DB = resolve("src/lib/obd/subaru-vehicle-db.generated.json");
const OUTPUT_DTM = resolve("src/lib/obd/subaru-dtm.generated.ts");
const OUTPUT_PG = resolve("src/lib/obd/subaru-pid-groups.generated.json");

const PRIVATE = /\b(?:VIN|password|passcode|PIN code|secret|key ID|security code|seed|IMEI|IMSI|ICCID|MAC address|phone number|GPS current location|latitude|longitude)\b/i;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
  isArray: (name) => ["Pid", "Pattern", "CData", "CommSupport", "VariableLsb"].includes(name),
});

const parseXml = (p) => parser.parse(readFileSync(p, "utf8"));
const num = (s) => (s?.startsWith("$") ? parseInt(s.slice(1), 16) : parseInt(s, 10));
const dec = (s) => {
  const v = Number(s);
  return Number.isInteger(v) ? v : v;
};

function loadWords(dbDir, lang) {
  const doc = parseXml(join(dbDir, `M_${lang}.xml`));
  const rows = Object.values(doc).find((o) => o?.CData)?.CData ?? [];
  const map = new Map();
  for (const r of rows) {
    const id = r["@DicId"];
    if (id) map.set(id, (r["#text"] || "").replace(/\s+/g, " ").trim());
  }
  return map;
}

function readField(prefix, pid, en, ru) {
  const pidNo = pid["@PidNo"] || "";
  // 12000 is an SSM address table; 1-byte local IDs (12072, 12411) are not UDS DIDs.
  if (prefix === 12000 || !/^\$[0-9A-F]{4}$/.test(pidNo)) return null;
  const did = pidNo.slice(1);
  const dispFlag = num(pid["@DispFlag"]);
  const supportFlag = num(pid["@SupportFlag"]);
  if (![1, 3].includes(dispFlag) || !supportFlag) return null;
  if (did.startsWith("F1") || ([12002, 12022, 12041].includes(prefix) && (did.startsWith("00") || did.startsWith("70")))) {
    return null;
  }
  // Allow CommSupport (capability mask, does not affect value decoding), still skip VariableLsb.
  const nonPatternChildren = Object.keys(pid).filter(
    (k) => !k.startsWith("@") && k !== "Pattern" && k !== "CommSupport" && k !== "#text",
  );
  if (nonPatternChildren.length > 0) return null;

  const key = pid["@SignalName"];
  const nameEn = en.get(key);
  if (!nameEn || nameEn === "-" || PRIVATE.test(nameEn)) return null;
  const unitKey = pid["@Unit"] || "";
  if (unitKey && !en.get(unitKey)) return null;

  const frame = num(pid["@ByteLength"]);
  const index = num(pid["@BytePos"]) - 1;
  const pos = num(pid["@BitPos"]);
  const bits = num(pid["@BitSize"]);
  const little = num(pid["@Endian"]);
  const signed = num(pid["@Sign"]);
  if (![0, 1].includes(little) || ![0, 1].includes(signed) || pos < 0 || pos > 7 || bits < 1 || bits > 32) {
    return null;
  }
  const width = Math.floor((7 - pos + bits + 7) / 8);
  const shift = ((pos + 1 - bits) % 8 + 8) % 8;
  if (width > 4 || index < 0 || index + width > frame) return null;
  if (little && width > 1 && bits !== width * 8) return null;

  let method = num(pid["@ConvMethod"]);
  if ((prefix === 12071 || prefix === 12073) && (did === "1028" || did === "1029")) {
    method = 112;
  }
  // ConvMethod 3 and 104 are hex-formatted raw values / bitfields
  if ((method === 3 || method === 104) && bits === width * 8 && !little && !signed) {
    method = 112;
  }
  if (method === 113 && !(prefix === 12073 && did === "1021")) return null;
  if (![1, 2, 22, 112, 113].includes(method)) return null;
  if (method === 112 && (bits !== width * 8 || little)) return null;

  const decimals = num(pid["@Significant"]);
  const lsbDiv = num(pid["@LsbDiv"]);
  if (decimals < 0 || decimals > 8 || !lsbDiv) return null;

  const scale = 10 ** decimals;
  const unitText = (unitKey ? ru.get(unitKey) || en.get(unitKey) : "") || "";
  const fmt = [
    width, shift, bits, signed, little, method === 22 ? 2 : method, unitText,
    num(pid["@LsbMul"]), lsbDiv * scale, num(pid["@Offset"]) / scale,
    decimals, dec(pid["@MinVal"]), dec(pid["@MaxVal"]),
  ];

  const patterns = pid.Pattern ?? [];
  if (method === 1) {
    if (signed || patterns.length === 0) return null;
    const enums = {};
    for (const pat of patterns) {
      const value = num(pat["@Value"]);
      const label = ru.get(pat["@Str"]) || en.get(pat["@Str"]);
      if (!label || value < 0 || value >= 2 ** bits) return null;
      if (enums[value] !== undefined && enums[value] !== label) return null;
      enums[value] = label;
    }
    const fb = pid["@PatternDefault"];
    fmt.push(enums, (fb && (ru.get(fb) || en.get(fb))) || null);
  } else if (method === 22) {
    // Numeric scaling with special sentinel pattern values (e.g. $CCCC = invalid)
    if (patterns.length > 0) {
      const enums = {};
      const range = 2 ** bits;
      for (const pat of patterns) {
        let value = num(pat["@Value"]);
        if (signed && value >= range / 2) value -= range;
        const label = ru.get(pat["@Str"]) || en.get(pat["@Str"]);
        if (label) enums[value] = label;
      }
      if (Object.keys(enums).length > 0) fmt.push(enums, null);
    }
  } else if (patterns.length > 0) {
    return null;
  }

  return [did, index, frame, nameEn, ru.get(key) || nameEn, fmt];
}

function packTable(xmlPath, prefix, en, ru) {
  const doc = parseXml(xmlPath);
  const pids = doc.DataMonitorTable?.Pid ?? [];
  const conditional = new Set(pids.filter((p) => p["@ReplaceId"]).map((p) => p["@PidId"]));
  const fields = new Map();
  const byPid = new Map();
  const conflicts = new Set();

  for (const pid of pids) {
    if (conditional.has(pid["@PidId"])) continue;
    const field = readField(prefix, pid, en, ru);
    if (!field) continue;
    const [did, index, , , , fmt] = field;
    const key = `${did}:${index}:${fmt[0]}:${fmt[1]}:${fmt[2]}`;
    const pidId = pid["@PidId"];
    if (pidId) {
      if (byPid.has(pidId) && byPid.get(pidId) !== key) byPid.set(pidId, null);
      else if (!byPid.has(pidId)) byPid.set(pidId, key);
    }
    const serialized = JSON.stringify(field);
    if (fields.has(key)) {
      if (fields.get(key).serialized !== serialized) conflicts.add(key);
    } else {
      fields.set(key, { field, serialized });
    }
  }

  const formats = new Map();
  const rows = [];
  for (const [key, { field }] of fields) {
    if (conflicts.has(key)) continue;
    const fmtStr = JSON.stringify(field[5]);
    let fmtIdx = formats.get(fmtStr);
    if (fmtIdx === undefined) {
      fmtIdx = formats.size;
      formats.set(fmtStr, fmtIdx);
    }
    rows.push([field[0], field[1], field[2], field[3], field[4], fmtIdx]);
  }
  const formatList = [...formats.keys()].map((f) => JSON.parse(f));
  const cleanByPid = new Map();
  for (const [pidId, key] of byPid) {
    if (key && !conflicts.has(key)) cleanByPid.set(pidId, key);
  }
  return { table: [formatList, rows], byPid: cleanByPid };
}

function collectMonitorGroups(pgRoot, prefix, byPid) {
  const groups = {};
  if (!existsSync(pgRoot)) return groups;
  for (const sub of ["DNOriginal", "Function"]) {
    const dir = join(pgRoot, sub, String(prefix));
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".FCLT.json")).sort()) {
      const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (data.items.length !== data.declaredCount || data.declaredCount !== data.parsedCount) continue;
      const keys = [];
      for (const item of data.items) {
        const key = byPid.get(String(item.itemId));
        if (!key) continue;
        const [did, index, width, shift, bits] = key.split(":");
        if (item.address && item.address !== did) continue;
        keys.push(`${did}:${index}:${width}:${shift}:${2 ** Number(bits) - 1}`);
      }
      const uniqueKeys = [...new Set(keys)];
      const name = file.replace(/\.FCLT\.json$/, "");
      if (uniqueKeys.length >= 2 && !groups[name]) {
        groups[name] = uniqueKeys;
      }
    }
  }
  return groups;
}

function main() {
  const xmlRoot = process.argv[2] || DEFAULT_XML;
  const pgRoot = process.argv[3] || DEFAULT_PG;
  const naDir = join(xmlRoot, "NA/DB");
  const euDir = join(xmlRoot, "EU/DB");

  const en = loadWords(naDir, "English");
  const ru = loadWords(naDir, "Russian");
  if (existsSync(join(euDir, "M_English.xml"))) {
    for (const [k, v] of loadWords(euDir, "English")) if (!en.has(k)) en.set(k, v);
    for (const [k, v] of loadWords(euDir, "Russian")) if (!ru.has(k)) ru.set(k, v);
  }

  const vdb = JSON.parse(readFileSync(VEHICLE_DB, "utf8"));
  const links = new Map();
  for (const block of vdb.blocks) {
    for (const prefix of block.dtm) {
      if (!links.has(prefix)) links.set(prefix, new Set());
      links.get(prefix).add(block.abbr);
      // Preserve original XML ShortName aliases validated by subaru-ssm4-modules.ts
      if (block.abbr === "SMTC") links.get(prefix).add("SMT");
      if (block.abbr === "CCU" && prefix === 12450) links.get(prefix).add("MFD");
    }
  }

  const lines = [
    "// Generated by scripts/gen-subaru-dtm.mjs. Do not edit.",
    "// Serialized by table: avoid eagerly constructing/inferencing thousands of tuples.",
    "export const DTM_TABLES: Readonly<Record<number, readonly [readonly string[], string]>> = {",
  ];

  let totalFields = 0;
  const allGroups = {};
  const emptyTables = [];

  for (const prefix of [...links.keys()].sort((a, b) => a - b)) {
    const fileName = `${prefix}_DTM.xml`;
    const xmlPath = existsSync(join(naDir, fileName))
      ? join(naDir, fileName)
      : existsSync(join(euDir, fileName))
        ? join(euDir, fileName)
        : null;
    if (!xmlPath) continue;
    const { table, byPid } = packTable(xmlPath, prefix, en, ru);
    totalFields += table[1].length;
    if (table[1].length === 0) emptyTables.push(prefix);
    const owners = [...links.get(prefix)].sort();
    lines.push(`  ${prefix}: [${JSON.stringify(owners)}, ${JSON.stringify(JSON.stringify(table))}],`);

    const g = collectMonitorGroups(pgRoot, prefix, byPid);
    if (Object.keys(g).length > 0) allGroups[prefix] = g;
  }
  lines.push("};");

  writeFileSync(OUTPUT_DTM, lines.join("\n") + "\n", "utf8");
  writeFileSync(OUTPUT_PG, JSON.stringify(allGroups, null, 2) + "\n", "utf8");
  console.log(`Generated ${totalFields} DTM fields across ${links.size} tables (empty: ${emptyTables.join(",")})`);
  console.log(
    `Generated PID groups for ${Object.keys(allGroups).length} tables (${Object.values(allGroups).reduce((a, g) => a + Object.keys(g).length, 0)} groups)`,
  );
}

main();

// Generate ACT and UTL procedure catalog from all tables linked in subaru-vehicle-db.generated.json.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { XMLParser } from "fast-xml-parser";

const DEFAULT_XML = join(homedir(), "Documents/Subaru-SSM4-Decoded/XML-Databases");
const VEHICLE_DB = resolve("src/lib/obd/subaru-vehicle-db.generated.json");

const arg = process.argv[2];
const naDir = arg
  ? (existsSync(join(arg, "VehicleSystem.xml")) ? arg : join(arg, "NA/DB"))
  : join(DEFAULT_XML, "NA/DB");
const euDir = existsSync(join(naDir, "../../EU/DB/VehicleSystem.xml"))
  ? join(naDir, "../../EU/DB")
  : null;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
  isArray: (name) => ["Vehicle", "System", "Ecu", "Did", "Utility", "Pattern", "CData"].includes(name),
});

const parseXml = (filePath) => parser.parse(readFileSync(filePath, "utf8"));

function dictionary(language) {
  const map = new Map();
  for (const dir of [naDir, euDir]) {
    if (!dir) continue;
    const p = join(dir, `M_${language}.xml`);
    if (!existsSync(p)) continue;
    const data = parseXml(p);
    const root = Object.values(data).find((o) => o?.CData);
    for (const r of root?.CData ?? []) {
      const id = r["@DicId"];
      if (id && !map.has(id)) {
        map.set(id, (r["#text"] ?? "").replace(/\s+/g, " ").trim());
      }
    }
  }
  return map;
}

const en = dictionary("English");
const ru = dictionary("Russian");

const vdb = JSON.parse(readFileSync(VEHICLE_DB, "utf8"));
const actPrefixes = new Set();
const utlPrefixes = new Set();
for (const block of vdb.blocks) {
  for (const p of block.act ?? []) actPrefixes.add(p);
  for (const p of block.utl ?? []) utlPrefixes.add(p);
}

const catalog = { act: {}, utl: {} };
const excluded = new Set([
  // ECU Info is shown separately.
  "IDS_MENUITEM_23789", "IDS_MENUITEM_23809", "IDS_MENUITEM_27864",
  "IDS_MNUDIC_00018", "IDS_MNUDIC_00187",
]);

function resolveFile(prefix, suffixes) {
  for (const dir of [naDir, euDir]) {
    if (!dir) continue;
    for (const suffix of suffixes) {
      const candidate = join(dir, `${prefix}_${suffix}.xml`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function processTable(prefix, isAct) {
  const filePath = resolveFile(prefix, isAct ? ["ACT"] : ["UTL", "Utility"]);
  if (!filePath) return;
  const items = new Map();

  function add(row, parents = []) {
    if (/^(?:\$)?0+$/.test(row["@DispFlag"] || "")) return;
    const id = row[isAct ? "@SignalName" : "@UtilityName"];
    if (!id || excluded.has(id)) return;
    if (!isAct && (/^1244[0-9]$/.test(String(prefix)) ||
        (/^(1242[15]|12645)$/.test(String(prefix)) && ["IDS_MENUITEM_PARAM_SEL", "IDS_MNUDIC_00094"].includes(id)))) return;
    const name = en.get(id) || ru.get(id);
    if (!name) return;
    if (!isAct && /immobili[sz]er|(?:key|transponder|res cm|telematics cm).*(?:regist|delet|eras)|regist.*(?:key|transponder|res cm|telematics cm)/i.test(name)) return;
    const path = [...parents, id];
    if (row.Did?.length) {
      for (const child of row.Did) add(child, path);
      return;
    }
    const label = (dict) => path.map((key) => dict.get(key) || en.get(key) || ru.get(key)).join(" · ");
    if (isAct) {
      const did = (row["@DidNo"] || "").replace(/^\$/, "").toUpperCase();
      const state = (row["@StateNo"] || "").replace(/^\$/, "").toUpperCase();
      const pats = (row.Pattern ?? []).map((p) => ({
        val: (p["@Value"] || "").replace(/^\$/, "").toUpperCase().padStart(2, "0"),
        en: en.get(p["@Str"]) || "",
      }));
      const offPat =
        pats.find((p) => /^(off|stop|normal|close|unlock|release|disable|0%|0 deg|0\b)/i.test(p.en)) ??
        pats.find((p) => p.val === "00") ??
        pats[0];
      const onPat =
        pats.find((p) => p !== offPat && p.val !== "00") ??
        pats.find((p) => p !== offPat) ??
        pats[pats.length - 1];
      let onHex = "";
      let offHex = "";
      const isNumeric = row["@ConvMethod"] === "2";
      const byteLen = parseInt(row["@ByteLength"] || "1", 10);
      if (/^[0-9A-F]{4}$/.test(did) && !isNumeric && byteLen === 1) {
        if (row["@StartActiveTest"] === "1") {
          onHex = `2F${did}03${onPat?.val || "01"}`;
          offHex = (row["@ReturnControlToECU"] === "1" || row["@StopActiveTest"] === "1")
            ? `2F${did}00`
            : `2F${did}03${offPat?.val || "00"}`;
        } else if (row["@StartRoutine"] === "1") {
          onHex = `3101${did}${onPat?.val || "01"}`;
          offHex = row["@StopRoutine"] === "1" ? `3102${did}` : `3101${did}${offPat?.val || "00"}`;
        }
      }
      const infoKey = row["@Information"];
      const infoRu = (infoKey && (ru.get(infoKey) || en.get(infoKey))) || "";
      const tuple = [label(ru), onHex, offHex, /^[0-9A-F]{4}$/.test(state) ? state : ""];
      if (infoRu) tuple.push(infoRu);
      items.set(label(en), tuple);
    } else {
      items.set(label(en), [label(ru)]);
    }
  }

  const doc = parseXml(filePath);
  const rows = isAct ? doc.ActiveTestTable?.Did : doc.UtilityTable?.Utility;
  for (const row of rows ?? []) add(row);
  if (items.size) {
    catalog[isAct ? "act" : "utl"][prefix] = [...items].map(([k, v]) => [k, ...v]);
  }
}

for (const p of [...actPrefixes].sort((a, b) => a - b)) processTable(p, true);
for (const p of [...utlPrefixes].sort((a, b) => a - b)) processTable(p, false);

if (!catalog.act[12471] || !catalog.utl[12405]) throw new Error("Missing expected SSM4 procedures");
writeFileSync(new URL("../src/lib/obd/subaru-procedures.generated.json", import.meta.url), JSON.stringify(catalog) + "\n");
for (const [kind, db] of Object.entries(catalog)) {
  console.log(kind, Object.keys(db).length, "tables,", Object.values(db).flat().length, "entries");
}

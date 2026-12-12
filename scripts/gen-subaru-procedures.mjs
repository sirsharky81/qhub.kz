// Only labels are imported. An ACT/UTL menu entry is not an executable recipe.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { XMLParser } from "fast-xml-parser";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: node scripts/gen-subaru-procedures.mjs <XML-Databases/NA/DB>");
const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false,
  isArray: (name) => ["Vehicle", "System", "Ecu", "Did", "Utility", "Pattern", "CData"].includes(name),
});
const xml = (file) => parser.parse(readFileSync(join(dir, file), "utf8"));
function dictionary(language) {
  const data = xml(`M_${language}.xml`);
  const root = Object.values(data).find((o) => o.CData);
  return new Map(root.CData.map((r) => [r["@DicId"], (r["#text"] ?? "").replace(/\s+/g, " ").trim()]));
}
const en = dictionary("English");
const ru = dictionary("Russian");
const files = new Set();
for (const vehicle of xml("VehicleSystem.xml").VehicleSystemTable.Vehicle) {
  if (vehicle["@Category3"] !== "3001" || !/\b2[1-5]MY\b.*>\s*SSM4$/.test(vehicle["@Comment"])) continue;
  for (const system of vehicle.System ?? []) {
    for (const ecu of system.Ecu ?? []) {
      for (const key of ["@ActiveTestDb", "@EcuUtilityDb"]) {
        if (!ecu[key]) continue;
        const valid = key === "@ActiveTestDb" ? /^\d+_ACT\.xml$/ : /^\d+_(UTL|Utility)\.xml$/;
        if (!valid.test(ecu[key])) throw new Error(`Invalid ${key}: ${ecu[key]}`);
        files.add(ecu[key]);
      }
    }
  }
}
if (!files.size) throw new Error("No supported NA SSM4 procedures");
const catalog = { act: {}, utl: {} };
const excluded = new Set([
  // ECU Info is shown separately.
  "IDS_MENUITEM_23789", "IDS_MENUITEM_23809", "IDS_MENUITEM_27864",
  "IDS_MNUDIC_00018", "IDS_MNUDIC_00187",
]);
for (const file of [...files].sort()) {
  const prefix = file.split("_")[0];
  const isAct = file.endsWith("_ACT.xml");
  const items = new Map();
  function add(row, parents = []) {
    if (/^(?:\$)?0+$/.test(row["@DispFlag"])) return;
    const id = row[isAct ? "@SignalName" : "@UtilityName"];
    if (!id || excluded.has(id)) return;
    if (!isAct && (/^1244[0-9]$/.test(prefix) ||
        (/^(1242[15]|12645)$/.test(prefix) && ["IDS_MENUITEM_PARAM_SEL", "IDS_MNUDIC_00094"].includes(id)))) return;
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
      if (/^[0-9A-F]{4}$/.test(did)) {
        if (row["@StartActiveTest"] === "1") {
          onHex = `2F${did}03${onPat?.val || "01"}`;
          offHex = row["@ReturnControlToECU"] === "1" ? `2F${did}00` : `2F${did}03${offPat?.val || "00"}`;
        } else {
          onHex = `3101${did}${onPat?.val || "01"}`;
          offHex = row["@StopRoutine"] === "1" ? `3102${did}` : `3101${did}${offPat?.val || "00"}`;
        }
      }
      items.set(label(en), [label(ru), onHex, offHex, /^[0-9A-F]{4}$/.test(state) ? state : ""]);
    } else {
      items.set(label(en), [label(ru)]);
    }
  }
  const doc = xml(file);
  const rows = isAct ? doc.ActiveTestTable.Did : doc.UtilityTable.Utility;
  for (const row of rows ?? []) add(row);
  if (items.size) {
    catalog[isAct ? "act" : "utl"][prefix] = [...items].map(([k, v]) => [k, ...v]);
  }
}
if (!catalog.act[12471] || !catalog.utl[12405]) throw new Error("Missing expected SSM4 procedures");
writeFileSync(new URL("../src/lib/obd/subaru-procedures.generated.json", import.meta.url), JSON.stringify(catalog) + "\n");
for (const [kind, db] of Object.entries(catalog)) {
  console.log(kind, Object.keys(db).length, "tables,", Object.values(db).flat().length, "entries");
}

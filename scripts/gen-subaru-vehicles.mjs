/**
 * Generate the offline SSM4 CAN vehicle index (NA 15-25MY + EU 15-24MY):
 *   node scripts/gen-subaru-vehicles.mjs [XML-Databases]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { XMLParser } from "fast-xml-parser";

const DEFAULT_ROOT = join(homedir(), "Documents/Subaru-SSM4-Decoded/XML-Databases");
const OUTPUT = resolve("src/lib/obd/subaru-vehicle-db.generated.json");

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
  isArray: (name) => ["Vehicle", "System", "Ecu", "VinCode", "Component", "CData"].includes(name),
});

const YEAR_CODE = {
  15: "F", 16: "G", 17: "H", 18: "J", 19: "K", 20: "L",
  21: "M", 22: "N", 23: "P", 24: "R", 25: "S",
};

const NA_COMMON = ["4S4BT", "4S3BW", "4S4WM", "JF2SK", "4S3GKA", "4S3GTA", "JF2GTA", "JF2GTD"];
const NA_LATE = ["4S4BT", "4S3BW", "4S4WM", "JF1VB", "JF1ZD"];
const NA_PREFIXES = {
  F: ["4S4BS", "4S3BN", "JF2SJ", "JF2GP", "JF1VA", "JF1ZC"],
  G: ["4S4BS", "4S3BN", "JF2SJ", "JF2GP", "JF1VA", "JF1ZC"],
  H: ["4S4BS", "4S3BN", "JF2SJ", "JF2GP", "4S3GK", "4S3GT", "JF2GT", "JF1VA", "JF1ZC"],
  J: ["4S4BS", "4S3BN", "JF2SJ", "4S3GK", "4S3GT", "JF2GT", "JF1VA", "JF1ZC"],
  K: ["4S4BS", "4S3BN", "4S4WM", "JF2SK", "4S3GKA", "4S3GTA", "JF2GTA", "JF2GTD", "JF1VA", "JF1ZC"],
  L: ["4S4BT", "4S3BW", "4S4WM", "JF2SK", "4S3GKA", "4S3GTA", "JF2GTA", "JF2GTD", "JF1VA", "JF1ZC"],
  M: [...NA_COMMON, "JF1VA"],
  N: [...NA_COMMON, "JF1VB", "JF1ZD"],
  P: [...NA_COMMON, "JF1VB", "JF1ZD"],
  R: [...NA_LATE, "JF2SK", "4S3GUA", "4S4GUA", "JF1GUA", "JF2GUA"],
  S: ["4S4BT", "4S3BW", "JF2SL"],
};

// EU / CIS / GCC Japanese-built VIN prefixes (JF1*) that do not collide with NA_PREFIXES
const EU_PREFIXES = {
  F: ["JF1BS", "JF1BN", "JF1SJ", "JF1GP", "JF1VM"],
  G: ["JF1BS", "JF1BN", "JF1SJ", "JF1GP", "JF1VM"],
  H: ["JF1BS", "JF1BN", "JF1SJ", "JF1GP", "JF1GT", "JF1GK", "JF1VM"],
  J: ["JF1BS", "JF1BN", "JF1SJ", "JF1GT", "JF1GK", "JF1VM"],
  K: ["JF1BS", "JF1BN", "JF1SK", "JF1GT", "JF1GK", "JF1VM"],
  L: ["JF1BS", "JF1BN", "JF1SK", "JF1GT", "JF1GK", "JF1VM"],
  M: ["JF1BT", "JF1BW", "JF1SK", "JF1GT", "JF1GK", "JF1VN"],
  N: ["JF1BT", "JF1BW", "JF1SK", "JF1GT", "JF1GK", "JF1VN"],
  P: ["JF1BT", "JF1BW", "JF1SK", "JF1GT", "JF1GK", "JF1VN"],
  R: ["JF1BT", "JF1BW", "JF1SK", "JF1GU", "JF1VN"],
};

const DATABASES = {
  dtm: "@DataMonitorDb",
  dtc: "@DtcDb",
  act: "@ActiveTestDb",
  utl: "@EcuUtilityDb",
  ctm: "@UnitCustomizeDb",
};

const EXTRAS = new Set(
  "HPM MFD ALT AWD HPCM DMCM BECM BCCM DM HPC HVB OCPT DCCD DAM IMP BVP ESGW ASC ALW MC AS".split(" "),
);

function parseXml(path) {
  return parser.parse(readFileSync(path, "utf8"));
}

function modelYearCodes(vehicle) {
  if (vehicle["@Category3"] !== "3001") return [];
  const comment = vehicle["@Comment"] || "";
  if (!/>\s*SSM4$/.test(comment)) return [];
  const matches = [...comment.matchAll(/\b(1[5-9]|2[0-5])MY\b/g)];
  if (!matches.length) return [];
  return [...new Set(matches.map((m) => YEAR_CODE[Number(m[1])]))];
}

function parseHexBytes(str) {
  return str.replace(/\$/g, "").split(",").map((x) => parseInt(x.trim(), 16));
}

function matchesVin(mask, pattern, prefix, year) {
  if (mask.length !== 10 || pattern.length !== 10 || mask[9] !== 255) return false;
  for (let i = prefix.length; i < 9; i++) {
    if (mask[i] !== 0) return false;
  }
  const sample = prefix.padEnd(9, " ") + year;
  for (let i = 0; i < 10; i++) {
    if ((sample.charCodeAt(i) & mask[i]) !== pattern[i]) return false;
  }
  return true;
}

function buildBlock(system, components, names, aliases) {
  const short = system["@ShortName"] || (system["@Id"] === "41" ? "IMP" : system["@Id"]);
  const abbr = aliases[short] || short;
  const targets = new Map();
  for (const ecu of system.Ecu ?? []) {
    const component = components.get(ecu["@ComponentId"]);
    if (!component || component["@CommandDll"] === "CMD_SsmKwp.dll") continue;
    const tx = component.EcuAddress?.["@Id"]?.replace(/^\$/, "").toUpperCase() || "";
    const rx = component.ToolAddress?.["@Id"]?.replace(/^\$/, "").toUpperCase() || "";
    if (tx.length !== 3 || rx.length !== 3 || Math.max(parseInt(tx, 16), parseInt(rx, 16)) > 0x7ff) {
      continue;
    }
    const nta = (component["@N_TA"] || "").replace(/^\$/, "").toUpperCase();
    const tKey = `${tx}:${rx}:${nta}`;
    let dbs = targets.get(tKey);
    if (!dbs) {
      dbs = { tx, rx, nta, dtm: [], dtc: [], act: [], utl: [], ctm: [] };
      targets.set(tKey, dbs);
    }
    for (const [key, attr] of Object.entries(DATABASES)) {
      const val = ecu[attr];
      if (val) {
        const num = parseInt(val.split("_")[0], 10);
        if (!Number.isNaN(num) && !dbs[key].includes(num)) dbs[key].push(num);
      }
    }
  }
  if (targets.size === 0) return null;
  const agg = { dtm: [], dtc: [], act: [], utl: [], ctm: [] };
  const targetList = [];
  for (const entry of targets.values()) {
    const addr = { txHex: entry.tx, rxHex: entry.rx };
    if (entry.nta) addr.nTaHex = entry.nta;
    targetList.push(addr);
    for (const k of Object.keys(agg)) {
      for (const v of entry[k]) {
        if (!agg[k].includes(v)) agg[k].push(v);
      }
    }
  }
  const block = { abbr, targets: targetList, ...agg };
  if (EXTRAS.has(abbr) || abbr !== short) {
    const en = names.nameEn.get(system["@Name"]);
    const ru = names.nameRu.get(system["@Name"]);
    if (en) block.nameEn = en;
    if (ru) block.nameRu = ru;
  }
  return block;
}

function loadRegion(dbDir) {
  const vehicles = parseXml(join(dbDir, "VehicleSystem.xml")).VehicleSystemTable.Vehicle ?? [];
  const compRoot = parseXml(join(dbDir, "Component.xml"));
  const compList = Object.values(compRoot).find((o) => o?.Component)?.Component ?? [];
  const components = new Map(compList.map((c) => [c["@Id"], c]));
  const loadNames = (lang) => {
    const doc = parseXml(join(dbDir, `M_${lang}.xml`));
    const rows = Object.values(doc).find((o) => o?.CData)?.CData ?? [];
    const map = new Map();
    for (const r of rows) {
      if (r["@DicId"]?.startsWith("IDS_SYSDIC_")) {
        map.set(r["@DicId"], (r["#text"] || "").trim());
      }
    }
    return map;
  };
  return {
    vehicles,
    components,
    names: { nameEn: loadNames("English"), nameRu: loadNames("Russian") },
  };
}

function main() {
  const rootArg = process.argv[2] || DEFAULT_ROOT;
  const naDir = existsSync(join(rootArg, "NA/DB/VehicleSystem.xml"))
    ? join(rootArg, "NA/DB")
    : rootArg;
  const euDir = existsSync(join(rootArg, "EU/DB/VehicleSystem.xml"))
    ? join(rootArg, "EU/DB")
    : join(naDir, "../../EU/DB");

  const blocks = [];
  const blockIndex = new Map();
  const profiles = {};
  const lookup = {};

  function addBlock(row) {
    const key = JSON.stringify(row);
    let idx = blockIndex.get(key);
    if (idx === undefined) {
      idx = blocks.length;
      blocks.push(row);
      blockIndex.set(key, idx);
    }
    return idx;
  }

  function ingestRegion(regionTag, dbDir, prefixTable, idPrefix = "") {
    if (!existsSync(join(dbDir, "VehicleSystem.xml"))) return;
    const { vehicles, components, names } = loadRegion(dbDir);
    for (const vehicle of vehicles) {
      const years = modelYearCodes(vehicle);
      if (!years.length) continue;
      const codes = (vehicle.VinCode ?? []).map((c) => [
        parseHexBytes(c["@VinMask"]),
        parseHexBytes(c["@VinPtn"]),
      ]);
      const keys = [];
      for (const year of years) {
        const prefixes = prefixTable[year] ?? [];
        for (const p of prefixes) {
          const fullKey = year + p;
          if (lookup[fullKey]) continue;
          if (codes.some(([m, ptn]) => matchesVin(m, ptn, p, year))) {
            keys.push(fullKey);
          }
        }
      }
      if (!keys.length) continue;

      const systems = vehicle.System ?? [];
      const aliases = { SMT: "SMTC", INF: "CCU" };
      if (!systems.some((s) => ["CCU", "INF"].includes(s["@ShortName"]))) {
        aliases.MFD = "CCU";
      }
      const rows = [];
      const seenAbbr = new Set();
      for (const s of systems) {
        const row = buildBlock(s, components, names, aliases);
        if (!row || seenAbbr.has(row.abbr)) continue;
        seenAbbr.add(row.abbr);
        rows.push(row);
      }
      if (!rows.length) continue;

      let profileId = `${idPrefix}${vehicle["@Id"]}`;
      if (profiles[profileId]) {
        // Distinguish duplicate Vehicle Id in EU (e.g. different years/regions)
        profileId = `${idPrefix}${vehicle["@Id"]}_${years[0]}`;
      }
      if (!profiles[profileId]) {
        profiles[profileId] = rows.map(addBlock);
      }
      for (const k of keys) {
        lookup[k] = profileId;
      }
    }
  }

  // 1. NA 21-25MY first (preserves exact existing IDs and lookups)
  ingestRegion("NA", naDir, {
    M: NA_PREFIXES.M, N: NA_PREFIXES.N, P: NA_PREFIXES.P, R: NA_PREFIXES.R, S: NA_PREFIXES.S,
  }, "");
  // 2. NA 15-20MY
  ingestRegion("NA", naDir, {
    F: NA_PREFIXES.F, G: NA_PREFIXES.G, H: NA_PREFIXES.H, J: NA_PREFIXES.J, K: NA_PREFIXES.K, L: NA_PREFIXES.L,
  }, "");
  // 3. EU 15-24MY (JF1* models not covered by NA)
  ingestRegion("EU", euDir, EU_PREFIXES, "eu_");

  const compact = (v) => JSON.stringify(v);
  const lines = [
    "{",
    `  "lookup":${compact(lookup)},`,
    `  "profiles":${compact(profiles)},`,
    '  "blocks":[',
    blocks.map((b) => "    " + compact(b)).join(",\n"),
    "  ]",
    "}",
  ];
  writeFileSync(OUTPUT, lines.join("\n") + "\n", "utf8");
  console.log(
    `Generated ${Object.keys(lookup).length} VIN rules / ${Object.keys(profiles).length} profiles / ${blocks.length} unique blocks`,
  );
}

main();

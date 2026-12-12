// Import the plain SSM4 lists into a NEW snapshot. Never load DLLs or modify
// the installed databases. Unknown files are listed, not treated as plaintext.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { XMLValidator } from "fast-xml-parser";

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    if (entry.isFile()) yield path;
  }
}

// UTF-16LE length-prefixed records from tools/decode-all-pidgroups.mjs.
// Require a complete declared list, not a partial run of plausible addresses.
export function parseGroup(b) {
  const end = b.length - 26;
  if (end < 16 || !b.subarray(end).equals(Buffer.from("00".repeat(16) + "04" + "00".repeat(9), "hex"))) return null;
  const header = b.length - b.readUInt32LE(0);
  if (![6, 8, 16].includes(header)) return null;
  let pos = b.readUInt32LE(6) + header + 8;
  if (pos < 16 || pos % 2 || pos >= end) return null;
  const declaredCount = b.readUInt16LE(pos - 2);
  if (!declaredCount || declaredCount >= 2000) return null;
  const items = [];
  function string() {
    if (pos + 2 > end) return null;
    const len = b.readUInt16LE(pos);
    pos += 2;
    if (len % 2 || pos + len > end) return null;
    pos += len;
    const text = b.toString("utf16le", pos - len, pos);
    return /[\0\ufffd]/.test(text) ? null : text;
  }
  while (items.length < declaredCount) {
    const labelJa = string(), reference = string(), unit = string();
    if (!labelJa || reference === null || unit === null || pos + 8 > end) return null;
    // Some FACL labels start with an address, others carry no address at all.
    // Preserve those rows, but do not infer a DID from a label or itemId.
    const address = /^\$([0-9a-f]{2,8})(?::.*)?$/i.exec(reference)?.[1].toUpperCase() ?? null;
    const itemId = b.readUInt16LE(pos);
    items.push({
      index: items.length, labelJa, address, itemId,
      itemIdHex: itemId.toString(16).toUpperCase().padStart(4, "0"),
      flag: b.readUInt16LE(pos + 4), reserved: b.readUInt16LE(pos + 2), reserved2: b.readUInt16LE(pos + 6),
      ...(reference && reference !== `$${address}` ? { reference } : {}),
      ...(unit ? { unit } : {}),
    });
    pos += 8;
  }
  return pos === end ? { declaredCount, parsedCount: items.length, fileLength: b.length, items } : null;
}

function save(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flag: "wx" });
}

function plainXml(bytes) {
  const wide = bytes[0] === 255 && bytes[1] === 254 || bytes[0] === 60 && bytes[1] === 0;
  const encoding = wide ? "utf16le" : "utf8";
  if (!/^\s*</.test(bytes.toString(encoding, 0, 128))) return null;
  const text = bytes.toString(encoding).replace(/^\uFEFF/, "");
  if (/[\0\ufffd]|<!DOCTYPE/i.test(text) || XMLValidator.validate(text) !== true) return null;
  return text.replace(/^(<\?xml[^>]*encoding=["'])UTF-16(?:LE)?/i, "$1utf-8");
}

function snapshot(root, previous, output) {
  if (!existsSync(join(root, "NA/DB/VehicleSystem.xml")) || !existsSync(join(previous, "XML-Databases/NA/DB/VehicleSystem.xml"))) {
    throw new Error("Expected SUBARU installation and previous decoded archive");
  }
  if (existsSync(output) || !relative(root, output).startsWith("..") && !/^[A-Z]:/i.test(relative(root, output))) {
    throw new Error("Use a new snapshot outside the SSM4 installation");
  }
  const files = [];
  const summary = {};
  const regions = {};
  for (const file of walk(root)) {
    if (!/\.(xml|facl|fclt|dll|mlw|mhz)$/i.test(file)) continue;
    const path = relative(root, file).replaceAll("\\", "/");
    const region = path.split("/")[0];
    const bytes = readFileSync(file);
    const row = {
      path, bytes: bytes.length, modified: statSync(file).mtime.toISOString().slice(0, 10),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    if (/\.xml$/i.test(path)) {
      const xml = plainXml(bytes);
      row.status = xml ? "plainXml" : "unreadableXml";
      if (xml) save(join(output, "XML-Databases", path), xml);
    } else if (/\.(?:facl|fclt)$/i.test(path)) {
      const list = parseGroup(bytes);
      row.status = "unparsedList";
      if (list) {
        const old = join(previous, "PIDGroups", `${path}.json`);
        row.status = !existsSync(old) ? "newList" :
          JSON.stringify(JSON.parse(readFileSync(old, "utf8")).items) === JSON.stringify(list.items)
            ? "sameList" : "changedList";
        row.items = list.items.length;
        const dest = join(output, "PIDGroups", path);
        save(`${dest}.json`, JSON.stringify({ source: file, ...list }, null, 2));
        const csv = list.items.map(({ index, address, itemIdHex, flag, labelJa }) =>
          [index, address, itemIdHex, flag, `"${labelJa.replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`].join(","));
        save(`${dest}.csv`, "\uFEFFindex,address,itemIdHex,flag,labelJa\n" + csv.join("\n"));
      }
    } else {
      row.status = "libraryInventory";
    }
    files.push(row);
    summary[row.status] = (summary[row.status] ?? 0) + 1;
    const counts = regions[region] ??= {};
    counts[row.status] = (counts[row.status] ?? 0) + 1;
  }
  save(join(output, "manifest.json"), JSON.stringify({ summary, regions, files }, null, 2));
  console.log({ summary, regions, naVehicle: files.find((r) => r.path === "NA/DB/VehicleSystem.xml") });
  console.log("Incomplete lists (examples):", files.filter((r) => r.status === "unparsedList").slice(0, 3));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 5) throw new Error("Usage: node scripts/import-subaru-open.mjs <SUBARU> <previous archive> <new snapshot>");
  snapshot(...process.argv.slice(2).map((p) => resolve(p)));
}

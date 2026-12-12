"""Build NA SSM4 read-only monitor tables: python scripts/gen-subaru-dtm.py [DB]."""

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET

from subaru_na import model_year


DEFAULT_DB = Path.home() / "Documents/Subaru-SSM4-Decoded/XML-Databases/NA/DB"
OUTPUT = Path(__file__).resolve().parents[1] / "src/lib/obd/subaru-dtm.generated.ts"
PRIVATE = re.compile(
    r"\b(?:VIN|password|passcode|PIN code|secret|key ID|security code|seed|IMEI|"
    r"IMSI|ICCID|MAC address|phone number|GPS current location|latitude|longitude)\b", re.I
)


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def number(s):
    return int(s[1:], 16) if s.startswith("$") else int(s)


def decimal(s):
    value = float(s)
    return int(value) if value.is_integer() else value


def linked_tables(db):
    links = defaultdict(set)
    for vehicle in ET.parse(db / "VehicleSystem.xml").iter("Vehicle"):
        if not model_year(vehicle):
            continue
        for system in vehicle.findall("System"):
            for ecu in system.findall("Ecu[@DataMonitorDb]"):
                link = ecu.attrib["DataMonitorDb"]
                if not re.fullmatch(r"\d+_DTM\.xml", link):
                    raise ValueError(f"Unexpected monitor table: {link}")
                links[int(link.split("_")[0])].add(system.attrib["ShortName"])
    if not links:
        raise ValueError("No supported NA SSM4 monitor tables found")
    return links


def words(path):
    return {e.attrib["DicId"]: " ".join((e.text or "").split()) for e in ET.parse(path).iter("CData")}


def read_field(prefix, pid, en, ru):
    a = pid.attrib
    # 12000 is an SSM address table. One-byte local identifiers (12072,
    # 12411) are not UDS DIDs either. Never pad them to invent a 22 request.
    if prefix == 12000 or not re.fullmatch(r"\$[0-9A-F]{4}", a.get("PidNo", "")):
        return
    did = a["PidNo"][1:]
    if number(a["DispFlag"]) not in (1, 3) or not number(a["SupportFlag"]):
        return
    # Exclude identification records and duplicate OBD/alternative PID banks.
    if did.startswith("F1") or (prefix in (12002, 12022, 12041) and did.startswith(("00", "70"))):
        return
    if any(child.tag != "Pattern" for child in pid):
        return  # VariableLsb and CommSupport require other ECU information.
    key = a["SignalName"]
    name = en.get(key)
    if not name or name == "-" or PRIVATE.search(name):
        return
    unit = a.get("Unit", "")
    if unit and not en.get(unit):
        return
    frame, index = number(a["ByteLength"]), number(a["BytePos"]) - 1
    pos, bits = number(a["BitPos"]), number(a["BitSize"])
    little, signed = number(a["Endian"]), number(a["Sign"])
    if little not in (0, 1) or signed not in (0, 1) or not 0 <= pos <= 7 or not 1 <= bits <= 32:
        return
    # BytePos is one-based. BitPos identifies the field's high bit in
    # its first byte, not a right shift (7/3 is bits 7..5; 4/29 is 28..0).
    width = (7 - pos + bits + 7) // 8
    shift = (pos + 1 - bits) % 8
    if width > 4 or index < 0 or index + width > frame:
        return
    if little and width > 1 and bits != width * 8:
        return  # No verified packing rule for partial little-endian words.
    method = number(a["ConvMethod"])
    if prefix in (12071, 12073) and did in ("1028", "1029"):
        method = 112  # The legacy 24-bit IDs are shown in hex too.
    if method == 113 and (prefix, did) != (12073, "1021"):
        return
    if method not in (1, 2, 112, 113) or (method == 112 and (bits != width * 8 or little)):
        return
    decimals = number(a["Significant"])
    if not 0 <= decimals <= 8 or not number(a["LsbDiv"]):
        return
    # SSM4 applies Significant to the offset as well as the gain.
    scale = 10 ** decimals
    fmt = [width, shift, bits, signed, little, method, ru.get(unit) or en.get(unit, ""),
           number(a["LsbMul"]), number(a["LsbDiv"]) * scale, number(a["Offset"]) / scale,
           decimals, decimal(a["MinVal"]), decimal(a["MaxVal"])]
    if method == 1:
        enums = {}
        for pattern in pid:
            value = number(pattern.attrib["Value"])
            label = ru.get(pattern.get("Str")) or en.get(pattern.get("Str"))
            if not label or not 0 <= value < 2**bits or enums.setdefault(value, label) != label:
                return
        if not enums or signed:
            return
        fallback = a.get("PatternDefault")
        fmt.extend([enums, ru.get(fallback) or en.get(fallback)])
    elif len(pid):
        return
    return [did, index, frame, name, ru.get(key) or name, fmt]


def pack_table(db, prefix, en, ru):
    pids = ET.parse(db / f"{prefix}_DTM.xml").findall("Pid")
    # A replacement can remove another row by PidId without a PidNo.
    conditional = {p.get("PidId") for p in pids if p.get("ReplaceId")}
    fields, by_pid = {}, {}
    conflicts = set()
    for pid in pids:
        if pid.get("PidId") in conditional:
            continue
        field = read_field(prefix, pid, en, ru)
        if field is None:
            continue
        did, index, _, _, _, fmt = field
        key = did, index, *fmt[:3]
        pid_id = pid.get("PidId")
        if pid_id and by_pid.setdefault(pid_id, key) != key:
            by_pid[pid_id] = None
        if fields.setdefault(key, field) != field:
            conflicts.add(key)
    # Store formats only once per table (e.g. hundreds of battery cells).
    formats, rows = {}, []
    for key, field in fields.items():
        if key not in conflicts:
            fmt = compact(field[-1])
            rows.append([*field[:-1], formats.setdefault(fmt, len(formats))])
    return [[json.loads(f) for f in formats], rows], {
        pid: key for pid, key in by_pid.items() if key and key not in conflicts
    }


def monitor_groups(root, prefix, fields):
    # Only named engine/transmission monitor lists for the same DTM prefix.
    # Never build a request or derive a signal decoder from a list.
    groups = {}
    for path in sorted(root.glob(f"*/{prefix}/*.FCLT.json")):
        data = json.loads(path.read_text(encoding="utf8"))
        if not (len(data["items"]) == data["declaredCount"] == data["parsedCount"]):
            raise ValueError(f"Incomplete list: {path}")
        keys = []
        for item in data["items"]:
            key = fields.get(str(item["itemId"]))
            if not key or item["address"] != key[0]:
                continue
            did, index, width, shift, bits = key
            keys.append(f"{did}:{index}:{width}:{shift}:{2**bits - 1}")
        name = path.name.removesuffix(".FCLT.json")
        if keys and keys not in groups.values():
            if name in groups:
                raise ValueError(f"Conflicting group: {path}")
            groups[name] = list(dict.fromkeys(keys))
    return groups


def main(db, pid_groups):
    links = linked_tables(db)
    en, ru = words(db / "M_English.xml"), words(db / "M_Russian.xml")
    lines = [
        "// Generated by scripts/gen-subaru-dtm.py. Do not edit.",
        "// Serialized by table: avoid eagerly constructing/inferencing thousands of tuples.",
        "export const DTM_TABLES: Readonly<Record<number, readonly [readonly string[], string]>> = {",
    ]
    counts, groups = Counter(), {}
    for prefix in sorted(links):
        table, fields = pack_table(db, prefix, en, ru)
        if pid_groups and prefix in (12002, 12022):
            groups[prefix] = monitor_groups(pid_groups, prefix, fields)
            if not groups[prefix]:
                raise ValueError(f"No compatible monitor lists for {prefix} in {pid_groups}")
        counts[prefix] = len(table[1])
        lines.append(f"  {prefix}: [{compact(sorted(links[prefix]))}, {compact(compact(table))}],")
    lines.append("};")
    if pid_groups:
        if set(groups) != {12002, 12022}:
            raise ValueError("Incomplete engine/transmission monitor tables")
        output = OUTPUT.with_name("subaru-pid-groups.generated.json")
        output.write_bytes((json.dumps(groups, indent=2) + "\n").encode())
        print({p: {k: len(v) for k, v in g.items()} for p, g in groups.items()})
    OUTPUT.write_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    print(f"{sum(counts.values())} fields from {len(links)} linked tables; empty:",
          [prefix for prefix, count in counts.items() if not count])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("db", nargs="?", type=Path, default=DEFAULT_DB)
    parser.add_argument("--pid-groups", type=Path, help="Snapshot PIDGroups/NA/Data/PIDGroup")
    args = parser.parse_args()
    main(args.db, args.pid_groups)

"""Generate the offline NA SSM4 CAN index: python scripts/gen-subaru-vehicles.py [NA/DB]."""

import argparse
import json
from pathlib import Path
import xml.etree.ElementTree as ET

from subaru_na import model_year


DEFAULT_DB = Path.home() / "Documents/Subaru-SSM4-Decoded/XML-Databases/NA/DB"
OUTPUT = Path(__file__).resolve().parents[1] / "src/lib/obd/subaru-vehicle-db.generated.json"

# VinCode omits WMI and sometimes masks only a single model letter (e.g. V*, S*, W*).
# Intersect it with known NA chassis/year combinations, never expand a wildcard.
COMMON = ("4S4BT", "4S3BW", "4S4WM", "JF2SK", "4S3GKA", "4S3GTA", "JF2GTA", "JF2GTD")
LATE = ("4S4BT", "4S3BW", "4S4WM", "JF1VB", "JF1ZD")
PREFIXES = {
    "M": (*COMMON, "JF1VA"),
    "N": (*COMMON, "JF1VB", "JF1ZD"),
    "P": (*COMMON, "JF1VB", "JF1ZD"),
    "R": (*LATE, "JF2SK", "4S3GUA", "4S4GUA", "JF1GUA", "JF2GUA"),
    "S": ("4S4BT", "4S3BW", "JF2SL"),
}
DATABASES = {
    "dtm": "DataMonitorDb", "dtc": "DtcDb", "act": "ActiveTestDb",
    "utl": "EcuUtilityDb", "ctm": "UnitCustomizeDb",
}
EXTRAS = set(
    "HPM MFD ALT AWD HPCM DMCM BECM BCCM DM HPC HVB OCPT DCCD DAM IMP BVP ESGW ASC ALW MC AS".split()
)


def matches(mask, pattern, prefix, year):
    if len(mask) != 10 or len(pattern) != 10 or mask[9] != 255 or any(mask[len(prefix):9]):
        return False
    sample = (prefix.ljust(9) + year).encode("ascii")
    return all(a & m == b for a, m, b in zip(sample, mask, pattern))


def vehicle_keys(vehicle):
    year = model_year(vehicle)
    if not year:
        return []
    codes = [tuple(bytes.fromhex(code.attrib[k].replace("$", "").replace(",", " "))
                   for k in ("VinMask", "VinPtn")) for code in vehicle.findall("VinCode")]
    prefixes = list(PREFIXES[year])
    return [year + p for p in dict.fromkeys(prefixes)
            if any(matches(mask, pattern, p, year) for mask, pattern in codes)]


def build_block(system, components, names, aliases):
    # The unnamed impact sensor (system 41) has its own address and utility.
    short = system.attrib["ShortName"] or {"41": "IMP"}[system.attrib["Id"]]
    abbr = aliases.get(short, short)
    targets = {}
    for ecu in system.findall("Ecu"):
        component = components[ecu.attrib["ComponentId"]]
        if component.attrib["CommandDll"] == "CMD_SsmKwp.dll":
            continue  # Not CAN: 21MY WRX also lists K-line engine addresses.
        tx, rx = (component.find(tag).attrib["Id"].lstrip("$").upper()
                  for tag in ("EcuAddress", "ToolAddress"))
        if not (len(tx) == len(rx) == 3 and max(int(tx, 16), int(rx, 16)) <= 0x7FF):
            raise ValueError(f"Unexpected CAN addresses: {tx}, {rx}")
        nta = component.get("N_TA", "").lstrip("$").upper()
        dbs = targets.setdefault((tx, rx, nta), {k: [] for k in DATABASES})
        for key, field in DATABASES.items():
            if ecu.get(field):
                value = int(ecu.attrib[field].split("_")[0])
                if value not in dbs[key]:
                    dbs[key].append(value)

    dbs = {k: [] for k in DATABASES}
    for other in targets.values():
        for k, vals in other.items():
            for v in vals:
                if v not in dbs[k]:
                    dbs[k].append(v)
    block = {"abbr": abbr, "targets": [], **dbs}
    for tx, rx, nta in targets:
        address = {"txHex": tx, "rxHex": rx}
        if nta:
            address["nTaHex"] = nta
        block["targets"].append(address)
    if abbr in EXTRAS or abbr != short:
        for key, dictionary in names.items():
            label = dictionary.get(system.attrib["Name"])
            if label:
                block[key] = label
    return block


def generate(db):
    vehicles = ET.parse(db / "VehicleSystem.xml").getroot()
    components = {c.attrib["Id"]: c for c in ET.parse(db / "Component.xml").getroot()}
    names = {}
    for key, lang in (("nameEn", "English"), ("nameRu", "Russian")):
        names[key] = {entry.get("DicId"): entry.text for entry in
                      ET.parse(db / f"M_{lang}.xml").getroot()
                      if entry.get("DicId", "").startswith("IDS_SYSDIC_")}

    blocks, profiles, lookup = [], {}, {}
    for vehicle in vehicles.findall("Vehicle"):
        keys = vehicle_keys(vehicle)
        if not keys:
            continue
        profile = vehicle.attrib["Id"]
        if profile in profiles:
            raise ValueError(f"Duplicate vehicle ID {profile}")
        for key in keys:
            if key in lookup:
                raise ValueError(f"Ambiguous VIN rule {key}")
            lookup[key] = profile
        systems = vehicle.findall("System")
        aliases = {"SMT": "SMTC", "INF": "CCU"}
        # Some platforms have BOTH a standalone display and a cockpit ECU.
        if not any(s.get("ShortName") in ("CCU", "INF") for s in systems):
            aliases["MFD"] = "CCU"
        rows = [build_block(s, components, names, aliases) for s in systems]
        if not rows or len({row["abbr"] for row in rows}) != len(rows):
            raise ValueError(f"Empty or duplicate systems in {profile}")
        profiles[profile] = []
        for row in rows:
            if row not in blocks:
                blocks.append(row)
            profiles[profile].append(blocks.index(row))
    required = {year + prefix for year in "MN" for prefix in PREFIXES[year]}
    if not required.issubset(lookup) or len({lookup[key] for key in required}) != 13:
        raise ValueError(f"Incomplete NA 21/22MY VIN index: {lookup}")
    return {"lookup": lookup, "profiles": profiles, "blocks": blocks}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("db", nargs="?", type=Path, default=DEFAULT_DB)
    data = generate(parser.parse_args().db)
    # One line per distinct block for reviewable diffs.
    def compact(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    lines = ['{', '  "lookup":' + compact(data["lookup"]) + ',',
             '  "profiles":' + compact(data["profiles"]) + ',', '  "blocks":[']
    lines.append(",\n".join("    " + compact(block) for block in data["blocks"]))
    OUTPUT.write_bytes(("\n".join(lines) + "\n  ]\n}\n").encode("utf-8"))
    print(f"Generated {len(data['profiles'])} profiles / {len(data['blocks'])} unique blocks")

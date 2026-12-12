"""Check SSM4 imports with synthetic data, without a local SSM4 installation."""

from pathlib import Path
from runpy import run_path
import unittest
import xml.etree.ElementTree as ET


vehicle_keys = run_path(str(Path(__file__).with_name("gen-subaru-vehicles.py")))["vehicle_keys"]


def vehicle(year, vin_code, prefix="...BT"):
    row = ET.Element("Vehicle", Category3="3001", Comment=f"Test > {year}MY > SSM4")
    chars = prefix.ljust(9, ".") + vin_code
    ET.SubElement(row, "VinCode",
                  VinMask=",".join("$00" if c == "." else "$FF" for c in chars),
                  VinPtn=",".join("$00" if c == "." else f"${ord(c):02X}" for c in chars))
    return row


class VehicleRules(unittest.TestCase):
    def test_year_must_match_both_fields(self):
        for year, code in enumerate("MNPRS", 21):
            self.assertEqual(vehicle_keys(vehicle(year, code)), [code + "4S4BT"])
            self.assertEqual(vehicle_keys(vehicle(year + 1, code)), [])
        self.assertEqual(vehicle_keys(vehicle(26, "T")), [])

    def test_does_not_expand_unverified_variants(self):
        self.assertEqual(vehicle_keys(vehicle(24, "R", "...B.")), [])
        self.assertEqual(vehicle_keys(vehicle(24, "R", "...GUA")), [])
        self.assertEqual(vehicle_keys(vehicle(24, "R", "JF2GUA")), ["RJF2GUA"])
        self.assertEqual(vehicle_keys(vehicle(23, "P", "...GTD")), ["PJF2GTD"])
        self.assertEqual(vehicle_keys(vehicle(25, "S", "...SL")), ["SJF2SL"])
        self.assertEqual(vehicle_keys(vehicle(24, "R", "...SL")), [])
        other = vehicle(24, "R")
        other.set("Category3", "3002")
        self.assertEqual(vehicle_keys(other), [])


if __name__ == "__main__":
    unittest.main()

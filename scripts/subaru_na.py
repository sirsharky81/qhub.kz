"""Select supported SSM4 North American model years in a decoded export."""

import re


def model_year(vehicle):
    if vehicle.get("Category3") != "3001":
        return None
    match = re.search(r"\b2([1-5])MY\b.*>\s*SSM4$", vehicle.get("Comment", ""))
    return "MNPRS"[int(match[1]) - 1] if match else None

import data from "./subaru-vehicle-db.generated.json";

/** Candidate systems for a model/year, not a list of confirmed installed ECUs. */
export interface SubaruDbBlock {
  abbr: string;
  targets: readonly { txHex: string; rxHex: string; nTaHex?: string }[];
  dtm: readonly number[];
  dtc: readonly number[];
  act: readonly number[];
  utl: readonly number[];
  ctm: readonly number[];
  nameRu?: string;
  nameEn?: string;
}

const lookup: Readonly<Record<string, string>> = data.lookup;
const profiles = new Map<string, readonly SubaruDbBlock[]>(
  Object.entries(data.profiles).map(([id, indices]) => [id, indices.map((i) => data.blocks[i])]),
);

const VIN_YEAR_CODE_MAP: Record<string, number> = {
  F: 2015,
  G: 2016,
  H: 2017,
  J: 2018,
  K: 2019,
  L: 2020,
  M: 2021,
  N: 2022,
  P: 2023,
  R: 2024,
  S: 2025,
  T: 2026,
};

function lookupKeyForVehicleModelYear(
  vehicleId?: string | null,
  modelYear?: number | null,
): string | null {
  if (!vehicleId || modelYear == null) return null;
  const yearLetter = Object.entries(VIN_YEAR_CODE_MAP).find(([, yr]) => yr === modelYear)?.[0];
  switch (vehicleId) {
    case "bt-outback-sgp":
      if (modelYear <= 2020) return "L4S4BT";
      if (modelYear === 2021) return "M4S4BT";
      if (modelYear === 2022) return "N4S4BT";
      if (modelYear === 2023) return "P4S4BT";
      if (modelYear === 2024) return "R4S4BT";
      return "S4S4BT";
    case "bs-outback-bn":
      return yearLetter && "FGHJK".includes(yearLetter) ? `${yearLetter}4S4BS` : "K4S4BS";
    case "sk-forester-sgp":
      if (modelYear <= 2019) return "KJF2SK";
      if (modelYear === 2020) return "LJF2SK";
      if (modelYear === 2021) return "MJF2SK";
      if (modelYear === 2022) return "NJF2SK";
      if (modelYear === 2023) return "PJF2SK";
      if (modelYear === 2024) return "RJF2SK";
      return "SJF2SL";
    case "sj-forester":
      return yearLetter && "FGHJ".includes(yearLetter) ? `${yearLetter}JF2SJ` : "JJF2SJ";
    case "gu-crosstrek-sgp":
      return modelYear >= 2025 ? "S4S4GUA" : "R4S4GUA";
    case "gt-xv-impreza-sgp":
      if (modelYear === 2017) return "H4S3GT";
      if (modelYear === 2018) return "J4S3GT";
      if (modelYear === 2019) return "K4S3GTA";
      if (modelYear === 2020) return "L4S3GTA";
      if (modelYear === 2021) return "M4S3GTA";
      if (modelYear === 2022) return "N4S3GTA";
      if (modelYear === 2023) return "P4S3GTA";
      if (modelYear === 2024) return "R4S4GUA";
      return "S4S4GUA";
    case "gp-xv-impreza":
      return yearLetter && "FGH".includes(yearLetter) ? `${yearLetter}JF2GP` : "HJF2GP";
    case "vb-wrx-sgp":
      if (modelYear <= 2022) return "NJF1VB";
      if (modelYear === 2023) return "PJF1VB";
      if (modelYear === 2024) return "RJF1VB";
      return "SJF1VB";
    case "vn-levorg-sgp":
      return yearLetter && "MNPR".includes(yearLetter) ? `${yearLetter}JF1VN` : "NJF1VN";
    case "zd8-brz":
      if (modelYear <= 2022) return "NJF1ZD";
      if (modelYear === 2023) return "PJF1ZD";
      if (modelYear === 2024) return "RJF1ZD";
      return "SJF1ZD";
    case "zc-brz":
      return yearLetter && "FGHJKL".includes(yearLetter) ? `${yearLetter}JF1ZC` : "LJF1ZC";
    case "wm-ascent-sgp":
      if (modelYear <= 2019) return "K4S4WM";
      if (modelYear === 2020) return "L4S4WM";
      if (modelYear === 2021) return "M4S4WM";
      if (modelYear === 2022) return "N4S4WM";
      if (modelYear === 2023) return "P4S4WM";
      return "R4S4WM";
    case "va-wrx-sti":
      return yearLetter && "FGHJKLM".includes(yearLetter) ? `${yearLetter}JF1VA` : "MJF1VA";
    case "vm-levorg":
      return yearLetter && "FGHJKL".includes(yearLetter) ? `${yearLetter}JF1VM` : "LJF1VM";
    default:
      return null;
  }
}

/** NA (15–25MY) and EU (15–24MY) VIN lookup: allow masked/replaced serials without verifying checksum. */
export function subaruDbBlocks(
  vin?: string | null,
  context?: { vehicleId?: string | null; modelYear?: number | null } | null,
): readonly SubaruDbBlock[] | null {
  const value = vin?.trim().toUpperCase();
  if (value && /^[A-HJ-NPR-Z0-9]{6}[A-HJ-NPR-Z][A-HJ-NPR-Z0-9][0-9X][FGHJKLMNPRS][A-HJ-NPR-Z0-9]{2}\d{5}$/.test(value)) {
    const vinYear = VIN_YEAR_CODE_MAP[value[9] ?? ""];
    if (
      context?.modelYear != null &&
      vinYear !== undefined &&
      context.modelYear !== vinYear &&
      context.vehicleId
    ) {
      const overrideKey = lookupKeyForVehicleModelYear(context.vehicleId, context.modelYear);
      if (overrideKey) {
        const overrideId = lookup[overrideKey];
        const overrideBlocks = overrideId ? profiles.get(overrideId) : undefined;
        if (overrideBlocks) return overrideBlocks;
      }
    }
    // GK/GT/GU NA 19MY+ require position 6 (e.g. A vs hybrid D); 15-18MY and EU JF1G* use 5-char prefix.
    const id =
      value[3] === "G"
        ? (lookup[value[9] + value.slice(0, 6)] ?? lookup[value[9] + value.slice(0, 5)])
        : lookup[value[9] + value.slice(0, 5)];
    const byVin = id ? profiles.get(id) : undefined;
    if (byVin) return byVin;
  }
  const fallbackKey = lookupKeyForVehicleModelYear(context?.vehicleId, context?.modelYear);
  if (fallbackKey) {
    const id = lookup[fallbackKey];
    return (id ? profiles.get(id) : undefined) ?? null;
  }
  return null;
}

export function subaruDbBlock(
  vin: string | null | undefined,
  abbr: string,
  context?: { vehicleId?: string | null; modelYear?: number | null } | null,
): SubaruDbBlock | undefined {
  const key = abbr.trim().toUpperCase();
  return subaruDbBlocks(vin, context)?.find((block) => block.abbr === key);
}

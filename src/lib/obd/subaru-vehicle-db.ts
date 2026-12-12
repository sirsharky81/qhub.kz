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

/** NA VIN shape only: allow masked/replaced serials without verifying the checksum. */
export function subaruDbBlocks(vin?: string | null): readonly SubaruDbBlock[] | null {
  const value = vin?.trim().toUpperCase();
  if (!value || !/^[A-HJ-NPR-Z0-9]{6}[A-HJ-NPR-Z][A-HJ-NPR-Z0-9][0-9X][MNPRS][A-HJ-NPR-Z0-9]{2}\d{5}$/.test(value)) {
    return null;
  }
  // GK/GT/GU require position 6 (e.g. A vs hybrid D). Never retry an unknown code
  // against a shorter prefix or the other model year.
  const length = value[3] === "G" ? 6 : 5;
  const id = lookup[value[9] + value.slice(0, length)];
  return profiles.get(id) ?? null;
}

export function subaruDbBlock(
  vin: string | null | undefined,
  abbr: string,
): SubaruDbBlock | undefined {
  const key = abbr.trim().toUpperCase();
  return subaruDbBlocks(vin)?.find((block) => block.abbr === key);
}

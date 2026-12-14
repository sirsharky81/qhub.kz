import fs from "node:fs";
import path from "node:path";

export type CodingLink = "etacs" | "engine" | null;

export interface CatalogVehicleSummary {
  vkey: string;
  nameEn: string;
  nameRu: string;
  modelCodes: string[];
}

export interface CatalogEcu {
  sysKey: number;
  nameEn: string;
  nameRu: string;
  txCanId: string;
  rxCanId: string;
  dtcMasterId: string;
  /** MUT-III protocol_id (e.g. "00010102" MMC KWP-CAN, "00010204"/"00010205" UDS/CMF). */
  protocolId?: string;
  /** MUT-III dtc_commethod (1/2/3 = KWP 18, 9/3336/3337/... = UDS 19). */
  dtcComMethod?: number;
  coding: CodingLink;
  canSafeClear: boolean;
  /** Valid MUT-III SKEYs listed for this ECU on this vehicle in DiagSystem.exdf. */
  skeys?: string[];
}

export interface CatalogVehicle extends CatalogVehicleSummary {
  ecus: CatalogEcu[];
}

export interface CatalogSignalEnum {
  value: number;
  en: string;
  ru: string;
}

export interface CatalogSignalScale {
  lowBound: number;
  upBound: number;
  factor: number;
  offset: number;
  textEn?: string;
  textRu?: string;
}

export interface CatalogSignal {
  id: string;
  nameEn: string;
  nameRu: string;
  unit: string;
  service: number;
  localId: number;
  bytePos: number;
  byteLen: number;
  /** MUT-III CstParamTypeH: 1 = LowHigh (Little-Endian), 2 = HighLow (Big-Endian). */
  byteOrder: number;
  bitPos: number;
  bitLen: number;
  bitMask?: number;
  /** MUT-III CstCodeType: 0 = BCD, 1 = Type_2C, 2 = SignNumber, 3 = UnsignNumber. */
  codeType?: number;
  /** MUT-III conv_type: 0/1 = numeric/scale, 3 = enum, 6 = ASCII/hex, 11 = IEEE-754 float32. */
  convType?: number;
  signed: boolean;
  factor: number;
  offset: number;
  decimals: number;
  blockNo?: number;
  enums?: CatalogSignalEnum[];
  scales?: CatalogSignalScale[];
}

export interface CatalogSignalList {
  vkey: string;
  sysKey: number;
  nameRu: string;
  nameEn: string;
  skey: string;
  txCanId: string;
  rxCanId: string;
  signals: CatalogSignal[];
  /** `version` / `part` came from the ECU. `catalog` is the longest Data List fallback. */
  profileSource: "version" | "part" | "catalog";
  profileNoteRu: string;
}

export interface CatalogSignalQuery {
  diagVersion?: string | null;
  partNumber?: string | null;
}

interface RawMutInputParam {
  bytePos: number;
  byteLen: number;
  options: Array<{ value: number; en?: string; ru?: string }>;
}

interface RawMutFileBackup {
  readServiceId?: string | null;
  readLocalId?: string | null;
  writeServiceId?: string | null;
  writeLocalId?: string | null;
  expectedBytes?: number;
}

interface RawMutItem {
  itemNo: number;
  nameEn?: string;
  nameRu?: string;
  readOnly?: boolean;
  udsServiceId?: string | null;
  localId?: string | null;
  reqMsg?: string;
  stopReqHex?: string;
  groupId?: string;
  actType?: number;
  inputParam?: RawMutInputParam;
  monitorSignals?: RawSignal[];
  fileBackup?: RawMutFileBackup;
}

interface RawSpecialFunction {
  fid: number;
  items?: RawMutItem[];
}

interface RawSignal {
  itemNo: number;
  nameEn?: string;
  nameRu?: string;
  udsServiceId?: string | null;
  localId?: string | null;
  unitRu?: string;
  unitEn?: string;
  bytePos?: number;
  byteLen?: number;
  byteOrder?: number;
  bitPos?: number;
  bitLen?: number;
  bitMask?: number;
  codeType?: number;
  convType?: number;
  signed?: boolean;
  factor?: number;
  offset?: number;
  decimals?: number;
  blockNo?: number;
  enums?: Array<{ value: number; en?: string; ru?: string }>;
  scales?: Array<{
    lowBound: number;
    upBound: number;
    factor?: number;
    offset?: number;
    textEn?: string;
    textRu?: string;
  }>;
  reqMsg?: string;
}

interface RawProfile {
  skey: string;
  functions?: Array<{ fid: number; nameEn?: string; nameRu?: string }>;
  dataList?: RawSignal[];
  freezeFrameData?: RawSignal[];
  actuatorTests?: RawMutItem[];
  specialFunctions?: RawSpecialFunction[];
}

export interface CatalogMutInputParam {
  bytePos: number;
  byteLen: number;
  options: CatalogSignalEnum[];
}

export interface CatalogMutFileBackup {
  readServiceId?: number;
  readLocalId?: number;
  writeServiceId?: number;
  writeLocalId?: number;
  expectedBytes: number;
}

export interface CatalogMutStep {
  id: string;
  itemNo: number;
  nameEn: string;
  nameRu: string;
  /** True for read-only display functions (Readiness Test, IPT, Event Records). */
  readOnly?: boolean;
  udsServiceId: number | null;
  localId: number | null;
  reqMsg: string;
  /** Exact stop frame hex from MUT-III act_type=2/4 sibling item when present. */
  stopReqHex?: string;
  groupId?: string;
  actType?: number;
  /** MUT-III <param_list><type>18</type> mode/parameter selector (e.g., Mode1=32, Mode2=16, Mode3=8). */
  inputParam?: CatalogMutInputParam;
  /** Linked monitor table signals (<group gid="1880001">) read & displayed alongside this action. */
  monitorSignals?: CatalogSignal[];
  /** Calibration / learned value file Read & Write (MUT-III fid=10008, e.g. Camera 21 0D / 3B 0D). */
  fileBackup?: CatalogMutFileBackup;
  /** Large 3B uploads from MUT (calibration / snapshot). */
  expectsBinaryUpload?: boolean;
}

export interface CatalogMutFunctionGroup {
  kind: "special";
  fid: number;
  nameEn: string;
  nameRu: string;
  steps: CatalogMutStep[];
}

export interface CatalogMutFunctionList {
  vkey: string;
  sysKey: number;
  nameRu: string;
  nameEn: string;
  skey: string;
  txCanId: string;
  rxCanId: string;
  profileSource: CatalogSignalList["profileSource"];
  profileNoteRu: string;
  actuatorTests: CatalogMutStep[];
  specialFunctions: CatalogMutFunctionGroup[];
}

interface RawDefinition {
  profiles?: Record<string, RawProfile>;
}

interface RawVariant {
  exdfFile?: string;
  diagVersions?: Array<{ diagVersionHex?: string; skey?: string }>;
}

interface RawEcu {
  sysKey: number;
  nameEn?: string;
  nameRu?: string;
  protocolId?: string;
  dtcComMethod?: number;
  txCanId?: string | null;
  rxCanId?: string | null;
  dtcMasterId?: string;
  variants?: RawVariant[];
}

interface RawVehicle {
  vkey?: string;
  key?: string;
  nameEn?: string;
  nameRu?: string;
  modelCodes?: string[];
  sampleVin?: string;
  ecus?: RawEcu[];
}

interface RawDb {
  ecusByVehicle?: Record<string, RawVehicle>;
  ecuDefinitions?: Record<string, RawDefinition>;
  dtcMasters?: Record<string, Record<string, { en?: string; ru?: string }>>;
}

const UNSAFE_NAME = /SAS|STEERING ANGLE|EPS|POWER STEERING|EPB/i;
const FORBIDDEN_CLEAR_TX = new Set(["622", "796", "610"]);

let cached: RawDb | null = null;

export function resetDiagCatalogCache(): void {
  cached = null;
}

function dictionaryFile(): string {
  const fromEnv = process.env.ETACS_DICTIONARY_DIR?.trim();
  if (!fromEnv) throw new Error("Диагностический каталог недоступен");
  return path.join(path.resolve(fromEnv), "mut-diag-db.json");
}

export function loadDiagDb(): RawDb {
  if (cached) return cached;
  const file = dictionaryFile();
  if (!fs.existsSync(file)) throw new Error("Диагностический каталог недоступен");
  const db = JSON.parse(fs.readFileSync(file, "utf8")) as RawDb;
  for (const def of Object.values(db.ecuDefinitions ?? {})) {
    for (const profile of Object.values(def.profiles ?? {})) {
      for (const item of profile.dataList ?? []) delete item.reqMsg;
      for (const item of profile.freezeFrameData ?? []) delete item.reqMsg;
    }
  }
  cached = db;
  return db;
}

/** Test hook: index an already-parsed catalog without touching disk. */
export function useDiagDb(db: RawDb): void {
  cached = db;
}

function vehiclesOf(db: RawDb): RawVehicle[] {
  return Object.entries(db.ecusByVehicle ?? {}).map(([vkey, vehicle]) => ({
    ...vehicle,
    vkey: vehicle.vkey || vkey,
  }));
}

export function listCatalogVehicles(db = loadDiagDb()): CatalogVehicleSummary[] {
  return vehiclesOf(db).map((vehicle) => ({
    vkey: vehicle.vkey || "",
    nameEn: vehicle.nameEn || "",
    nameRu: vehicle.nameRu || vehicle.nameEn || "",
    modelCodes: vehicle.modelCodes ?? [],
  }));
}

function token(value: string | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function commonPrefixLength(left: string, right: string): number {
  const n = Math.min(left.length, right.length);
  let i = 0;
  while (i < n && left[i] === right[i]) i += 1;
  return i;
}

function toSummary(vehicle: RawVehicle): CatalogVehicleSummary {
  return {
    vkey: vehicle.vkey || "",
    nameEn: vehicle.nameEn || "",
    nameRu: vehicle.nameRu || vehicle.nameEn || "",
    modelCodes: vehicle.modelCodes ?? [],
  };
}

function scoreVehicleMatch(vehicle: RawVehicle, vin: string, chassis: string): number {
  let score = 0;
  const sample = token(vehicle.sampleVin);
  if (vin && sample && sample === vin) score = Math.max(score, 1000);
  if (chassis) {
    for (const code of vehicle.modelCodes ?? []) {
      const model = token(code);
      if (!model) continue;
      if (chassis === model || chassis.includes(model) || model.includes(chassis)) {
        score = Math.max(score, 900);
      }
    }
  }
  if (vin) {
    for (const code of vehicle.modelCodes ?? []) {
      const model = token(code);
      if (model.length >= 4 && vin.includes(model)) score = Math.max(score, 500 + model.length);
    }
    if (sample.length >= 8) {
      const prefix = commonPrefixLength(sample, vin);
      if (prefix >= 8) score = Math.max(score, 100 + prefix * 10);
    }
  }
  return score;
}

export interface CatalogVehicleMatch extends CatalogVehicleSummary {
  score: number;
}

export function listCatalogVehicleMatches(
  query: { vin?: string; chassis?: string },
  db = loadDiagDb(),
): CatalogVehicleMatch[] {
  const vin = token(query.vin);
  const chassis = token(query.chassis);
  if (!vin && !chassis) return [];
  const matches: CatalogVehicleMatch[] = [];
  for (const vehicle of vehiclesOf(db)) {
    const score = scoreVehicleMatch(vehicle, vin, chassis);
    if (score <= 0 || !vehicle.vkey) continue;
    matches.push({ ...toSummary(vehicle), score });
  }
  matches.sort((left, right) => right.score - left.score || left.vkey.localeCompare(right.vkey));
  return matches;
}

export function matchCatalogVehicle(
  query: { vin?: string; chassis?: string; vkey?: string },
  db = loadDiagDb(),
): RawVehicle | null {
  const vehicles = vehiclesOf(db);
  const vkey = query.vkey?.trim();
  if (vkey) {
    return vehicles.find((vehicle) => vehicle.vkey === vkey) ?? null;
  }
  const matches = listCatalogVehicleMatches(query, db);
  const best = matches[0];
  if (!best) return null;
  if (matches[1] && matches[1].score === best.score) return null;
  return vehicles.find((vehicle) => vehicle.vkey === best.vkey) ?? null;
}

function parseCanId(value: string | null | undefined): string | null {
  const match = /^0x([0-9a-f]+)$/i.exec((value ?? "").trim());
  if (!match) return null;
  const id = Number.parseInt(match[1]!, 16);
  if (!Number.isFinite(id) || id <= 0 || id > 0x7ff) return null;
  return id.toString(16).toUpperCase();
}

function codingLink(nameEn: string): CodingLink {
  if (nameEn === "ETACS") return "etacs";
  if (nameEn.startsWith("MPI/") || nameEn === "MPI/GDI/DIESEL") return "engine";
  return null;
}

function canSafeClear(nameEn: string, tx: string): boolean {
  if (UNSAFE_NAME.test(nameEn)) return false;
  if (FORBIDDEN_CLEAR_TX.has(tx)) return false;
  return true;
}

function formatCatalogEcuNameRu(nameEn: string, rawNameRu?: string): string {
  const ru = (rawNameRu || nameEn || "").trim();
  const en = nameEn.trim().toUpperCase();
  if (en === "MPI/GDI/DIESEL" || en.startsWith("MPI/")) {
    return /двигател/i.test(ru) ? ru : `Двигатель (${ru || nameEn})`;
  }
  if (en === "AT/CVT/A-MT/TC-SST") {
    return /акпп|вариатор|кпп/i.test(ru) ? ru : `АКПП / CVT (${ru || nameEn})`;
  }
  if (en === "POWER GATE" || en === "PTG") {
    return `Электропривод багажника (${nameEn})`;
  }
  if (en === "SRS-AIR BAG") {
    return /подушк/i.test(ru) && ru.length <= 24 ? ru : "Подушки безопасности (SRS-AIR BAG)";
  }
  if (en === "ABS/ASC/ASTC/WSS") {
    return "Тормоза ABS / ASC / ASTC";
  }
  if (en === "METER") {
    return "Приборка (Meter)";
  }
  if (en === "AIR CONDITIONER") {
    return "Климат-контроль (A/C)";
  }
  if (en === "STEERING ANGLE SENSOR") {
    return "Датчик угла руля (SAS)";
  }
  if (en.includes("MULTI AROUND") || en.includes("AROUND MONITOR") || en === "CAMERA") {
    return /кругов|обзор|камер/i.test(ru) ? ru : "Круговой обзор (Multi Around Monitor)";
  }
  if (en.includes("ELECTRIC PARKING") || en === "EPB") {
    return /стояноч|EPB/i.test(ru) ? ru : "Электростояночный тормоз (EPB)";
  }
  if (en.includes("AWC") || en.includes("SS4") || en.includes("4WD/AWC")) {
    return /полн|4wd|awd/i.test(ru) ? ru : `Привод 4WD / AWC (${nameEn})`;
  }
  return ru || nameEn;
}

function ecuSortPriority(ecu: CatalogEcu): number {
  const en = ecu.nameEn.trim().toUpperCase();
  if (ecu.coding === "engine" || en === "MPI/GDI/DIESEL" || (ecu.txCanId === "7E0" && en !== "AUTO CRUISE")) {
    return 1;
  }
  if (ecu.txCanId === "7E1" || en.includes("AT/CVT")) return 2;
  if (ecu.txCanId === "7B6" || en.includes("SS4") || en.includes("AWC") || en.includes("4WD")) return 3;
  if (ecu.txCanId === "784" || en.includes("ABS") || en.includes("ASC")) return 4;
  if (ecu.txCanId === "6E0" || en.includes("SRS")) return 5;
  if (ecu.coding === "etacs" || en === "ETACS") return 6;
  if (ecu.txCanId === "6A0" || en === "METER") return 7;
  return 10;
}

function allSkeysOf(ecu: RawEcu): string[] {
  const specific: string[] = [];
  const fallback: string[] = [];
  for (const variant of ecu.variants ?? []) {
    for (const version of variant.diagVersions ?? []) {
      const sk = version.skey?.trim();
      if (!sk) continue;
      if (version.diagVersionHex === "0xFFFF") {
        if (!fallback.includes(sk)) fallback.push(sk);
      } else if (!specific.includes(sk)) {
        specific.push(sk);
      }
    }
  }
  return [...specific, ...fallback];
}

export function projectEcus(vehicle: RawVehicle): CatalogEcu[] {
  const ecus: CatalogEcu[] = [];
  for (const ecu of vehicle.ecus ?? []) {
    const tx = parseCanId(ecu.txCanId);
    const rx = parseCanId(ecu.rxCanId);
    if (!tx || !rx) continue;
    const files = (ecu.variants ?? []).map((variant) => variant.exdfFile).filter(Boolean);
    if (files.length > 0 && files.every((file) => file === "OPLESS.exdf")) continue;
    const nameEn = ecu.nameEn || "";
    const skeys = allSkeysOf(ecu);
    ecus.push({
      sysKey: ecu.sysKey,
      nameEn,
      nameRu: formatCatalogEcuNameRu(nameEn, ecu.nameRu),
      txCanId: tx,
      rxCanId: rx,
      dtcMasterId: (ecu.dtcMasterId || "").padStart(2, "0"),
      ...(ecu.protocolId ? { protocolId: ecu.protocolId } : {}),
      ...(ecu.dtcComMethod != null ? { dtcComMethod: ecu.dtcComMethod } : {}),
      coding: codingLink(nameEn),
      canSafeClear: canSafeClear(nameEn, tx),
      ...(skeys.length > 0 ? { skeys } : {}),
    });
  }
  ecus.sort((a, b) => ecuSortPriority(a) - ecuSortPriority(b) || a.sysKey - b.sysKey);
  return ecus;
}

export function resolveCatalogVehicle(
  query: { vin?: string; chassis?: string; vkey?: string },
  db = loadDiagDb(),
): CatalogVehicle | null {
  const vehicle = matchCatalogVehicle(query, db);
  if (!vehicle?.vkey) return null;
  return {
    vkey: vehicle.vkey,
    nameEn: vehicle.nameEn || "",
    nameRu: vehicle.nameRu || vehicle.nameEn || "",
    modelCodes: vehicle.modelCodes ?? [],
    ecus: projectEcus(vehicle),
  };
}

function preferredSkeys(ecu: RawEcu): string[] {
  const skeys: string[] = [];
  for (const variant of ecu.variants ?? []) {
    for (const version of variant.diagVersions ?? []) {
      if (!version.skey || version.diagVersionHex === "0xFFFF") continue;
      skeys.push(version.skey);
    }
  }
  return skeys;
}

function parseHexByte(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^0x([0-9a-f]+)$/i.exec(value.trim());
  if (!match) return null;
  const parsed = Number.parseInt(match[1]!, 16);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0xffff) return null;
  return parsed;
}

function projectSignal(
  item: RawSignal,
  skey: string,
  allowedServices: readonly number[] = [0x21, 0x22],
): CatalogSignal | null {
  const service = parseHexByte(item.udsServiceId);
  const localId = parseHexByte(item.localId);
  const byteLen = item.byteLen ?? 0;
  const bytePos = item.bytePos ?? -1;
  if (service == null || !allowedServices.includes(service)) return null;
  if (localId == null || byteLen < 1 || bytePos < 2) return null;
  const enums = (item.enums ?? [])
    .filter((entry) => Number.isFinite(entry.value))
    .map((entry) => ({
      value: entry.value,
      en: entry.en || "",
      ru: entry.ru || entry.en || "",
    }));
  const scales = (item.scales ?? [])
    .filter((scale) => Number.isFinite(scale.lowBound) && Number.isFinite(scale.upBound))
    .map((scale) => ({
      lowBound: scale.lowBound,
      upBound: scale.upBound,
      factor: Number.isFinite(scale.factor) ? scale.factor! : 1,
      offset: Number.isFinite(scale.offset) ? scale.offset! : 0,
      textEn: scale.textEn,
      textRu: scale.textRu || scale.textEn,
    }));
  return {
    id: `${skey}-${item.itemNo}`,
    nameEn: item.nameEn || "",
    nameRu: item.nameRu || item.nameEn || "",
    unit: item.unitRu || item.unitEn || "",
    service,
    localId,
    bytePos,
    byteLen,
    byteOrder: item.byteOrder ?? 2,
    bitPos: item.bitPos ?? -1,
    bitLen: item.bitLen ?? -1,
    ...(item.bitMask != null && item.bitMask >= 0 ? { bitMask: item.bitMask } : {}),
    ...(item.codeType != null ? { codeType: item.codeType } : {}),
    ...(item.convType != null ? { convType: item.convType } : {}),
    signed: Boolean(item.signed),
    factor: Number.isFinite(item.factor) ? item.factor! : 1,
    offset: Number.isFinite(item.offset) ? item.offset! : 0,
    decimals: Number.isFinite(item.decimals) ? Math.max(0, item.decimals!) : 0,
    ...(item.blockNo != null ? { blockNo: item.blockNo } : {}),
    enums: enums.length > 0 ? enums : undefined,
    scales: scales.length > 0 ? scales : undefined,
  };
}

function normalizeDiagVersion(value: string | null | undefined): string | null {
  if (!value) return null;
  const hex = value.replace(/^0x/i, "").replace(/[^0-9a-f]/gi, "");
  if (!hex) return null;
  return hex.toUpperCase().padStart(4, "0").slice(-4);
}

interface ProfileCandidate {
  skey: string;
  profile: RawProfile;
  itemCount: number;
  versionHit: boolean;
  partHit: boolean;
  listed: boolean;
}

interface ResolvedEcuProfile {
  vehicle: RawVehicle;
  ecu: RawEcu;
  projectedEcu: CatalogEcu;
  best: RawProfile;
  profileSource: CatalogSignalList["profileSource"];
  profileNoteRu: string;
}

function resolveEcuProfile(
  vkey: string,
  sysKey: number,
  db: RawDb,
  query?: CatalogSignalQuery,
  preferSection: "signals" | "mut" | "freezeFrame" = "signals",
): ResolvedEcuProfile | null {
  const vehicle = matchCatalogVehicle({ vkey }, db);
  const ecu = vehicle?.ecus?.find((item) => item.sysKey === sysKey);
  if (!vehicle || !ecu) return null;
  const projectedEcu = projectEcus(vehicle).find((item) => item.sysKey === sysKey);
  if (!projectedEcu) return null;

  const wanted = new Set(preferredSkeys(ecu));
  const wantedVersion = normalizeDiagVersion(query?.diagVersion);
  const part = (query?.partNumber ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const candidates: ProfileCandidate[] = [];
  for (const variant of ecu.variants ?? []) {
    const file = variant.exdfFile;
    if (!file || file === "OPLESS.exdf") continue;
    const versionSkeys = new Set(
      (variant.diagVersions ?? [])
        .filter(
          (version) =>
            wantedVersion != null &&
            version.diagVersionHex !== "0xFFFF" &&
            normalizeDiagVersion(version.diagVersionHex) === wantedVersion,
        )
        .map((version) => version.skey),
    );
    const partHit = part.length >= 6 && file.toUpperCase().includes(part);
    for (const profile of Object.values(db.ecuDefinitions?.[file]?.profiles ?? {})) {
      const dlCount = profile.dataList?.length ?? 0;
      const ffCount = profile.freezeFrameData?.length ?? 0;
      const mutCount =
        (profile.actuatorTests?.length ?? 0) +
        (profile.specialFunctions?.reduce((n, fn) => n + (fn.items?.length ?? 0), 0) ?? 0);
      const itemCount =
        preferSection === "mut"
          ? mutCount
          : preferSection === "freezeFrame"
            ? ffCount
            : Math.max(dlCount, mutCount);
      if (itemCount === 0) continue;
      candidates.push({
        skey: profile.skey,
        profile,
        itemCount,
        versionHit: versionSkeys.has(profile.skey),
        partHit,
        listed: wanted.has(profile.skey),
      });
    }
  }
  const richest = (pool: ProfileCandidate[]) =>
    [...pool].sort((left, right) => right.itemCount - left.itemCount)[0] ?? null;
  const byVersion = richest(candidates.filter((item) => item.versionHit));
  const byPart = byVersion ? null : richest(candidates.filter((item) => item.partHit));
  const listed = candidates.filter((item) => item.listed);
  const byCatalog = byVersion || byPart ? null : richest(listed.length > 0 ? listed : candidates);
  const picked = byVersion ?? byPart ?? byCatalog;
  if (!picked) return null;
  const profileSource: CatalogSignalList["profileSource"] = byVersion ? "version" : byPart ? "part" : "catalog";
  const profileNoteRu =
    profileSource === "version"
      ? `Профиль ${picked.skey} по версии блока ${wantedVersion}`
      : profileSource === "part"
        ? `Профиль ${picked.skey} по парт-номеру ${part}`
        : wantedVersion
          ? `Профиль по каталогу (${picked.skey}): версия ${wantedVersion} в базе не найдена`
          : "Профиль по каталогу, версия блока не прочитана";
  return {
    vehicle,
    ecu,
    projectedEcu,
    best: picked.profile,
    profileSource,
    profileNoteRu,
  };
}

function fidName(profile: RawProfile, fid: number): { en: string; ru: string } {
  const hit = profile.functions?.find((fn) => fn.fid === fid);
  if (hit) return { en: hit.nameEn || `Function ${fid}`, ru: hit.nameRu || hit.nameEn || `Функция ${fid}` };
  return { en: `Function ${fid}`, ru: `Функция ${fid}` };
}

const HIDDEN_SPECIAL_FIDS = new Set([10908, 11008]);
const DEV_LABEL = /^Func ID:|[\u3040-\u30ff\u4e00-\u9faf]/;

function projectMutStep(item: RawMutItem, skey: string, prefix: string, index = 0): CatalogMutStep | null {
  const service = parseHexByte(item.udsServiceId) ?? 0x30;
  const localId = parseHexByte(item.localId);
  const reqMsg = (item.reqMsg ?? "").replace(/\s+/g, "");
  // Drop menu-pointer rows from legacy exports that carry neither localId nor payload bytes.
  if (!item.readOnly && !item.fileBackup && localId == null && reqMsg.length === 0) return null;
  const nameEn = (item.nameEn || "").trim();
  const nameRu = (item.nameRu || nameEn).trim();
  if ((nameEn === "NON" && nameRu === "NON") || DEV_LABEL.test(nameEn) || DEV_LABEL.test(nameRu)) return null;
  const stopReqHex = (item.stopReqHex ?? "").replace(/\s+/g, "");
  const hexLen = reqMsg.replace(/[^0-9a-f]/gi, "").length;
  const inputParam =
    item.inputParam && item.inputParam.options?.length > 0
      ? {
          bytePos: item.inputParam.bytePos,
          byteLen: item.inputParam.byteLen,
          options: item.inputParam.options.map((opt) => ({
            value: opt.value,
            en: opt.en || String(opt.value),
            ru: opt.ru || opt.en || String(opt.value),
          })),
        }
      : undefined;
  const monitorSignals = (item.monitorSignals ?? [])
    .map((sig) => projectSignal(sig, `${skey}-${prefix}-m`, [0x01, 0x06, 0x09, 0x0a, 0x1a, 0x21, 0x22, 0x33]))
    .filter((sig): sig is CatalogSignal => sig != null);
  const fb = item.fileBackup;
  const fileBackup = fb
    ? {
        ...(parseHexByte(fb.readServiceId) != null ? { readServiceId: parseHexByte(fb.readServiceId)! } : {}),
        ...(parseHexByte(fb.readLocalId) != null ? { readLocalId: parseHexByte(fb.readLocalId)! } : {}),
        ...(parseHexByte(fb.writeServiceId) != null ? { writeServiceId: parseHexByte(fb.writeServiceId)! } : {}),
        ...(parseHexByte(fb.writeLocalId) != null ? { writeLocalId: parseHexByte(fb.writeLocalId)! } : {}),
        expectedBytes: Number.isFinite(fb.expectedBytes) ? Math.max(0, fb.expectedBytes!) : 0,
      }
    : undefined;
  return {
    id: `${skey}-${prefix}-${item.itemNo}-${index}`,
    itemNo: item.itemNo,
    nameEn,
    nameRu,
    ...(item.readOnly ? { readOnly: true } : {}),
    udsServiceId: service,
    localId,
    reqMsg,
    ...(stopReqHex ? { stopReqHex } : {}),
    ...(item.groupId ? { groupId: item.groupId } : {}),
    ...(item.actType != null ? { actType: item.actType } : {}),
    ...(inputParam ? { inputParam } : {}),
    ...(monitorSignals.length > 0 ? { monitorSignals } : {}),
    ...(fileBackup ? { fileBackup } : {}),
    ...(service === 0x3b && hexLen > 128 && !fileBackup ? { expectsBinaryUpload: true } : {}),
  };
}

export function signalsForEcu(
  vkey: string,
  sysKey: number,
  db = loadDiagDb(),
  query?: CatalogSignalQuery,
): CatalogSignalList | null {
  const resolved = resolveEcuProfile(vkey, sysKey, db, query);
  if (!resolved) return null;
  const { vehicle, projectedEcu, best, profileSource, profileNoteRu } = resolved;
  const items = best.dataList ?? [];
  if (items.length === 0) return null;
  const projected = items
    .map((item, index) => ({ signal: projectSignal(item, best.skey), index }))
    .filter((entry): entry is { signal: CatalogSignal; index: number } => entry.signal != null);
  const seenPhysical = new Set<string>();
  const seenIds = new Set<string>();
  const signals: CatalogSignal[] = [];
  for (const { signal, index } of projected) {
    const physicalKey = [
      signal.service,
      signal.localId,
      signal.bytePos,
      signal.byteLen,
      signal.byteOrder,
      signal.bitPos,
      signal.bitLen,
      signal.bitMask ?? "",
      signal.codeType ?? "",
      signal.signed ? 1 : 0,
      signal.factor,
      signal.offset,
      signal.nameEn,
    ].join(":");
    if (seenPhysical.has(physicalKey)) continue;
    seenPhysical.add(physicalKey);
    const uniqueId = seenIds.has(signal.id) ? `${signal.id}-${index}` : signal.id;
    seenIds.add(uniqueId);
    signals.push(uniqueId === signal.id ? signal : { ...signal, id: uniqueId });
  }
  return {
    vkey: vehicle.vkey || vkey,
    sysKey,
    nameRu: projectedEcu.nameRu,
    nameEn: projectedEcu.nameEn,
    skey: best.skey,
    txCanId: projectedEcu.txCanId,
    rxCanId: projectedEcu.rxCanId,
    profileSource,
    profileNoteRu,
    signals,
  };
}

export function mutFunctionsForEcu(
  vkey: string,
  sysKey: number,
  db = loadDiagDb(),
  query?: CatalogSignalQuery,
): CatalogMutFunctionList | null {
  const resolved = resolveEcuProfile(vkey, sysKey, db, query, "mut");
  if (!resolved) return null;
  const { vehicle, projectedEcu, best, profileSource, profileNoteRu } = resolved;
  const actuatorTests = (best.actuatorTests ?? [])
    .map((item, idx) => projectMutStep(item, best.skey, "act", idx))
    .filter((step): step is CatalogMutStep => step != null);
  const specialFunctions: CatalogMutFunctionGroup[] = (best.specialFunctions ?? [])
    .filter((group) => !HIDDEN_SPECIAL_FIDS.has(group.fid) && group.fid < 70000)
    .map((group) => {
    const names = fidName(best, group.fid);
    const steps = (group.items ?? [])
      .map((item, idx) => projectMutStep(item, best.skey, `sf${group.fid}`, idx))
      .filter((step): step is CatalogMutStep => step != null);
    return {
      kind: "special" as const,
      fid: group.fid,
      nameEn: names.en,
      nameRu: names.ru,
      steps,
    };
  });
  if (actuatorTests.length === 0 && specialFunctions.every((group) => group.steps.length === 0)) {
    return null;
  }
  return {
    vkey: vehicle.vkey || vkey,
    sysKey,
    nameRu: projectedEcu.nameRu,
    nameEn: projectedEcu.nameEn,
    skey: best.skey,
    txCanId: projectedEcu.txCanId,
    rxCanId: projectedEcu.rxCanId,
    profileSource,
    profileNoteRu,
    actuatorTests,
    specialFunctions: specialFunctions.filter((group) => group.steps.length > 0),
  };
}

function projectFreezeFrameSignal(item: RawSignal, skey: string): CatalogSignal | null {
  const byteLen = item.byteLen ?? 0;
  const bytePos = item.bytePos ?? -1;
  if (byteLen < 1 || bytePos < 2) return null;
  const rawSid = parseHexByte(item.udsServiceId);
  const rawLid = parseHexByte(item.localId);
  let service: number;
  let localId: number;
  if (item.blockNo === 255 && rawSid != null && rawLid != null) {
    // MUT-III UDS Snapshot (fid=902): <sid> and <lid> store the high/low bytes of the 16-bit Snapshot DID.
    service = 0x19;
    localId = ((rawSid & 0xff) << 8) | (rawLid & 0xff);
  } else if (rawSid == null) {
    // Classic MMC KWP Freeze Frame (fid=402): single 0x12 ReadFreezeFrameData payload, bytePos offset into response.
    service = 0x12;
    localId = 0x00;
  } else {
    service = rawSid;
    localId = rawLid ?? 0x00;
  }
  const enums = (item.enums ?? [])
    .filter((entry) => Number.isFinite(entry.value))
    .map((entry) => ({
      value: entry.value,
      en: entry.en || "",
      ru: entry.ru || entry.en || "",
    }));
  const scales = (item.scales ?? [])
    .filter((scale) => Number.isFinite(scale.lowBound) && Number.isFinite(scale.upBound))
    .map((scale) => ({
      lowBound: scale.lowBound,
      upBound: scale.upBound,
      factor: Number.isFinite(scale.factor) ? scale.factor! : 1,
      offset: Number.isFinite(scale.offset) ? scale.offset! : 0,
      textEn: scale.textEn,
      textRu: scale.textRu || scale.textEn,
    }));
  const unitRaw = item.unitRu || item.unitEn || "";
  return {
    id: `${skey}-ff-${item.itemNo}`,
    nameEn: item.nameEn || "",
    nameRu: item.nameRu || item.nameEn || "",
    unit: unitRaw === "NON" ? "" : unitRaw,
    service,
    localId,
    bytePos,
    byteLen,
    byteOrder: item.byteOrder ?? 2,
    bitPos: item.bitPos ?? -1,
    bitLen: item.bitLen ?? -1,
    ...(item.bitMask != null && item.bitMask >= 0 ? { bitMask: item.bitMask } : {}),
    ...(item.codeType != null ? { codeType: item.codeType } : {}),
    ...(item.convType != null ? { convType: item.convType } : {}),
    signed: Boolean(item.signed),
    factor: Number.isFinite(item.factor) ? item.factor! : 1,
    offset: Number.isFinite(item.offset) ? item.offset! : 0,
    decimals: Number.isFinite(item.decimals) ? Math.max(0, item.decimals!) : 0,
    ...(item.blockNo != null ? { blockNo: item.blockNo } : {}),
    enums: enums.length > 0 ? enums : undefined,
    scales: scales.length > 0 ? scales : undefined,
  };
}

export function freezeFrameForEcu(
  vkey: string,
  sysKey: number,
  db = loadDiagDb(),
  query?: CatalogSignalQuery,
): CatalogSignalList | null {
  const resolved = resolveEcuProfile(vkey, sysKey, db, query, "freezeFrame");
  if (!resolved) return null;
  const { vehicle, projectedEcu, best, profileSource, profileNoteRu } = resolved;
  const items = best.freezeFrameData ?? [];
  if (items.length === 0) return null;
  const signals: CatalogSignal[] = [];
  const seenIds = new Set<string>();
  items.forEach((item, index) => {
    const signal = projectFreezeFrameSignal(item, best.skey);
    if (!signal) return;
    const uniqueId = seenIds.has(signal.id) ? `${signal.id}-${index}` : signal.id;
    seenIds.add(uniqueId);
    signals.push(uniqueId === signal.id ? signal : { ...signal, id: uniqueId });
  });
  if (signals.length === 0) return null;
  return {
    vkey: vehicle.vkey || vkey,
    sysKey,
    nameRu: projectedEcu.nameRu,
    nameEn: projectedEcu.nameEn,
    skey: best.skey,
    txCanId: projectedEcu.txCanId,
    rxCanId: projectedEcu.rxCanId,
    profileSource,
    profileNoteRu,
    signals,
  };
}

export function describeCatalogDtcs(
  dtcMasterId: string,
  codes: string[],
  db = loadDiagDb(),
): Record<string, { en: string; ru: string }> {
  const master = db.dtcMasters?.[dtcMasterId.padStart(2, "0")];
  if (!master) return {};
  const out: Record<string, { en: string; ru: string }> = {};
  for (const code of codes) {
    const key = code.trim().toUpperCase();
    const hit = master[key];
    if (!hit) continue;
    out[key] = { en: hit.en || "", ru: hit.ru || hit.en || "" };
  }
  return out;
}

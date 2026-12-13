import type { ModuleDtcItem, ModuleDtcReport, ModuleDtcTarget } from "./obd-session";
import { subaruDbBlock, subaruDbBlocks } from "./subaru-vehicle-db";
import { CANCEL_CODE_TABLES } from "./subaru-cancel-codes.generated";
import { subaruCustomizeItems } from "./subaru-customize";
import { subaruDtmSignals } from "./subaru-dtm";
import { subaruProcedureCatalog } from "./subaru-procedure-catalog";
export { formatSubaruUserValue } from "./subaru-decode";
import {
  SSM4_FULL_SYSTEMS,
  SSM4_SIGNALS,
  SSM4_VEHICLES,
  matchSsm4VehicleByVin,
  type Ssm4Group,
  type Ssm4SignalDef,
  type Ssm4SystemEntry,
  type Ssm4VehicleModel,
} from "./subaru-ssm4-catalog";
import type { SubaruServiceActionId } from "./subaru-steering-calibration";

export type SubaruFunctionTabId =
  | "dtc"
  | "cancel-code"
  | "data-monitor"
  | "active-test"
  | "work-support"
  | "customize"
  | "ecu-info";

export type SubaruDtcSeverity = "current" | "history";
export type SubaruBlockScanStatus =
  | "current"
  | "history"
  | "no_dtc"
  | "no_stored"
  | "refused"
  | "unsupported"
  | "incomplete"
  | "not_detected"
  | "unscanned";

export interface SubaruVinDecodedInfo {
  vin: string;
  modelYear: number | null;
  plantCountry: "Япония (Gunma)" | "США (SIA Lafayette)" | "Неизвестно";
  chassisHint: string | null;
  vehicle: Ssm4VehicleModel | null;
}

export interface SubaruActiveTestItem {
  referenceOnly?: boolean;
  id: string;
  nameEn: string;
  nameRu: string;
  txHex: string;
  rxHex: string;
  explanationRu: string;
  conditionsRu: string[];
  risk: "safe" | "actuator";
  /** Optional UDS control payloads (e.g. 2F ... or 31 01 ...). */
  onPayloads?: readonly string[];
  offPayloads?: readonly string[];
  /** Live read DIDs / OBD PIDs to verify the actuator state in real time. */
  monitorDids: readonly { didHex: string; labelRu: string }[];
}

export interface SubaruWorkSupportItem {
  referenceOnly?: boolean;
  id: string;
  nameEn: string;
  nameRu: string;
  txHex: string;
  rxHex: string;
  nTaHex?: string;
  category: "read" | "calibration" | "reset" | "learning" | "inspection";
  srpRef?: string;
  explanationRu: string;
  conditionsRu: string[];
  /** Links to an existing `SUBARU_SERVICE_ACTIONS` id when available, or uses `payloads`. */
  serviceActionId?: SubaruServiceActionId;
  payloads?: readonly string[];
  stopOnWriteSuccess?: boolean;
  requireCgwFilterRemove?: boolean;
  liveDids?: readonly { didHex: string; labelRu: string }[];
  confirmRequired?: boolean;
}

export interface SubaruCancelCodeSpec {
  id: string;
  nameEn: string;
  nameRu: string;
  txHex: string;
  rxHex: string;
  explanationRu: string;
  readPayloads: readonly string[];
}

export interface SubaruCustomizeOptionSpec {
  decode?: (data: number[]) => string | null;
  encode?: (value: number, currentData?: readonly number[]) => number[] | null;
  id: string;
  nameEn: string;
  nameRu: string;
  txHex: string;
  rxHex: string;
  nTaHex?: string;
  didHex: string;
  writeDidHex?: string;
  companionWrite?: { didHex: string; dataHex: string };
  categoryRu: string;
  defaultText: string;
  options: readonly { labelEn: string; labelRu: string; writeHex?: string }[];
  patternValues?: readonly { value: number; labelEn: string; labelRu: string; writeHex: string }[];
  noteRu?: string;
}

export interface SubaruBlockProfile {
  system: Ssm4SystemEntry;
  tabs: readonly SubaruFunctionTabId[];
  activeTests: readonly SubaruActiveTestItem[];
  workSupport: readonly SubaruWorkSupportItem[];
  cancelCodes: readonly SubaruCancelCodeSpec[];
  customizeItems: readonly SubaruCustomizeOptionSpec[];
  signals: readonly Ssm4SignalDef[];
}

/**
 * Functions explicitly handled in the dedicated `/tools/subaru-coding` service.
 * Must NEVER be rendered inside `Combination Meter`, `EyeSight`, or `Immobilizer` Work Support / Customize.
 */
export const EXCLUDED_SUBARU_CODING_WORK_IDS = new Set<string>([
  // Meter variant & 12-column configuration (in /tools/subaru-coding)
  "met-read-control-setting",
  "met-write-control-setting",
  "met-ecu-config-rw",
  "meter-read-variant",
  // EyeSight variant parameter selection / confirm (in /tools/subaru-coding)
  "es-selection-of-parameter",
  "es-confirm-on-parameter",
  "eyesight-camera-check",
  // Immobilizer / Smart Key registration / RES CM / Telematics CM (in /tools/subaru-coding?tab=immo)
  "immo-key-registration",
  "immo-key-deletion",
  "immo-steering-lock-reg",
  "immo-ecm-reg",
  "immo-res-cm-reg",
  "immo-tlm-cm-reg",
  "immo-key-count-check",
]);

const VIN_YEAR_MAP: Record<string, number> = {
  D: 2013,
  E: 2014,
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
  V: 2027,
};

export function decodeSubaruVinInfo(rawVin: string | null | undefined): SubaruVinDecodedInfo | null {
  if (!rawVin) return null;
  const vin = rawVin.trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return null;
  const yearChar = vin.length >= 10 ? vin[9]! : "";
  const modelYear = VIN_YEAR_MAP[yearChar] ?? null;
  const plantCountry =
    vin.startsWith("JF1") || vin.startsWith("JF2")
      ? "Япония (Gunma)"
      : vin.startsWith("4S3") || vin.startsWith("4S4")
        ? "США (SIA Lafayette)"
        : "Неизвестно";
  const chassisHint = vin.length >= 5 ? vin.slice(3, 5) : null;
  const vehicle = matchSsm4VehicleByVin(vin);
  return {
    vin,
    modelYear,
    plantCountry,
    chassisHint,
    vehicle,
  };
}

/** North American VIN check digit. A masked VIN can browse tables but cannot authorize a clear. */
export function validSubaruVinChecksum(vin?: string | null): boolean {
  const value = vin?.trim().toUpperCase();
  if (!value || !/^[A-HJ-NPR-Z0-9]{17}$/.test(value)) return false;
  const weights = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  const sum = [...value].reduce((n, c, i) => {
    const digit = /\d/.test(c) ? Number(c) :
      Number("12345678012345070923456789"[c.charCodeAt(0) - 65]);
    return n + digit * weights[i];
  }, 0);
  return value[8] === "0123456789X"[sum % 11];
}

/** Legacy address metadata only. Use getSubaruScanTargets for all real scans and clears. */
export const SUBARU_ALL_DTC_TARGETS: readonly (ModuleDtcTarget & {
  abbr: string;
  nameEn: string;
  group: Ssm4Group;
  primarySystemId: string;
})[] = [
  {
    tx: 0x7e0,
    rx: 0x7e8,
    abbr: "EGI",
    nameEn: "Engine",
    title: "Engine · Двигатель (EGI)",
    group: "Powertrain",
    primarySystemId: "sys-egi",
    safetyCritical: false,
    canSafeClear: true,
    mode03Fallback: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7e1,
    rx: 0x7e9,
    abbr: "TM",
    nameEn: "Transmission",
    title: "Transmission · Вариатор Lineartronic (TM)",
    group: "Powertrain",
    primarySystemId: "sys-tm",
    safetyCritical: false,
    canSafeClear: true,
    mode03Fallback: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7a3,
    rx: 0x7ab,
    abbr: "TM2",
    nameEn: "Transmission SGP #2",
    title: "Transmission SGP #2 · Вариатор",
    group: "Powertrain",
    primarySystemId: "sys-tm",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7a2,
    rx: 0x7aa,
    abbr: "PTM",
    nameEn: "Powertrain Thermal / Hybrid",
    title: "Силовая установка / термоконтур SGP",
    group: "Powertrain",
    primarySystemId: "sys-egi",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x727,
    rx: 0x72f,
    abbr: "SBW",
    nameEn: "Shift by Wire",
    title: "Shift by Wire · Электронный селектор КПП",
    group: "Powertrain",
    primarySystemId: "sys-sbw",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7b0,
    rx: 0x7b8,
    abbr: "BC",
    nameEn: "Brake Control (ABS / VDC / EPB)",
    title: "Brake Control · ABS / VDC / EPB",
    group: "Chassis",
    primarySystemId: "sys-bc",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x717,
    rx: 0x71f,
    abbr: "EBB",
    nameEn: "Electric Brake Booster",
    title: "Electric Brake Booster · Электроусилитель тормозов",
    group: "Chassis",
    primarySystemId: "sys-ebb",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x746,
    rx: 0x74e,
    abbr: "PS",
    nameEn: "Power Steering",
    title: "Power Steering · Электроусилитель руля",
    group: "Chassis",
    primarySystemId: "sys-ps",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7a1,
    rx: 0x7a9,
    abbr: "PS2",
    nameEn: "Power Steering (BRZ)",
    title: "Power Steering · Электроусилитель руля (альтернативный)",
    group: "Chassis",
    primarySystemId: "sys-ps",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x745,
    rx: 0x74d,
    abbr: "DCCD",
    nameEn: "Driver's Control Center Differential",
    title: "DCCD · Активный межосевой дифференциал",
    group: "Powertrain",
    primarySystemId: "sys-dccd",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x741,
    rx: 0x749,
    abbr: "DAM",
    nameEn: "Electric Control Damper",
    title: "Electric Damper · Адаптивные амортизаторы",
    group: "Chassis",
    primarySystemId: "sys-dam",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7a6,
    rx: 0x7ae,
    abbr: "HPM",
    nameEn: "3D High-Precision Map",
    title: "High-Precision Map · Модуль высокоточной карты",
    group: "Chassis",
    primarySystemId: "sys-hpm",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7b3,
    rx: 0x7bb,
    abbr: "SAS",
    nameEn: "Steering Angle Sensor",
    title: "Steering Angle Sensor · Датчик угла руля",
    group: "Chassis",
    primarySystemId: "sys-sas",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x753,
    rx: 0x75b,
    abbr: "TPM",
    nameEn: "Tire Pressure Monitor",
    title: "Tire Pressure Monitor · Контроль давления в шинах",
    group: "Chassis",
    primarySystemId: "sys-tpm",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x787,
    rx: 0x78f,
    abbr: "ES",
    nameEn: "EyeSight",
    title: "EyeSight · Стереокамера и ассистенты ADAS",
    group: "Chassis",
    primarySystemId: "sys-es",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x784,
    rx: 0x78c,
    abbr: "ES2",
    nameEn: "EyeSight (legacy)",
    title: "EyeSight · Стереокамера (альтернативный адрес)",
    group: "Chassis",
    primarySystemId: "sys-es",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x785,
    rx: 0x78d,
    abbr: "MC",
    nameEn: "Wide Angle Mono Camera",
    title: "Wide Angle Mono Camera · Широкоугольная монокулярная камера",
    group: "Chassis",
    primarySystemId: "sys-mc",
    safetyCritical: true,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x743,
    rx: 0x74b,
    abbr: "RVDR",
    nameEn: "Rear Vehicle Detection (RH)",
    title: "Rear Radar RH · Правый радар слепых зон BSD / RCTA",
    group: "Chassis",
    primarySystemId: "sys-rvdr",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x742,
    rx: 0x74a,
    abbr: "RVDL",
    nameEn: "Rear Vehicle Detection (LH)",
    title: "Rear Radar LH · Левый радар слепых зон BSD / RCTA",
    group: "Chassis",
    primarySystemId: "sys-rvdl",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x790,
    rx: 0x798,
    abbr: "FCRR",
    nameEn: "Front Corner Radar (RH)",
    title: "Front Corner Radar RH · Правый передний угловой радар",
    group: "Chassis",
    primarySystemId: "sys-fcrr",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x791,
    rx: 0x799,
    abbr: "FCRL",
    nameEn: "Front Corner Radar (LH)",
    title: "Front Corner Radar LH · Левый передний угловой радар",
    group: "Chassis",
    primarySystemId: "sys-fcrl",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x752,
    rx: 0x75a,
    abbr: "BIU",
    nameEn: "Body Control",
    title: "Body Control · Центральный блок кузова (BIU)",
    group: "Body",
    primarySystemId: "sys-biu",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x744,
    rx: 0x74c,
    abbr: "FRM",
    nameEn: "Front Relay Control Module",
    title: "Front Relay Control · Передний блок реле (FRM)",
    group: "Body",
    primarySystemId: "sys-frm",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x783,
    rx: 0x78b,
    abbr: "MET",
    nameEn: "Combination Meter",
    title: "Combination Meter · Приборная панель",
    group: "Body",
    primarySystemId: "sys-met",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7c0,
    rx: 0x7c8,
    abbr: "MET2",
    nameEn: "Combination Meter (alt)",
    title: "Combination Meter · Приборная панель (альтернативный адрес)",
    group: "Body",
    primarySystemId: "sys-met",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7d0,
    rx: 0x7d8,
    abbr: "CCU",
    nameEn: "Cockpit Control (CP1 / AVN)",
    title: "Cockpit Control · Кокпит и мультимедиа CP1",
    group: "Body",
    primarySystemId: "sys-ccu",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7d5,
    rx: 0x7dd,
    abbr: "MFD",
    nameEn: "Multi-Function Display / Head Unit",
    title: "Multi-Function Display · Информационный дисплей и ГУ",
    group: "Body",
    primarySystemId: "sys-ccu",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7c4,
    rx: 0x7cc,
    abbr: "AC",
    nameEn: "Air Conditioner",
    title: "Air Conditioner · Климат-контроль Auto A/C",
    group: "Body",
    primarySystemId: "sys-ac",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x777,
    rx: 0x77f,
    abbr: "AC2",
    nameEn: "Air Conditioner (Gen4)",
    title: "Air Conditioner · Климат-контроль (альтернативный)",
    group: "Body",
    primarySystemId: "sys-ac",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x780,
    rx: 0x788,
    abbr: "AB",
    nameEn: "Airbag SRS",
    title: "Airbag · Подушки безопасности SRS",
    group: "Body",
    primarySystemId: "sys-ab",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x756,
    rx: 0x75e,
    abbr: "ODS",
    nameEn: "Occupant Detection",
    title: "Occupant Detection · Датчик присутствия пассажира ODS",
    group: "Body",
    primarySystemId: "sys-ab",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x786,
    rx: 0x78e,
    abbr: "RAB",
    nameEn: "Reverse Automatic Braking",
    title: "RAB · Задние сонары и автоторможение",
    group: "Body",
    primarySystemId: "sys-rab",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x701,
    rx: 0x709,
    abbr: "FSC",
    nameEn: "Front & Side Camera / Multi View",
    title: "Front & Side Camera · Камеры переднего и бокового обзора",
    group: "Body",
    primarySystemId: "sys-fsc",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x733,
    rx: 0x73b,
    abbr: "EAM",
    nameEn: "EyeSight Assist Monitor",
    title: "EyeSight Assist Monitor · Проекционный индикатор",
    group: "Body",
    primarySystemId: "sys-eam",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x704,
    rx: 0x70c,
    abbr: "DMN",
    nameEn: "Driver Monitor (DriverFocus)",
    title: "Driver Monitor · Камера мониторинга водителя DriverFocus",
    group: "Body",
    primarySystemId: "sys-dmn",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x763,
    rx: 0x76b,
    abbr: "CGTW",
    nameEn: "Central Gateway",
    title: "Central Gateway · Центральный межсетевой шлюз",
    group: "Body",
    primarySystemId: "sys-cgtw",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x750,
    rx: 0x758,
    abbr: "GW2",
    nameEn: "Sub-Bus Gateway",
    title: "Sub-Bus Gateway · Подшинный шлюз кузова",
    group: "Body",
    primarySystemId: "sys-cgtw",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7c1,
    rx: 0x7c9,
    abbr: "SMTP",
    nameEn: "Keyless Power Supply",
    title: "Smart Key Power · Питание кнопки старт-стоп",
    group: "Body",
    primarySystemId: "sys-smtp",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x7b4,
    rx: 0x7bc,
    abbr: "SMTC",
    nameEn: "Keyless Access Collation (H-Type)",
    title: "Smart Key Collation · Сличение смарт-ключа",
    group: "Body",
    primarySystemId: "sys-smtc",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x751,
    rx: 0x759,
    abbr: "KEY-D",
    nameEn: "Keyless Access (D-Type)",
    title: "Keyless Access · Бесключевой доступ (альтернативный)",
    group: "Body",
    primarySystemId: "sys-smtc",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x735,
    rx: 0x73d,
    abbr: "KLE",
    nameEn: "Keyless Entry",
    title: "Keyless Entry · Дистанционный радиоключ",
    group: "Body",
    primarySystemId: "sys-kle",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x747,
    rx: 0x74f,
    abbr: "LT",
    nameEn: "Headlight / Foglight (SRH / ADB)",
    title: "Headlight · Адаптивные фары SRH / ADB",
    group: "Body",
    primarySystemId: "sys-lt",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x74c,
    rx: 0x754,
    abbr: "LT2",
    nameEn: "Headlights (alt)",
    title: "Headlights · Блок управления фарами (альтернативный)",
    group: "Body",
    primarySystemId: "sys-lt",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x757,
    rx: 0x75f,
    abbr: "PRG",
    nameEn: "Power Rear Gate",
    title: "Power Rear Gate · Электропривод крышки багажника",
    group: "Body",
    primarySystemId: "sys-prg",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x754,
    rx: 0x75c,
    abbr: "SEAT",
    nameEn: "Power Seat Memory",
    title: "Power Seat Memory · Память водительского сиденья",
    group: "Body",
    primarySystemId: "sys-seat",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x721,
    rx: 0x729,
    abbr: "MIRD",
    nameEn: "Door Mirror (Driver)",
    title: "Door Mirror Driver · Зеркало водителя",
    group: "Body",
    primarySystemId: "sys-mird",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x722,
    rx: 0x72a,
    abbr: "MIRP",
    nameEn: "Door Mirror (Passenger)",
    title: "Door Mirror Passenger · Зеркало пассажира",
    group: "Body",
    primarySystemId: "sys-mirp",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x723,
    rx: 0x72b,
    abbr: "VS",
    nameEn: "Ventilation Seat",
    title: "Ventilation Seat · Вентиляция и подогрев сидений",
    group: "Body",
    primarySystemId: "sys-vs",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x776,
    rx: 0x77e,
    abbr: "TLM",
    nameEn: "Telematics (Starlink / DCM)",
    title: "Telematics · Блок телематики DCM / eCall",
    group: "Body",
    primarySystemId: "sys-tlm",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x765,
    rx: 0x76d,
    abbr: "TLM2",
    nameEn: "Telematics (alt)",
    title: "Telematics · Блок телематики (альтернативный)",
    group: "Body",
    primarySystemId: "sys-tlm",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x755,
    rx: 0x75d,
    abbr: "LRS",
    nameEn: "Light / Rain Sensor",
    title: "Light / Rain Sensor · Датчик света и дождя",
    group: "Body",
    primarySystemId: "sys-biu",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
  {
    tx: 0x782,
    rx: 0x78a,
    abbr: "ISS",
    nameEn: "Auto Start-Stop",
    title: "Auto Start-Stop · Система старт-стоп",
    group: "Powertrain",
    primarySystemId: "sys-egi",
    safetyCritical: false,
    canSafeClear: true,
    mitsubishiKwp: false,
  },
];

/**
 * Classifies a DTC as `current` vs `history` matching SSM4 ("Current" vs "History").
 * Per ISO 14229: bit 0 (`0x01`, `testFailed`) indicates a current fault; confirmed without `testFailed` (`0x08` / `0x28`) is `history`.
 */
export function classifySubaruDtcStatus(dtc: ModuleDtcItem): SubaruDtcSeverity {
  if (typeof dtc.statusByte === "number") {
    return (dtc.statusByte & 0x01) !== 0 ? "current" : "history";
  }
  return dtc.active ? "current" : "history";
}

export function getSubaruBlockScanStatus(report: ModuleDtcReport | undefined): SubaruBlockScanStatus {
  if (!report) return "unscanned";
  if (report.dtcReadStatus === "no_response") return "not_detected";
  if (report.dtcReadStatus && report.dtcReadStatus !== "ok") return report.dtcReadStatus;
  if (!report.responded) return "not_detected";
  // A reply (including an NRC) is not proof of a successful DTC read.
  if (!report.dtcReadStatus && !report.dtcs.length) return "incomplete";
  if (report.dtcs.length === 0) return report.dtcReadService === 0x03 ? "no_stored" : "no_dtc";
  const hasCurrent = report.dtcs.some((d) => classifySubaruDtcStatus(d) === "current");
  return hasCurrent ? "current" : "history";
}

export const SUBARU_READ_ERRORS = {
  refused: "Блок отказал в чтении",
  unsupported: "Чтение не поддерживается",
  incomplete: "Данные неполные",
};

export function subaruReadError(status: SubaruBlockScanStatus): string | null {
  return status === "refused" || status === "unsupported" || status === "incomplete"
    ? SUBARU_READ_ERRORS[status] : null;
}

const STATUS_SORT_RANK: Record<SubaruBlockScanStatus, number> = {
  current: 0,
  history: 1,
  incomplete: 2,
  refused: 2,
  unsupported: 2,
  no_dtc: 2,
  no_stored: 2,
  unscanned: 3,
  not_detected: 4,
};

/**
 * Mandatory sort order matching SSM4 / Mitsubishi Diagnostics:
 * 1) Current DTCs (top)
 * 2) History DTCs
 * 3) No DTC (responded, 0 faults)
 * 4) Unscanned
 * 5) Not detected / no response (bottom)
 */
export function sortSubaruScanReports<T extends { report?: ModuleDtcReport }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const sa = getSubaruBlockScanStatus(a.report);
    const sb = getSubaruBlockScanStatus(b.report);
    const rankDiff = STATUS_SORT_RANK[sa] - STATUS_SORT_RANK[sb];
    if (rankDiff !== 0) return rankDiff;
    const dtcDiff = (b.report?.dtcs.length ?? 0) - (a.report?.dtcs.length ?? 0);
    return dtcDiff;
  });
}

// ---------------------------------------------------------------------------
// SSM4 F2 Cancel Code Specifications
// ---------------------------------------------------------------------------
const CANCEL_CODES_BY_TX: Record<string, readonly SubaruCancelCodeSpec[]> = {
  "7E0": [
    {
      id: "egi-cancel-cruise",
      nameEn: "Cruise Control / Auto Start-Stop Cancel Code",
      nameRu: "Коды отмены круиз-контроля и Auto Start-Stop",
      txHex: "7E0",
      rxHex: "7E8",
      explanationRu:
        "Показывает причины, по которым ECM отменил круиз-контроль или запретил остановку двигателя Start-Stop (счётчик IG, перегрев, датчик нейтрали/тормоза).",
      readPayloads: ["22101E", "2214E0", "2214F8", "0101"],
    },
  ],
  "7E1": [
    {
      id: "tm-cancel-iss",
      nameEn: "CVT / Start-Stop Inhibit Code (AS.FCLT)",
      nameRu: "Коды запрета Start-Stop и блокировок вариатора (TM)",
      txHex: "7E1",
      rxHex: "7E9",
      explanationRu:
        "Считывает внутренние флаги запрета трансмиссии и готовность электронасоса EOP.",
      readPayloads: ["22104C", "221051", "22105D", "2214E9", "2214EA", "221501"],
    },
  ],
  "7B0": [
    {
      id: "bc-cancel-vdc",
      nameEn: "VDC / AVH / EPB Temporary Cancel History",
      nameRu: "Коды временного отключения VDC / Auto Vehicle Hold",
      txHex: "7B0",
      rxHex: "7B8",
      explanationRu:
        "Показывает условия, вызвавшие временную деактивацию AVH или VDC (датчик угла руля, просадка напряжения, температура тормозов).",
      readPayloads: ["22102B", "221001", "221006", "1902FF"],
    },
  ],
  "787": [
    {
      id: "es-cancel-stop",
      nameEn: "EyeSight Temporary Stop Cause (0..31)",
      nameRu: "Причины временной остановки EyeSight (белый индикатор камеры)",
      txHex: "787",
      rxHex: "78F",
      explanationRu:
        "Считывает последние причины временного отключения стереокамеры EyeSight (засветка солнцем, туман/запотевание стекла, низкий контраст, загрязнение, ошибка от VDC/ECM).",
      readPayloads: ["224001", "224002", "224003", "2243E1", "2243E2", "1902FF"],
    },
  ],
  "786": [
    {
      id: "rab-cancel-stop",
      nameEn: "RAB Temporary Inhibit & Sensor Blanking",
      nameRu: "Причины временной блокировки RAB (грязь / прицеп)",
      txHex: "786",
      rxHex: "78E",
      explanationRu: "Проверяет регистры блокировки сонаров и историю временного отключения RAB.",
      readPayloads: ["22101E", "221033", "2210AB"],
    },
  ],
  "704": [
    {
      id: "dmn-cancel-stop",
      nameEn: "DriverFocus DMS Temporary Stop Status",
      nameRu: "Причины временной остановки камеры DriverFocus",
      txHex: "704",
      rxHex: "70C",
      explanationRu: "Проверяет флаги засветки ИК-камеры, перекрытия рулём или солнцезащитными очками.",
      readPayloads: ["221060", "221061", "221025"],
    },
  ],
};

// ---------------------------------------------------------------------------
function sanitizeWorkSupport(items: readonly SubaruWorkSupportItem[]): SubaruWorkSupportItem[] {
  return items.filter((item) => !EXCLUDED_SUBARU_CODING_WORK_IDS.has(item.id));
}

export interface SubaruVehicleContext {
  vehicleId?: string | null;
  vin?: string | null;
  modelYear?: number | null;
  reportsByTx?: Record<string, ModuleDtcReport>;
}

export interface SubaruVehicleRouting {
  chassisSeries: string | null;
  modelYear: number | null;
  sgpGen2Powertrain: boolean;
  usesSubBusPrg7D: boolean;
  usesSubBusSeatAB: boolean;
  usesUnifiedSmt751: boolean;
  usesAc777: boolean;
  acDtmVariant: "12405" | "12404" | "12401";
  usesMfd7D5: boolean;
  usesBrzPs7A1: boolean;
}

/**
 * Heuristics for read-only discovery outside the imported VIN tables.
 */
export function resolveSubaruVehicleRouting(context?: SubaruVehicleContext): SubaruVehicleRouting {
  const cleanVin = context?.vin ? context.vin.trim().toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  const decoded = cleanVin.length >= 5 ? decodeSubaruVinInfo(cleanVin) : null;
  const vehicleId = context?.vehicleId ?? decoded?.vehicle?.id ?? null;
  const modelYear = context?.modelYear ?? decoded?.modelYear ?? null;
  const wmi = cleanVin.slice(0, 3);
  const chassisSeries =
    decoded?.vehicle && (wmi === "JF1" || wmi === "JF2" || wmi === "4S3" || wmi === "4S4")
      ? cleanVin.slice(3, 5)
      : null;

  // SGP Gen2 Powertrain (`7A2->7AA` EGI & `7A3->7AB` TM):
  // BT/BW (Outback VI / Legacy VII), WM (Ascent), VB/VN (WRX II / Levorg II),
  // GU (Crosstrek III / Impreza VI), SL (Forester VI 2025+), ZD (BRZ II).
  let sgpGen2Powertrain = false;
  if (chassisSeries) {
    sgpGen2Powertrain = ["BT", "BW", "WM", "VB", "VN", "GU", "SL", "ZD"].includes(chassisSeries);
  } else if (
    vehicleId === "bt-outback-sgp" ||
    vehicleId === "wm-ascent-sgp" ||
    vehicleId === "zd8-brz"
  ) {
    sgpGen2Powertrain = true;
  } else if (vehicleId === "va-vm-vb-wrx-levorg") {
    sgpGen2Powertrain = modelYear == null ? true : modelYear >= 2022;
  } else if (vehicleId === "gt-gk-xv-impreza-sgp") {
    sgpGen2Powertrain = modelYear != null && modelYear >= 2024;
  } else if (vehicleId === "sk-forester-sgp") {
    sgpGen2Powertrain = modelYear != null && modelYear >= 2025;
  }

  // PRG on sub-bus `750->758 [N_TA=7D]`: Forester SK/SJ, Ascent WM, Outback BS, Levorg VN/VM
  const usesSubBusPrg7D = chassisSeries
    ? ["SK", "SJ", "WM", "BS", "BN", "VN", "VM"].includes(chassisSeries)
    : vehicleId === "wm-ascent-sgp" ||
      vehicleId === "bn-bs-sj-gen4" ||
      (vehicleId === "sk-forester-sgp" && (modelYear == null || modelYear < 2025));

  // SEAT on sub-bus `750->758 [N_TA=AB]`: SK, GT/GK, BS/BN/SJ, VA/VM, early WM (<=2022)
  const usesSubBusSeatAB = chassisSeries
    ? ["SK", "GT", "GK", "BS", "BN", "SJ", "GP", "GJ", "VA", "VM"].includes(chassisSeries) ||
      (chassisSeries === "WM" && modelYear != null && modelYear <= 2022)
    : vehicleId === "bn-bs-sj-gen4" ||
      (vehicleId === "sk-forester-sgp" && (modelYear == null || modelYear < 2025)) ||
      (vehicleId === "gt-gk-xv-impreza-sgp" && (modelYear == null || modelYear < 2024)) ||
      (vehicleId === "va-vm-vb-wrx-levorg" && modelYear != null && modelYear < 2022) ||
      (vehicleId === "wm-ascent-sgp" && modelYear != null && modelYear <= 2022);

  // Unified Keyless Access `SMT` (`751->759`) vs split `SMTP` (`7C1`) / `SMTC` (`7B4`)
  const usesUnifiedSmt751 = chassisSeries
    ? ["BS", "BN", "SJ", "GP", "GJ", "VA", "VM", "GT", "GK", "ZC"].includes(chassisSeries) ||
      (chassisSeries === "SK" && modelYear != null && modelYear <= 2021) ||
      (chassisSeries === "WM" && modelYear != null && modelYear <= 2022)
    : vehicleId === "bn-bs-sj-gen4" ||
      (vehicleId === "gt-gk-xv-impreza-sgp" && modelYear != null && modelYear < 2024) ||
      (vehicleId === "va-vm-vb-wrx-levorg" && modelYear != null && modelYear < 2022) ||
      (vehicleId === "sk-forester-sgp" && modelYear != null && modelYear <= 2021) ||
      (vehicleId === "wm-ascent-sgp" && modelYear != null && modelYear <= 2022);

  // Outback V / Legacy VI (`BS`/`BN`) Auto A/C uses `777->77F` (`12404_DTM.xml`)
  const usesAc777 = chassisSeries
    ? chassisSeries === "BS" || chassisSeries === "BN"
    : vehicleId === "bn-bs-sj-gen4";

  let acDtmVariant: "12405" | "12404" | "12401" = "12405";
  if (chassisSeries && ["SJ", "GP", "GJ", "VA", "VM", "ZC"].includes(chassisSeries)) {
    acDtmVariant = "12401";
  } else if (usesAc777) {
    acDtmVariant = "12404";
  } else if (vehicleId === "va-vm-vb-wrx-levorg" && modelYear != null && modelYear < 2022) {
    acDtmVariant = "12401";
  }

  // Gen4 / VA / VM Multi-Function Display (`7D5->7DD`, `12450_DTM.xml`) vs CP1 `CCU` (`7D0->7D8`, `12535_DTM.xml`)
  const mfd7D5RespondedOnly =
    Boolean(context?.reportsByTx?.["7D5"]?.responded) &&
    !context?.reportsByTx?.["7D0"]?.responded;
  const usesMfd7D5 =
    mfd7D5RespondedOnly ||
    (chassisSeries
      ? ["SJ", "GP", "GJ", "VA", "VM", "BS", "BN"].includes(chassisSeries)
      : vehicleId === "bn-bs-sj-gen4" ||
        (vehicleId === "va-vm-vb-wrx-levorg" && modelYear != null && modelYear < 2022));

  // BRZ ZC6 / ZD8 Power Steering (`7A1->7A9`)
  const usesBrzPs7A1 = chassisSeries
    ? chassisSeries === "ZD" || chassisSeries === "ZC"
    : vehicleId === "zd8-brz";

  return {
    chassisSeries,
    modelYear,
    sgpGen2Powertrain,
    usesSubBusPrg7D,
    usesSubBusSeatAB,
    usesUnifiedSmt751,
    usesAc777,
    acDtmVariant,
    usesMfd7D5,
    usesBrzPs7A1,
  };
}

// Keep the independent legacy scan endpoints even when no model-specific
// table is installed. ODS, LRS and ISS must not borrow their parent ECU's menu.
const legacyDtcSystems: Ssm4SystemEntry[] = SUBARU_ALL_DTC_TARGETS
  .filter((t) => ["DCCD", "DAM", "HPM", "MC", "ODS", "LRS", "ISS"].includes(t.abbr))
  .map((t) => ({
    id: `sys-${t.abbr.toLowerCase()}`, abbr: t.abbr, nameEn: t.nameEn, nameRu: t.title,
    txHex: t.tx.toString(16).toUpperCase(), rxHex: t.rx.toString(16).toUpperCase(),
    ecuId: -1, ssmDtmId: 0, functions: [1], supportsCustomize: false,
    group: t.group, safetyCritical: t.safetyCritical, canSafeClear: t.canSafeClear,
  }));

export function getSubaruSystems(context?: SubaruVehicleContext): readonly Ssm4SystemEntry[] {
  const blocks = subaruDbBlocks(context?.vin, context);
  if (!blocks) return context ? [...SSM4_FULL_SYSTEMS, ...legacyDtcSystems] : SSM4_FULL_SYSTEMS;
  return blocks.flatMap((block): Ssm4SystemEntry[] => {
    const target = block.targets[0];
    if (!target) return [];
    const base = SSM4_FULL_SYSTEMS.find((s) => s.abbr === block.abbr);
    const meta = SUBARU_ALL_DTC_TARGETS.find((t) => t.abbr === block.abbr);
    return [{
      id: base?.id ?? `sys-${block.abbr.toLowerCase()}`,
      abbr: block.abbr,
      nameEn: block.nameEn ?? base?.nameEn ?? meta?.nameEn ?? block.abbr,
      nameRu: block.nameRu ?? base?.nameRu ?? meta?.title ?? block.abbr,
      group: base?.group ?? meta?.group ?? "Body",
      ecuId: base?.ecuId ?? -1,
      functions: base?.functions ?? [],
      ssmDtmId: block.dtm[0] ?? 0,
      safetyCritical: base?.safetyCritical ?? meta?.safetyCritical ?? true,
      canSafeClear: base?.canSafeClear ?? meta?.canSafeClear ?? false,
      supportsCustomize: block.ctm.length > 0,
      ...target,
    }];
  });
}

export function getSubaruBlockProfile(
  system: Ssm4SystemEntry,
  context?: SubaruVehicleContext,
): SubaruBlockProfile {
  const db = subaruDbBlock(context?.vin, system.abbr, context);
  const absent = !db && !!subaruDbBlocks(context?.vin, context);
  const tx = SSM4_FULL_SYSTEMS.find((s) => s.id === system.id)?.txHex;
  if (db && !db.targets.some((t) => t.txHex === system.txHex && t.rxHex === system.rxHex && t.nTaHex === system.nTaHex)) {
    system = { ...system, nTaHex: undefined, ...db.targets[0], ssmDtmId: db.dtm[0] ?? 0 };
  }
  const baseCancelCodes = absent || !tx ? [] : (CANCEL_CODES_BY_TX[tx] ?? [])
    .map((code) => ({ ...code, txHex: system.txHex, rxHex: system.rxHex }));
  const xmlCancelCodes: SubaruCancelCodeSpec[] = [];
  if (!absent) {
    for (const [prefix, entry] of Object.entries(CANCEL_CODE_TABLES)) {
      if (!entry.owners.includes(system.abbr)) continue;
      for (const cat of entry.categories) {
        const id = `${system.id}-cc-${prefix}-${cat.catId}`;
        if (baseCancelCodes.some((c) => c.nameEn.toLowerCase() === cat.nameEn.toLowerCase())) continue;
        xmlCancelCodes.push({
          id,
          nameEn: cat.nameEn,
          nameRu: cat.nameRu,
          txHex: system.txHex,
          rxHex: system.rxHex,
          explanationRu: `Коды отмены SSM4 (${cat.nameRu}, ${cat.codeCount} флагов состояния).`,
          readPayloads: cat.readPayloads,
        });
      }
    }
  }
  const cancelCodes = [...baseCancelCodes, ...xmlCancelCodes];
  const fallbackCtm: readonly number[] =
    system.abbr === "MIRP"
      ? [12600]
      : system.abbr === "SMTP" || system.abbr === "SMTC"
        ? [12231]
        : system.abbr === "MET"
          ? [12440]
          : (system.ssmDtmId ?? 0) > 0
            ? [system.ssmDtmId!]
            : [];
  const customizeItems = absent ? [] : subaruCustomizeItems(system, db ? db.ctm : fallbackCtm);
  let signals: readonly Ssm4SignalDef[] =
    system.ssmDtmId === 0
      ? []
      : system.id === "sys-egi"
        ? SSM4_SIGNALS.filter((s) => s.systemIds?.includes("sys-egi"))
        : SSM4_SIGNALS.filter((s) =>
            s.systemIds ? s.systemIds.includes(system.id) : s.ecuId === system.ecuId,
          );

  if (db) {
    // The UI aliases a standalone MFD and unified keyless as CCU/SMTC.
    // Use the original XML name to validate their monitor tables.
    const dtmSystem = system.abbr === "CCU" && db.dtm.includes(12450)
      ? { ...system, abbr: "MFD" }
      : system.abbr === "SMTC" && system.txHex === "751"
        ? { ...system, abbr: "SMT" } : system;
    signals = db.dtm.length ? subaruDtmSignals(dtmSystem, db.dtm, signals) : [];
  } else if (absent) {
    signals = [];
  } else if (context && signals.length > 0) {
    const routing = resolveSubaruVehicleRouting(context);
    if (system.id === "sys-ac") {
      if (routing.acDtmVariant === "12401") {
        signals = signals.filter(
          (s) => s.addressOrDid !== "1222" && s.addressOrDid !== "1250",
        );
      } else if (routing.acDtmVariant === "12404") {
        signals = signals.filter((s) => s.addressOrDid !== "1250");
      }
    } else if (system.id === "sys-ccu" && routing.usesMfd7D5 && !context.reportsByTx?.["7D0"]?.responded) {
      const mfdSharedDids = new Set(["1021", "1022", "1023", "1025"]);
      signals = signals.filter((s) => mfdSharedDids.has(s.addressOrDid.toUpperCase()));
    }
  }

  const inventory = absent ? null : subaruProcedureCatalog(system, db, signals);
  const activeTests = inventory?.activeTests ?? [];
  const workSupport = sanitizeWorkSupport(inventory?.workSupport ?? []);
  const tabs: SubaruFunctionTabId[] = ["dtc"];
  if (cancelCodes.length > 0) {
    tabs.push("cancel-code");
  }
  if (signals.length > 0) {
    tabs.push("data-monitor");
  }
  if (activeTests.length > 0) {
    tabs.push("active-test");
  }
  tabs.push("work-support");
  if (customizeItems.length > 0) {
    tabs.push("customize");
  }
  tabs.push("ecu-info");

  return {
    system,
    tabs,
    activeTests,
    workSupport,
    cancelCodes,
    customizeItems,
    signals,
  };
}

export function getAllSubaruBlockProfiles(context?: SubaruVehicleContext): SubaruBlockProfile[] {
  return getSubaruSystems(context).map((sys) => getSubaruBlockProfile(sys, context));
}

export interface SubaruCanTargetPair {
  txHex: string;
  rxHex: string;
  nTaHex?: string;
}

export function subaruTargetReportKey(txHex: string, nTaHex?: string | null): string {
  const cleanTx = txHex.trim().toUpperCase();
  const cleanNta = nTaHex ? nTaHex.trim().toUpperCase().replace(/^0X/, "") : "";
  return cleanNta ? `${cleanTx}:${cleanNta}` : cleanTx;
}

function prioritizeRespondingTargets(
  targets: SubaruCanTargetPair[],
  reportsByTx?: Record<string, ModuleDtcReport>,
): SubaruCanTargetPair[] {
  if (!reportsByTx || targets.length <= 1) return targets;
  const responded: SubaruCanTargetPair[] = [];
  const rest: SubaruCanTargetPair[] = [];
  for (const t of targets) {
    if (reportsByTx[subaruTargetReportKey(t.txHex, t.nTaHex)]?.responded) {
      responded.push(t);
    } else {
      rest.push(t);
    }
  }
  return responded.length > 0 ? [...responded, ...rest] : targets;
}

/**
 * Resolves ordered candidate CAN (tx, rx, nTaHex) pairs for a Subaru logical system.
 * When `context` (VIN / selected model / scan reports) is supplied, prioritizes the exact
 * physical ECU address used on that chassis generation plus any live responding module.
 */
export function getSubaruCandidateCanTargets(
  txHex: string,
  rxHex: string,
  nTaHex?: string | null,
  context?: SubaruVehicleContext,
  systemAbbr?: string,
): SubaruCanTargetPair[] {
  const cleanTx = txHex.trim().toUpperCase();
  const cleanRx = rxHex.trim().toUpperCase();
  const cleanNta = nTaHex ? nTaHex.trim().toUpperCase().replace(/^0X/, "") : undefined;
  const primary: SubaruCanTargetPair = cleanNta
    ? { txHex: cleanTx, rxHex: cleanRx, nTaHex: cleanNta }
    : { txHex: cleanTx, rxHex: cleanRx };

  const blocks = subaruDbBlocks(context?.vin, context);
  if (blocks) {
    const matches = (t: SubaruCanTargetPair) =>
      t.txHex === cleanTx && t.rxHex === cleanRx && t.nTaHex === cleanNta;
    const original = SSM4_FULL_SYSTEMS.find(matches);
    const block = systemAbbr
      ? blocks.find((b) => b.abbr === systemAbbr && b.targets.some(matches))
      : blocks.find((b) => b.targets.some(matches)) ?? blocks.find((b) => b.abbr === original?.abbr);
    if (!block) return [];
    return prioritizeRespondingTargets([...block.targets], context?.reportsByTx);
  }
  if (cleanTx === "750" && !cleanNta) return [];
  if (cleanNta) {
    return [primary];
  }

  // Zero-context call preserves deterministic default order
  if (!context) {
    if (cleanTx === "7E1") {
      return [{ txHex: "7A3", rxHex: "7AB" }, primary];
    }
    if (cleanTx === "7E0") {
      return [primary, { txHex: "7A2", rxHex: "7AA" }];
    }
    if (cleanTx === "783") {
      return [primary, { txHex: "7C0", rxHex: "7C8" }];
    }
    if (cleanTx === "7C4") {
      return [primary, { txHex: "777", rxHex: "77F" }];
    }
    if (cleanTx === "752") {
      return [primary, { txHex: "740", rxHex: "748" }];
    }
    if (cleanTx === "787") {
      return [primary, { txHex: "784", rxHex: "78C" }];
    }
    if (cleanTx === "747") {
      return [primary, { txHex: "74C", rxHex: "754" }];
    }
    if (cleanTx === "74C") {
      return [primary, { txHex: "747", rxHex: "74F" }];
    }
    if (cleanTx === "7D0") {
      return [primary, { txHex: "7D5", rxHex: "7DD" }];
    }
    if (cleanTx === "7D5") {
      return [primary, { txHex: "7D0", rxHex: "7D8" }];
    }
    if (cleanTx === "776") {
      return [primary, { txHex: "765", rxHex: "76D" }];
    }
    if (cleanTx === "765") {
      return [primary, { txHex: "776", rxHex: "77E" }];
    }
    if (cleanTx === "7C1" || cleanTx === "7B4") {
      return [primary, { txHex: "751", rxHex: "759" }];
    }
    if (cleanTx === "757") {
      return [primary, { txHex: "750", rxHex: "758", nTaHex: "7D" }];
    }
    if (cleanTx === "754") {
      return [primary, { txHex: "750", rxHex: "758", nTaHex: "AB" }];
    }
    return [primary];
  }

  const routing = resolveSubaruVehicleRouting(context);
  let targets: SubaruCanTargetPair[];

  if (cleanTx === "7E1" || cleanTx === "7A3") {
    const sgp2: SubaruCanTargetPair = { txHex: "7A3", rxHex: "7AB" };
    const std: SubaruCanTargetPair = { txHex: "7E1", rxHex: "7E9" };
    targets = routing.sgpGen2Powertrain ? [sgp2, std] : [std, sgp2];
  } else if (cleanTx === "7E0" || cleanTx === "7A2") {
    const sgp2: SubaruCanTargetPair = { txHex: "7A2", rxHex: "7AA" };
    const std: SubaruCanTargetPair = { txHex: "7E0", rxHex: "7E8" };
    targets = routing.sgpGen2Powertrain ? [sgp2, std] : [std, sgp2];
  } else if (cleanTx === "746" || cleanTx === "7A1") {
    const std: SubaruCanTargetPair = { txHex: "746", rxHex: "74E" };
    const brz: SubaruCanTargetPair = { txHex: "7A1", rxHex: "7A9" };
    targets = routing.usesBrzPs7A1 ? [brz, std] : [std, brz];
  } else if (cleanTx === "783") {
    targets = [primary, { txHex: "7C0", rxHex: "7C8" }];
  } else if (cleanTx === "7C4" || cleanTx === "777") {
    const sgp: SubaruCanTargetPair = { txHex: "7C4", rxHex: "7CC" };
    const gen4: SubaruCanTargetPair = { txHex: "777", rxHex: "77F" };
    targets = routing.usesAc777 ? [gen4, sgp] : [sgp, gen4];
  } else if (cleanTx === "752") {
    targets = [primary, { txHex: "740", rxHex: "748" }];
  } else if (cleanTx === "787") {
    targets = [primary, { txHex: "784", rxHex: "78C" }];
  } else if (cleanTx === "747") {
    targets = [primary, { txHex: "74C", rxHex: "754" }];
  } else if (cleanTx === "74C") {
    targets = [primary, { txHex: "747", rxHex: "74F" }];
  } else if (cleanTx === "7D0" || cleanTx === "7D5") {
    const ccu: SubaruCanTargetPair = { txHex: "7D0", rxHex: "7D8" };
    const mfd: SubaruCanTargetPair = { txHex: "7D5", rxHex: "7DD" };
    targets = routing.usesMfd7D5 ? [mfd, ccu] : [ccu, mfd];
  } else if (cleanTx === "776") {
    targets = [primary, { txHex: "765", rxHex: "76D" }];
  } else if (cleanTx === "765") {
    targets = [primary, { txHex: "776", rxHex: "77E" }];
  } else if (cleanTx === "7C1" || cleanTx === "7B4") {
    const smt: SubaruCanTargetPair = { txHex: "751", rxHex: "759" };
    targets = routing.usesUnifiedSmt751 ? [smt, primary] : [primary, smt];
  } else if (cleanTx === "757") {
    const subBusPrg: SubaruCanTargetPair = { txHex: "750", rxHex: "758", nTaHex: "7D" };
    targets = routing.usesSubBusPrg7D ? [subBusPrg, primary] : [primary, subBusPrg];
  } else if (cleanTx === "754") {
    const subBusSeat: SubaruCanTargetPair = { txHex: "750", rxHex: "758", nTaHex: "AB" };
    targets = routing.usesSubBusSeatAB ? [subBusSeat, primary] : [primary, subBusSeat];
  } else {
    targets = [primary];
  }

  return prioritizeRespondingTargets(targets, context.reportsByTx);
}

const CANDIDATE_REPORT_RANK: Record<SubaruBlockScanStatus, number> = {
  current: 0,
  history: 1,
  no_dtc: 2,
  no_stored: 3,
  incomplete: 4,
  refused: 4,
  unsupported: 4,
  unscanned: 5,
  not_detected: 6,
};

/**
 * Picks the most informative DTC scan report for a logical system across its
 * primary and alternate physical CAN IDs (respecting ISO-TP Extended `nTaHex` isolation).
 */
export function pickSubaruSystemReport(
  system: { txHex: string; rxHex?: string; nTaHex?: string; abbr?: string },
  reportsByTx: Record<string, ModuleDtcReport>,
  context?: SubaruVehicleContext,
): ModuleDtcReport | undefined {
  const tx = system.txHex.trim().toUpperCase();
  const rx = (system.rxHex ?? "7FF").trim().toUpperCase();
  const candidates = getSubaruCandidateCanTargets(tx, rx, system.nTaHex, context, system.abbr).flatMap((t) => {
    const key = subaruTargetReportKey(t.txHex, t.nTaHex);
    const r = reportsByTx[key];
    return r && key === subaruTargetReportKey(r.txHex, r.nTaHex) &&
      (!system.rxHex || r.rxHex === t.rxHex) ? [r] : [];
  });
  if (candidates.length === 0) return undefined;

  return candidates.sort((a, b) => {
    const rankDiff =
      CANDIDATE_REPORT_RANK[getSubaruBlockScanStatus(a)] -
      CANDIDATE_REPORT_RANK[getSubaruBlockScanStatus(b)];
    if (rankDiff !== 0) return rankDiff;
    return b.dtcs.length - a.dtcs.length;
  })[0];
}

export function isSubaruTxSafeToClear(txHex: string, nTaHex?: string): boolean {
  const key = subaruTargetReportKey(txHex, nTaHex);
  if (key.startsWith("750:")) {
    return SSM4_FULL_SYSTEMS.some((s) =>
      s.canSafeClear && subaruTargetReportKey(s.txHex, s.nTaHex) === key)
      || key === "750:7D" || key === "750:AB";
  }
  return key !== "750" && SUBARU_ALL_DTC_TARGETS.some((t) =>
    t.canSafeClear && t.tx.toString(16).toUpperCase() === key);
}

export type SubaruScanTarget = (typeof SUBARU_ALL_DTC_TARGETS)[number] & {
  key: string;
  systemIds: string[];
};

export function getSubaruScanTargets(context: SubaruVehicleContext): SubaruScanTarget[] {
  const targets = new Map<string, SubaruScanTarget>();
  // A model-year database selects menus, not the standard DTC service.
  // Require a recognized Subaru or an explicit model selection without VIN.
  const identified = context.vin
    ? validSubaruVinChecksum(context.vin) && !!matchSsm4VehicleByVin(context.vin)
    : SSM4_VEHICLES.some((v) => v.id === context.vehicleId);
  for (const system of getSubaruSystems(context)) {
    const db = subaruDbBlock(context.vin, system.abbr, context);
    if (db && !db.dtc.length) continue;
    const pairs = db?.targets ?? getSubaruCandidateCanTargets(
      system.txHex, system.rxHex, system.nTaHex, context,
    );
    for (const { txHex, rxHex, nTaHex } of pairs) {
      const key = subaruTargetReportKey(txHex, nTaHex);
      if (key === "750") continue;
      const existing = targets.get(key);
      if (existing) {
        existing.systemIds.push(system.id);
        // 21MY WRX: engine and brake vacuum pump can share a physical endpoint.
        // Do not infer which ECU will handle a write from the address alone.
        if (existing.primarySystemId !== system.id) {
          existing.canSafeClear = false;
          if (db) existing.dtcDbIds = [...new Set([...(existing.dtcDbIds ?? []), ...db.dtc])];
          existing.abbr += ` / ${system.abbr}`;
          existing.nameEn += ` / ${system.nameEn}`;
          existing.title += ` / ${system.nameRu}`;
        }
        continue;
      }
      targets.set(key, {
        key, tx: parseInt(txHex, 16), rx: parseInt(rxHex, 16), nTaHex,
        title: system.nameRu, abbr: system.abbr, nameEn: system.nameEn,
        group: system.group, primarySystemId: system.id, systemIds: [system.id],
        safetyCritical: system.safetyCritical,
        canSafeClear: identified && system.canSafeClear && isSubaruTxSafeToClear(txHex, nTaHex),
        dtcDbIds: db?.dtc, mitsubishiKwp: false,
        mode03Fallback: !nTaHex && (txHex === "7E0" || txHex === "7E1"),
      });
    }
  }
  return [...targets.values()];
}

export function canClearSubaruReport(
  report: ModuleDtcReport | undefined,
  target: SubaruScanTarget | undefined,
): report is ModuleDtcReport {
  return !!report && !!target?.canSafeClear && report.canSafeClear && report.responded &&
    report.dtcReadStatus === "ok" && report.dtcs.length > 0 &&
    (report.dtcReadService !== 0x03 || !!target.mode03Fallback) &&
    target.key === subaruTargetReportKey(report.txHex, report.nTaHex) &&
    target.rx.toString(16).toUpperCase() === report.rxHex;
}

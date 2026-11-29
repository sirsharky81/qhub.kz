import {
  getSsm4YywDidKeysForSchema,
  listSsm4YywOptionsForAppliedModel,
  yywFingerprintToDidByteMap,
  type EyesightDidSchema,
} from "./subaru-ssm4-yyw-fingerprints";

export interface SubaruEyesightDidMeta {
  did: string;
  titleRu: string;
  descriptionRu: string;
}

export interface SubaruEyesightDidValueOption {
  hex: string;
  labelRu: string;
  exampleOptions: string[];
}

export interface SubaruEyesightDidSpec {
  meta: SubaruEyesightDidMeta;
  options: SubaruEyesightDidValueOption[];
}

const EYESIGHT_DID_META: Record<string, SubaruEyesightDidMeta> = {
  "3501": {
    did: "3501",
    titleRu: "Серия / поколение",
    descriptionRu: "Регистрация модели EyeSight: поколение и серия (3501).",
  },
  "3502": {
    did: "3502",
    titleRu: "Рынок / регион",
    descriptionRu: "Байт рынка SGP: 20/21 — США, 30/31 — Канада (3502).",
  },
  "3503": {
    did: "3503",
    titleRu: "Кузов / привод",
    descriptionRu: "Кузов и привод в регистрации EyeSight (3503).",
  },
  "3504": {
    did: "3504",
    titleRu: "Комплектация",
    descriptionRu: "Комплектация и пакет опций (3504).",
  },
  "3505": {
    did: "3505",
    titleRu: "Двигатель / ISS / HEV",
    descriptionRu: "Двигатель, ISS и HEV (3505).",
  },
  "3506": {
    did: "3506",
    titleRu: "КПП",
    descriptionRu: "Трансмиссия и спецификация КПП (3506).",
  },
  "3507": {
    did: "3507",
    titleRu: "Мотор / трансмиссия",
    descriptionRu: "Связка мотор–трансмиссия (3507).",
  },
  "3508": {
    did: "3508",
    titleRu: "Опции / тормоза",
    descriptionRu: "Опции и размер тормозов (3508).",
  },
  "3509": {
    did: "3509",
    titleRu: "Шины / пакет",
    descriptionRu: "Размер шин и пакет опций (3509).",
  },
  "350A": {
    did: "350A",
    titleRu: "Год / оснащение",
    descriptionRu: "Модельный год и оснащение (350A).",
  },
  "350B": {
    did: "350B",
    titleRu: "Доп. параметр 11",
    descriptionRu: "Дополнительный байт регистрации (350B).",
  },
  "350C": {
    did: "350C",
    titleRu: "Доп. параметр 12",
    descriptionRu: "Дополнительный байт регистрации (350C).",
  },
  "350D": {
    did: "350D",
    titleRu: "Доп. параметр 13",
    descriptionRu: "Дополнительный байт регистрации (350D).",
  },
  "350E": {
    did: "350E",
    titleRu: "Доп. параметр 14",
    descriptionRu: "Дополнительный байт регистрации (350E).",
  },
  "350F": {
    did: "350F",
    titleRu: "Доп. параметр 15",
    descriptionRu: "Дополнительный байт регистрации (350F).",
  },
  "3510": {
    did: "3510",
    titleRu: "Доп. параметр 16",
    descriptionRu: "Дополнительный байт регистрации (3510).",
  },
  "3091": {
    did: "3091",
    titleRu: "Серия авто",
    descriptionRu: "Legacy EyeSight: серия автомобиля (3091).",
  },
  "3092": {
    did: "3092",
    titleRu: "Тип кузова",
    descriptionRu: "Legacy EyeSight: форма кузова (3092).",
  },
  "3093": {
    did: "3093",
    titleRu: "Комплектация",
    descriptionRu: "Legacy EyeSight: комплектация (3093).",
  },
  "3094": {
    did: "3094",
    titleRu: "Рынок / регион",
    descriptionRu: "Legacy EyeSight: рынок, 02 — США, 03 — Канада (3094).",
  },
  "3095": {
    did: "3095",
    titleRu: "ISS",
    descriptionRu: "Legacy EyeSight: система ISS (3095).",
  },
  "3096": {
    did: "3096",
    titleRu: "HEV",
    descriptionRu: "Legacy EyeSight: система HEV (3096).",
  },
  "3097": {
    did: "3097",
    titleRu: "Двигатель",
    descriptionRu: "Legacy EyeSight: двигатель (3097).",
  },
  "3098": {
    did: "3098",
    titleRu: "Трансмиссия",
    descriptionRu: "Legacy EyeSight: КПП (3098).",
  },
  "3099": {
    did: "3099",
    titleRu: "Привод",
    descriptionRu: "Legacy EyeSight: привод (3099).",
  },
  "309A": {
    did: "309A",
    titleRu: "Размер тормозов",
    descriptionRu: "Legacy EyeSight: размер тормозов (309A).",
  },
  "309B": {
    did: "309B",
    titleRu: "Размер шин",
    descriptionRu: "Legacy EyeSight: размер шин (309B).",
  },
  "309C": {
    did: "309C",
    titleRu: "Модельный год",
    descriptionRu: "Legacy EyeSight: модельный год (309C).",
  },
  "309D": {
    did: "309D",
    titleRu: "Прочие параметры",
    descriptionRu: "Legacy EyeSight: прочие параметры (309D).",
  },
};

function metaFor(did: string): SubaruEyesightDidMeta {
  return (
    EYESIGHT_DID_META[did] ?? {
      did,
      titleRu: `DID ${did}`,
      descriptionRu: `Вариантный DID EyeSight ${did}.`,
    }
  );
}

/** Human-readable label for a known EyeSight variant byte. Unknown bytes stay as 0xHH. */
export function decodeSubaruEyesightDidByte(did: string, hex: string): string {
  const cleanDid = did.trim().toUpperCase();
  const cleanHex = hex.trim().toUpperCase().slice(0, 2);
  if (!/^[0-9A-F]{2}$/.test(cleanHex)) return hex.trim() || "—";
  if (cleanDid === "3502") {
    if (cleanHex === "20") return "США U4 (°F, мили)";
    if (cleanHex === "21") return "США U5 (°F, мили)";
    if (cleanHex === "30") return "Канада C0 (°C, км/ч)";
    if (cleanHex === "31") return "Канада C5 (°C, км/ч)";
  }
  if (cleanDid === "3094") {
    if (cleanHex === "02") return "США U4/U5 (°F, мили)";
    if (cleanHex === "03") return "Канада C0/C5 (°C, км/ч)";
  }
  return `0x${cleanHex}`;
}

function optionLabel(did: string, hex: string, exampleOptions: string[]): string {
  const decoded = decodeSubaruEyesightDidByte(did, hex);
  const named = decoded !== `0x${hex}`;
  if (exampleOptions.length === 0) return named ? decoded : `0x${hex}`;
  const sample = exampleOptions.slice(0, 4).join(", ");
  const extra = exampleOptions.length > 4 ? ` +${exampleOptions.length - 4}` : "";
  if (named) return `${decoded} · ${sample}${extra}`;
  return `Y-Yw: ${sample}${extra}`;
}

/**
 * Per-DID value list for the EyeSight block that was just read.
 * Options come from Y-Yw rows of the Applied Model (35xx or 309x). The live byte is
 * always included so a downloaded value can be written back even when it is not in the catalog.
 */
export function getEyesightDidSpecList(options: {
  schema: EyesightDidSchema;
  appliedModel?: string | null;
  liveDidMap?: Record<string, string>;
}): SubaruEyesightDidSpec[] {
  const keys = getSsm4YywDidKeysForSchema(options.schema);
  const app = (options.appliedModel ?? "").trim().toUpperCase();
  const rows = app ? listSsm4YywOptionsForAppliedModel(app) : [];
  const byDid = new Map<string, Map<string, string[]>>();

  for (const row of rows) {
    if (row.schema !== options.schema) continue;
    const bytes = yywFingerprintToDidByteMap(row.fp, row.schema);
    for (const did of keys) {
      const hex = bytes[did];
      if (!hex || !/^[0-9A-F]{2}$/.test(hex)) continue;
      let valMap = byDid.get(did);
      if (!valMap) {
        valMap = new Map();
        byDid.set(did, valMap);
      }
      const examples = valMap.get(hex) ?? [];
      if (!valMap.has(hex)) valMap.set(hex, examples);
      if (!examples.includes(row.optionCode) && examples.length < 8) {
        examples.push(row.optionCode);
      }
    }
  }

  const live = options.liveDidMap ?? {};
  return keys.map((did) => {
    const valMap = new Map(byDid.get(did) ?? []);
    const rawLive = (live[did] ?? live[did.toLowerCase()] ?? "").trim().toUpperCase();
    const liveByte = (rawLive.split(/\s+/)[0] ?? "").slice(0, 2);
    if (/^[0-9A-F]{2}$/.test(liveByte) && !valMap.has(liveByte)) {
      valMap.set(liveByte, []);
    }
    const optionList: SubaruEyesightDidValueOption[] = [...valMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([hex, exampleOptions]) => ({
        hex,
        exampleOptions,
        labelRu: optionLabel(did, hex, exampleOptions),
      }));
    return { meta: metaFor(did), options: optionList };
  });
}

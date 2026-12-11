import { hexToBytes, stripElmMultiline } from "./hex";
import { formatSubaruUserValue } from "./subaru-decode";
import type {
  SubaruActiveTestItem,
  SubaruCancelCodeSpec,
  SubaruCanTargetPair,
  SubaruWorkSupportItem,
} from "./subaru-ssm4-modules";
import type { SubaruServiceActionSpec } from "./subaru-steering-calibration";
import { subaruDbBlock } from "./subaru-vehicle-db";

export type SubaruFunctionSelection =
  | { kind: "work-support"; item: SubaruWorkSupportItem }
  | { kind: "active-test"; item: SubaruActiveTestItem }
  | { kind: "cancel-code"; item: SubaruCancelCodeSpec };

export const UNVERIFIED_SUBARU_PROCEDURE =
  "Запуск недоступен: для этого блока не подтверждены команды и способ проверки результата.";

export function isSubaruPhysicalTarget(target: SubaruCanTargetPair): boolean {
  return (
    /^7[0-9A-F]{2}$/i.test(target.txHex) &&
    /^7[0-9A-F]{2}$/i.test(target.rxHex) &&
    target.txHex.toUpperCase() !== "7DF" &&
    target.txHex.toUpperCase() !== target.rxHex.toUpperCase() &&
    (target.nTaHex === undefined || /^[0-9A-F]{2}$/i.test(target.nTaHex))
  );
}

function sameTarget(a: SubaruCanTargetPair, b: SubaruCanTargetPair): boolean {
  return a.txHex.toUpperCase() === b.txHex.toUpperCase() &&
    a.rxHex.toUpperCase() === b.rxHex.toUpperCase() &&
    a.nTaHex?.toUpperCase() === b.nTaHex?.toUpperCase();
}

// Positive 71 01 is only an acknowledgement; 71 03 status bytes depend on
// the exact routine/firmware. Neither is a read or proof of completion.
export function subaruReadPayloads(payloads: readonly string[]): string[] | null {
  const requests = payloads.map((p) => p.replace(/\s+/g, "").toUpperCase());
  return requests.length && requests.every((p) => /^(22[0-9A-F]{4}|01[0-9A-F]{2}|0902|1902FF)$/.test(p))
    ? requests
    : null;
}

type ReadPlan = {
  target: SubaruCanTargetPair;
  monitors: readonly { didHex: string; labelRu: string }[];
  reads: readonly string[];
  message: string;
};

/** A table ID or an XML menu entry is not an executable procedure definition. */
export function resolveSubaruFunction(
  vin: string | null | undefined,
  system: SubaruCanTargetPair & { abbr: string },
  selection: SubaruFunctionSelection,
  service?: SubaruServiceActionSpec,
): ReadPlan | { message: string } {
  if (selection.kind !== "cancel-code" && selection.item.referenceOnly) {
    return { message: "Справочная запись SSM4. Чтение и запуск недоступны." };
  }
  const block = vin && subaruDbBlock(vin, system.abbr);
  if (!block) return { message: "Модель или блок не подтверждены по VIN. Запросы отключены." };

  const item = selection.item;
  const declared = {
    txHex: item.txHex,
    rxHex: item.rxHex,
    nTaHex: selection.kind === "work-support" ? selection.item.nTaHex ?? system.nTaHex : system.nTaHex,
  };
  const target = block.targets.find((t) => sameTarget(t, system));
  if (!target || !isSubaruPhysicalTarget(target) || !sameTarget(target, declared)) {
    return { message: "Адрес функции не совпадает с адресом блока по VIN. Запросы отключены." };
  }

  let monitors: ReadPlan["monitors"] = [];
  let reads: readonly string[] | null = null;
  if (selection.kind === "cancel-code") {
    reads = subaruReadPayloads(selection.item.readPayloads);
  } else if (selection.kind === "active-test") {
    // The catalog's control DIDs are not verified against ACT access
    // methods, support masks, stop conditions and result states.
    monitors = selection.item.monitorDids;
  } else {
    const work = selection.item;
    monitors = work.liveDids ?? [];
    if (work.serviceActionId) {
      if (service?.id !== work.serviceActionId || !sameTarget(target, service) || work.payloads) {
        return { message: "Сервисная команда не соответствует выбранному блоку. Запросы отключены." };
      }
      reads = subaruReadPayloads(service.candidatePayloads);
    } else {
      reads = subaruReadPayloads(work.payloads ?? []);
    }
  }

  if (!block.dtm.length) monitors = [];
  if (selection.kind !== "cancel-code" && !block.utl.length && !block.dtm.length) reads = null;
  if (!reads && !monitors.length) return { message: UNVERIFIED_SUBARU_PROCEDURE };
  return {
    target,
    monitors,
    reads: reads ?? [],
    message: reads
      ? "Только чтение данных. Сервисные команды не отправляются."
      : "Только контроль параметров. " + UNVERIFIED_SUBARU_PROCEDURE,
  };
}

/** Accept the requested service and identifier at the start of the reply only. */
export function decodeSubaruRead(raw: string, request: string, target: SubaruCanTargetPair): string | null {
  if (!subaruReadPayloads([request])) return null;
  const reply = raw.trim().replace(/>$/, "").trim();
  const lines = reply.split(/[\r\n]+/);
  for (const line of lines) {
    const header = line.trim().match(/^([0-9a-f]{3}|[0-9a-f]{8})\s+/i);
    if (header && header[1]!.toUpperCase() !== target.rxHex.toUpperCase()) return null;
  }
  const { cleaned, declaredLength } = stripElmMultiline(reply);
  if (lines.length > 1 && declaredLength === null && !lines.every((l) => /^\s*[\da-f]+:/i.test(l))) {
    return null;
  }
  const hex = cleaned.replace(/\s+/g, "").toUpperCase();
  if (!/^(?:[0-9A-F]{2})+$/.test(hex) || (declaredLength != null && hex.length < declaredLength * 2)) {
    return null;
  }
  const bytes = hexToBytes(hex).slice(0, declaredLength ?? undefined);
  const req = hexToBytes(request);
  const sid = req[0]!;
  if (bytes[0] !== sid + 0x40 || bytes[1] !== req[1] || bytes.length < 3) return null;
  if (sid === 0x01 && req[1] === 0x01 && bytes.length !== 6) return null;
  if (sid === 0x01 && [0x0c, 0x23, 0x42].includes(req[1]!) && bytes.length !== 4) return null;
  if (sid === 0x22 && (bytes[2] !== req[2] || bytes.length < 4)) return null;
  if (sid === 0x19 && (bytes.length - 3) % 4 !== 0) return null;
  if (sid === 0x09 && (bytes[2] !== 1 || bytes.length !== 20)) return null;
  if (sid === 0x22 && req[1] === 0xf1 && req[2] === 0x90 && bytes.length !== 20) return null;
  return formatSubaruUserValue(Array.from(bytes.slice(1)), sid, target.txHex) || null;
}

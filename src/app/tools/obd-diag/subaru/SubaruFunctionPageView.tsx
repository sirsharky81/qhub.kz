"use client";

import { useState } from "react";
import type { ObdBleSession } from "@/lib/obd/obd-session";
import {
  decodeSubaruRead,
  resolveSubaruFunction,
  subaruReadPayloads,
  type SubaruFunctionSelection,
} from "@/lib/obd/subaru-procedure-policy";
import type { Ssm4SystemEntry } from "@/lib/obd/subaru-ssm4-catalog";
import type { SubaruVehicleContext } from "@/lib/obd/subaru-ssm4-modules";
import { SUBARU_SERVICE_ACTIONS } from "@/lib/obd/subaru-steering-calibration";

export type SelectedBlockFunction = SubaruFunctionSelection;

interface Props {
  system: Ssm4SystemEntry;
  selectedFn: SelectedBlockFunction;
  session: ObdBleSession;
  ready: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  vehicleContext?: SubaruVehicleContext;
  onBack: () => void;
}

type Row = { label: string; value: string | null };

export function SubaruFunctionPageView(props: Props) {
  const { system, vehicleContext, selectedFn, ready } = props;
  // Never carry a previous vehicle's readings into a different function or connection.
  const key = [vehicleContext?.vin, system.id, system.txHex, system.rxHex, system.nTaHex,
    selectedFn.kind, selectedFn.item.id, ready].join(":");
  return <FunctionDetails key={key} {...props} />;
}

function FunctionDetails({
  system, selectedFn, session, ready, busy, setBusy, setError, vehicleContext, onBack,
}: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const actionId = selectedFn.kind === "work-support" ? selectedFn.item.serviceActionId : undefined;
  const service = SUBARU_SERVICE_ACTIONS.find((spec) => spec.id === actionId);
  const plan = resolveSubaruFunction(vehicleContext?.vin, system, selectedFn, service);
  const badge = selectedFn.kind === "work-support" ? "F5 Work Support"
    : selectedFn.kind === "active-test" ? "F4 Active Test" : "F2 Cancel Code";
  const referenceOnly = selectedFn.kind !== "cancel-code" && selectedFn.item.referenceOnly;

  const read = async (mode: "monitors" | "data") => {
    if (!ready || busy || !("target" in plan)) return;
    const { txHex, rxHex, nTaHex } = plan.target;
    const requests = subaruReadPayloads(mode === "monitors"
      ? plan.monitors.map((m) => `22${m.didHex}`)
      : plan.reads);
    if (!requests) {
      setError("Нет проверенных запросов чтения.");
      return;
    }
    setBusy(true);
    setError(null);
    setRows([]);
    try {
      const query = async (request: string) => {
        const { raw } = await session.sendUds("6", txHex, rxHex, request, false, nTaHex);
        return decodeSubaruRead(raw, request, plan.target);
      };
      const results: Row[] = [];
      for (const [i, request] of requests.entries()) {
        const label = mode === "monitors" ? plan.monitors[i]!.labelRu : `Запрос ${request}`;
        let value = await query(request);
        if (value === null && mode === "monitors" && request.startsWith("22F4") &&
          !nTaHex && (txHex === "7E0" || txHex === "7E1")) {
          // OBD mirror on the same ECU only.
          value = await query(`01${request.slice(4)}`);
        }
        results.push({ label, value });
      }
      setRows(results);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось прочитать данные блока");
    } finally {
      setBusy(false);
    }
  };

  const received = rows.filter((row) => row.value !== null).length;
  const buttonClass = "rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40";
  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg border border-gray-300 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-100"
          >
            ← Назад к функциям ({system.abbr})
          </button>
          <span className="rounded bg-gray-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
            {referenceOnly ? "Справка SSM4" : badge}
          </span>
        </div>
        <div>
          <h3 className="text-base font-bold text-gray-900">{selectedFn.item.nameEn}</h3>
          <p className="text-xs font-medium text-gray-600">{selectedFn.item.nameRu}</p>
        </div>
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-950">
          {plan.message}
        </p>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
              Описание в каталоге
            </div>
            <p className="mt-1 text-xs leading-relaxed text-gray-800">{selectedFn.item.explanationRu}</p>
          </div>
          {selectedFn.kind !== "cancel-code" && selectedFn.item.conditionsRu.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                Условия по каталогу
              </div>
              <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs text-gray-800">
                {selectedFn.item.conditionsRu.map((c) => <li key={c}>{c}</li>)}
              </ul>
            </div>
          )}
        </div>
        {"target" in plan && (
          <div className="space-y-2">
            {plan.monitors.length > 0 && (
              <p className="text-xs text-gray-700">
                Контрольные параметры: {plan.monitors.map((m) => m.labelRu).join(", ")}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {plan.monitors.length > 0 && (
                <button type="button" disabled={!ready || busy} onClick={() => void read("monitors")} className={buttonClass}>
                  Считать параметры
                </button>
              )}
              {plan.reads.length > 0 && (
                <button type="button" disabled={!ready || busy} onClick={() => void read("data")} className={buttonClass}>
                  {selectedFn.kind === "cancel-code" ? "Считать коды отмены" : "Считать данные"}
                </button>
              )}
              {!ready && <span className="text-[11px] text-amber-700">Для чтения подключите адаптер и включите зажигание.</span>}
            </div>
          </div>
        )}
      </div>
      {"target" in plan && rows.length > 0 && (
        <div role="status" className="space-y-2 rounded-xl border border-gray-200 bg-gray-50 p-3.5 text-xs text-gray-900">
          <div className="font-bold">Чтение: получено ответов {received} из {rows.length}. Процедура не запускалась.</div>
          <ul className="space-y-1">
            {rows.map(({ label, value }, i) => (
              <li key={i} className="rounded border border-gray-200 bg-white px-2 py-1">
                {label}: <span className="font-semibold">{value ?? "Нет корректного ответа"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

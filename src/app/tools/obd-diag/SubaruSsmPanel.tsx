"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { manualHref } from "@/lib/subaru-manual/links";
import type { ModuleDtcReport, ObdBleSession } from "@/lib/obd/obd-session";
import { SSM4_VEHICLES } from "@/lib/obd/subaru-ssm4-catalog";
import { subaruDbBlocks } from "@/lib/obd/subaru-vehicle-db";
import { clearAndVerifySubaruTarget, reportsByTarget, subaruScanCsv } from "@/lib/obd/subaru-scan";
import {
  canClearSubaruReport,
  decodeSubaruVinInfo,
  getSubaruBlockScanStatus,
  getSubaruScanTargets,
  getSubaruSystems,
  pickSubaruSystemReport,
  subaruTargetReportKey,
  validSubaruVinChecksum,
  type SubaruScanTarget,
  type SubaruVehicleContext,
} from "@/lib/obd/subaru-ssm4-modules";
import { parseUdsResponse } from "@/lib/obd/uds";
import { SubaruAllFaultsView } from "./subaru/SubaruAllFaultsView";
import { SubaruBlockDetailView } from "./subaru/SubaruBlockDetailView";
import { SubaruBlockListView } from "./subaru/SubaruBlockListView";
import { useObservations } from "./subaru/useDriverAssistant";

interface Props {
  session: ObdBleSession;
  ready: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  vinHint?: string | null;
  onActivity?: (event: "scan" | "scan-ok" | "scan-fail" | "clear" | "clear-ok" | "clear-fail") => void;
}

type SubaruMainTab = "faults" | "blocks";

function extractAsciiVin(bytes: number[]): string | null {
  if (bytes.length !== 17) return null;
  return decodeSubaruVinInfo(String.fromCharCode(...bytes))?.vin ?? null;
}

export function SubaruSsmPanel(props: Props) {
  return <SubaruConnection key={props.ready ? "connected" : "offline"} {...props} />;
}

function SubaruConnection({
  session,
  ready,
  busy,
  setBusy,
  setError,
  vinHint,
  onActivity,
}: Props) {
  const observations = useObservations();
  const [mainTab, setMainTab] = useState<SubaruMainTab>("faults");
  const [selectedSystemId, setSelectedSystemId] = useState<string | null>(null);

  const [vin, setVin] = useState<string | null>(null);
  const [selectedVehicleId, setSelectedVehicleId] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // All-system DTC scan state
  const [reportsByTx, setReportsByTx] = useState<Record<string, ModuleDtcReport>>({});
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<string | null>(null);
  const [scanDoneCount, setScanDoneCount] = useState(0);
  const stopScanRef = useRef(false);
  const vinAutoTriedRef = useRef(false);
  const manualVehiclePickedRef = useRef(false);

  const vinDecoded = useMemo(() => decodeSubaruVinInfo(vin), [vin]);
  const currentVehicle = SSM4_VEHICLES.find((v) => v.id === selectedVehicleId);
  const model = useMemo<SubaruVehicleContext>(() => ({
    vehicleId: selectedVehicleId, vin, modelYear: vinDecoded?.modelYear,
  }), [selectedVehicleId, vin, vinDecoded]);
  const targets = useMemo(() => getSubaruScanTargets(model), [model]);
  const systems = useMemo(() => getSubaruSystems(model), [model]);
  const selectedSystem = systems.find((s) => s.id === selectedSystemId);
  const selectedTargets = selectedSystem ? targets.filter((t) => t.systemIds.includes(selectedSystem.id)) : [];
  const vehicleContext = useMemo(() => ({ ...model, reportsByTx }), [model, reportsByTx]);
  const selectedReport = selectedSystem && pickSubaruSystemReport(selectedSystem, reportsByTx, vehicleContext);
  const clearTarget = selectedReport && targets.find((t) =>
    t.primarySystemId === selectedSystemId &&
    t.key === subaruTargetReportKey(selectedReport.txHex, selectedReport.nTaHex));
  const resetVehicle = useCallback(() => {
    observations?.reset();
    setSelectedSystemId(null);
    setReportsByTx({});
    setVin(null);
    setSelectedVehicleId("");
    setScanProgress(null);
    setScanDoneCount(0);
    setStatusMsg(null);
  }, [observations]);

  useEffect(() => {
    stopScanRef.current = false;
    return () => {
      stopScanRef.current = true;
    };
  }, []);

  const readSubaruVin = useCallback(async (): Promise<string | null> => {
    if (!ready) return null;
    const hint = decodeSubaruVinInfo(vinHint);
    if (hint) return hint.vin;
    try {
      const identity = await session.readVehicleIdentity();
      const decoded = decodeSubaruVinInfo(identity.vin);
      if (decoded) return decoded.vin;
    } catch {
      /* fallback to direct UDS 22 F190 probes */
    }
    for (const [tx, rx] of [
      ["7E0", "7E8"],
      ["7A2", "7AA"],
      ["783", "78B"],
      ["752", "75A"],
      ["7E1", "7E9"],
      ["7A3", "7AB"],
    ] as const) {
      if (stopScanRef.current) return null;
      try {
        const res = await session.sendUds("6", tx, rx, "22 F1 90", false);
        const parsed = parseUdsResponse(res.raw, 0x22);
        if (parsed.kind === "positive" && parsed.payload[0] === 0xf1 && parsed.payload[1] === 0x90) {
          const found = extractAsciiVin(parsed.payload.slice(2));
          if (found) return found;
        }
      } catch {
        /* try next ECU */
      }
    }
    return null;
  }, [ready, session, vinHint]);

  const identifyByVin = useCallback(async () => {
    resetVehicle();
    stopScanRef.current = false;
    setBusy(true);
    setError(null);
    try {
      const foundVin = await readSubaruVin();
      if (foundVin) {
        setVin(foundVin);
        const info = decodeSubaruVinInfo(foundVin);
        if (info?.vehicle) {
          setSelectedVehicleId(info.vehicle.id);
          setStatusMsg(
            `Определено по VIN ${foundVin}: ${info.vehicle.nameRu}${info.modelYear ? ` · ${info.modelYear} MY` : ""}`,
          );
        } else {
          setStatusMsg(`VIN прочитан: ${foundVin}. Выберите модель вручную при необходимости.`);
        }
      } else if (ready) {
        setStatusMsg("VIN не ответил по OBD/UDS — включите зажигание IG ON или выберите модель вручную.");
      } else {
        setStatusMsg("Подключите адаптер vLinker — VIN и модель определятся автоматически.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка определения VIN");
    } finally {
      setBusy(false);
    }
  }, [readSubaruVin, ready, setBusy, setError, resetVehicle]);

  // Auto-detect VIN once when vehicle connection becomes ready
  useEffect(() => {
    if (!ready) {
      vinAutoTriedRef.current = false;
      return;
    }
    if (busy || manualVehiclePickedRef.current) return;
    const hinted = decodeSubaruVinInfo(vinHint)?.vin;
    if (vinAutoTriedRef.current && (!hinted || hinted === vin)) return;
    vinAutoTriedRef.current = true;
    void identifyByVin();
  }, [ready, identifyByVin, busy, vinHint, vin]);

  const discardReports = (list: SubaruScanTarget[]) => {
    setReportsByTx((prev) => {
      const next = { ...prev };
      for (const t of list) delete next[t.key];
      return next;
    });
  };

  const scan = async (list: SubaruScanTarget[], all = false) => {
    if (!ready || busy || scanning || !list.length) return;
    const generation = observations?.generation;
    observations?.invalidateReport();
    stopScanRef.current = false;
    setScanning(all);
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    setScanDoneCount(0);
    setScanProgress(null);
    if (all) setReportsByTx({});
    else discardReports(list);
    onActivity?.("scan");
    try {
      const reports = await session.scanAllModuleDtcs("6", all ? (msg, partial) => {
        setScanProgress(msg);
        setScanDoneCount(partial.length);
        setReportsByTx(reportsByTarget(partial));
      } : undefined, () => stopScanRef.current, list, "subaru");
      if (observations && observations.generation === generation) observations.scanned(reports, list.length);
      setReportsByTx((prev) => ({ ...prev, ...reportsByTarget(reports) }));
      if (all) {
        const count = reports.filter((r) => r.dtcReadStatus === "ok").length;
        setScanDoneCount(reports.length);
        setScanProgress(`${stopScanRef.current ? "Остановлено" : "Опрос завершён"}. Прочитано: ${count} из ${list.length}.`);
      }
      onActivity?.(reports.some((r) => r.dtcReadStatus === "ok") ? "scan-ok" : "scan-fail");
    } catch (err) {
      setScanProgress(null);
      setError(err instanceof Error ? err.message : "Ошибка сканирования");
      onActivity?.("scan-fail");
    } finally {
      setScanning(false);
      setBusy(false);
    }
  };

  const clear = async (list: SubaruScanTarget[]) => {
    if (!ready || busy || scanning) return;
    const eligible = list.filter((t) => canClearSubaruReport(reportsByTx[t.key], t));
    if (!eligible.length) return;
    const generation = observations?.generation;
    observations?.invalidateReport();
    const verifiedReports: ModuleDtcReport[] = [];
    stopScanRef.current = false;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    setScanProgress(null);
    onActivity?.("clear");
    let verified = 0;
    const failed: string[] = [];
    try {
      for (const target of eligible) {
        if (stopScanRef.current) return;
        discardReports([target]);
        try {
          const result = await clearAndVerifySubaruTarget(
            session, target, reportsByTx[target.key], () => stopScanRef.current,
          );
          if (result) {
            verifiedReports.push(result);
            setReportsByTx((prev) => ({ ...prev, [target.key]: result }));
          }
          const status = getSubaruBlockScanStatus(result ?? undefined);
          if (status === "no_dtc" || status === "no_stored") verified++;
          else failed.push(target.abbr);
        } catch (err) {
          failed.push(`${target.abbr}: ${err instanceof Error ? err.message : "ошибка связи"}`);
        }
      }
      if (observations && observations.generation === generation) observations.scanned(verifiedReports, eligible.length);
      const summary = `Очистка подтверждена повторным чтением: ${verified} из ${eligible.length}.`;
      if (failed.length) setError(`${summary} Остались ошибки или нет подтверждения: ${failed.join(", ")}.`);
      else setStatusMsg(summary);
      onActivity?.(failed.length ? "clear-fail" : "clear-ok");
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    const csv = subaruScanCsv(vin, targets, reportsByTx);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = `subaru-dtc-${vin ?? "scan"}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const openBlockFromFaults = (systemId: string) => {
    setSelectedSystemId(systemId);
    setMainTab("blocks");
  };

  return (
    <div className="space-y-3">
      {/* Vehicle Header: VIN Auto-Detect + Model Selector (like SSM4 + Mitsubishi Diagnostics) */}
      <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] font-medium text-gray-500">
            <span>Модель Subaru</span>
            <select
              disabled={busy || scanning}
              value={selectedVehicleId}
              onChange={(e) => {
                manualVehiclePickedRef.current = true;
                resetVehicle();
                setSelectedVehicleId(e.target.value);
              }}
              className="w-full min-w-0 rounded-lg border border-gray-300 bg-gray-50 px-2.5 py-2 text-xs font-semibold text-gray-900"
            >
              <option value="">Модель не определена</option>
              {SSM4_VEHICLES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nameRu} ({v.years})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!ready || busy || scanning}
            onClick={() => {
              manualVehiclePickedRef.current = false;
              void identifyByVin();
            }}
            className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
          >
            Определить по VIN
          </button>
        </div>

        {/* Decoded Vehicle Strip */}
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {vin ? (
            <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono font-bold text-emerald-900">
              VIN: {vin}
            </span>
          ) : (
            <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-gray-500">
              VIN: не прочитан
            </span>
          )}
          {currentVehicle && <><span className="rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-800">
            {currentVehicle.division} · {currentVehicle.modelCode}
          </span>
          <span className="rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-700">
            Платформа: {currentVehicle.platform}
          </span></>}
          {vinDecoded?.modelYear && (
            <span className="rounded-md bg-blue-50 px-2 py-0.5 font-semibold text-blue-800">
              {vinDecoded.modelYear} MY
            </span>
          )}
          {vinDecoded && vinDecoded.plantCountry !== "Неизвестно" && (
            <span className="rounded-md bg-gray-100 px-2 py-0.5 text-gray-600">
              {vinDecoded.plantCountry}
            </span>
          )}
          <Link
            href={manualHref({ vin })}
            className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-semibold text-blue-800"
          >
            Мануал
          </Link>
        </div>

        {statusMsg && <p className="text-xs text-gray-800">{statusMsg}</p>}
        <p className="text-xs text-amber-900">
          {vin && !validSubaruVinChecksum(vin)
            ? "Контрольная цифра VIN не совпадает. Проверьте VIN перед очисткой ошибок."
            : !currentVehicle
              ? "Определите Subaru по VIN или выберите модель вручную, чтобы получить доступ к очистке ошибок."
              : subaruDbBlocks(vin)
                ? "Профиль SSM4 NA по VIN. Наличие блока и отдельных функций зависит от комплектации и версии ПО."
                : "Доступны чтение и очистка подтверждённых ошибок. Точного профиля SSM4 нет: список блоков общий, часть настроек и сервисных функций недоступна."}
        </p>
        {!ready && (
          <p className="text-[11px] text-gray-500">
            Подключите адаптер vLinker и включите зажигание IG ON — VIN определится автоматически. Все блоки и функции можно просматривать и без подключения.
          </p>
        )}
      </div>

      {/* Main 2-Tab Navigation: Все ошибки | Блоки */}
      <div className="flex rounded-xl border border-gray-200 bg-gray-50 p-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => setMainTab("faults")}
          className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition ${
            mainTab === "faults"
              ? "bg-gray-900 text-white shadow-2xs"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Все ошибки (All Systems)
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setMainTab("blocks")}
          className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition ${
            mainTab === "blocks"
              ? "bg-gray-900 text-white shadow-2xs"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Блоки управления
          {selectedSystem ? ` · ${selectedSystem.abbr}` : ""}
        </button>
      </div>

      {/* View 1: All Systems Fault Scan */}
      {mainTab === "faults" && (
        <SubaruAllFaultsView
          key={`${vin}:${selectedVehicleId}`}
          systems={systems}
          targets={targets}
          vehicleContext={vehicleContext}
          ready={ready}
          busy={busy}
          scanning={scanning}
          scanProgress={scanProgress}
          scanDoneCount={scanDoneCount}
          reportsByTx={reportsByTx}
          onScanAll={() => void scan(targets, true)}
          onStopScan={() => { stopScanRef.current = true; }}
          onScanTargets={(list) => void scan(list)}
          onClearSingle={(target) => void clear([target])}
          onClearAllSafe={() => void clear(targets)}
          onOpenBlock={openBlockFromFaults}
          onExportCsv={handleExportCsv}
          vin={vin}
        />
      )}

      {/* View 2: Target Each System (Level 1 -> Level 2 -> Level 3) */}
      {mainTab === "blocks" && (
        selectedSystem ? (
          <SubaruBlockDetailView
            key={`${vin}:${selectedVehicleId}:${selectedSystem.id}:${selectedSystem.txHex}:${selectedSystem.nTaHex}`}
            system={selectedSystem}
            session={session}
            ready={ready}
            busy={busy}
            setBusy={setBusy}
            setError={setError}
            report={selectedReport}
            canScan={selectedTargets.length > 0}
            safeToClear={canClearSubaruReport(selectedReport, clearTarget)}
            onScanSingle={() => void scan(selectedTargets)}
            onClearSingle={() => { if (clearTarget) void clear([clearTarget]); }}
            onBackToList={() => setSelectedSystemId(null)}
            vin={vin}
            vehicle={currentVehicle}
            modelYear={vinDecoded?.modelYear ?? null}
            vehicleContext={vehicleContext}
          />
        ) : (
          <SubaruBlockListView
            reportsByTx={reportsByTx}
            vehicleContext={vehicleContext}
            onSelectBlock={(id) => setSelectedSystemId(id)}
          />
        )
      )}
    </div>
  );
}

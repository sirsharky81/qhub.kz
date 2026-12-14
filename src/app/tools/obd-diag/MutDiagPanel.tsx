"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useScreenWakeLock } from "@/lib/obd/use-screen-wake-lock";
import { LiveBigScreenModal } from "./LiveBigScreenModal";
import { LiveMetricCards } from "./LiveMetricCards";
import type {
  CatalogEcu,
  CatalogMutFunctionGroup,
  CatalogMutStep,
  CatalogSignal,
  CatalogVehicle,
  CatalogVehicleSummary,
} from "@/lib/etacs-coding/diag-catalog";
import { asciiFromKwpPayload, decodeCatalogSignal, extractMitsubishiVin } from "@/lib/obd/mut-live";
import {
  buildMitsubishiVisitReport,
  ecuMatchesServiceSet,
  isTransmissionEcu,
  mitsubishiFluidBand,
  parseMitsubishiModuleIdentity,
  pickPreferredMonitorSignals,
  pickServiceSetSignals,
  type MitsubishiServiceSet,
} from "@/lib/obd/mitsubishi-mut-monitor";
import { remedyForDtcCode } from "@/lib/obd/dtc-remedies";
import {
  ObdBleSession,
  shouldPreferUdsOverKwp,
  type ModuleDtcReport,
  type ModuleDtcTarget,
  type ObdConnectionPhase,
} from "@/lib/obd/obd-session";
import {
  readMitsubishiFreezeFrame,
  type MitsubishiFreezeFrameResult,
} from "@/lib/obd/mitsubishi-freeze-frame";
import {
  executeFcmCalibrationMode,
  FCM_CALIBRATION_MODES,
  FCM_RX_HEX,
  FCM_TX_HEX,
  readFcmAlignmentStatus,
  type FcmAlignmentStatus,
  type FcmCalibrationModeNumber,
} from "@/lib/obd/mitsubishi-fcm-calibration";
import type { MitsubishiCatalogMutExecutionResult } from "@/lib/obd/mitsubishi-mut-catalog-executor";
import type { MitsubishiMeterReport, MitsubishiTcmTelemetry } from "@/lib/obd/mitsubishi-modules";
import {
  getMitsubishiProceduresForCatalogEcu,
  getMitsubishiProceduresForEcu,
  type MitsubishiServiceExecutionResult,
  type MitsubishiServiceProcedure,
} from "@/lib/obd/mitsubishi-service-procedures";

interface Props {
  session: ObdBleSession;
  phase: ObdConnectionPhase;
  /** «faults» — список блоков. «live» — топливо и параметры. «service» — калибровки, сбросы и тесты MUT-III. */
  section?: "live" | "faults" | "service";
  onShowLive?: () => void;
  vinHint?: string | null;
}

interface Sample {
  t: number;
  values: Record<string, number | null>;
}

interface DtcText {
  en: string;
  ru: string;
}

const MAX_LIVE = 16;
const MAX_POINTS = 48;

function addressKey(tx: string, rx: string): string {
  return `${tx.toUpperCase()}-${rx.toUpperCase()}`;
}

function ecuReportKey(ecu: CatalogEcu): string {
  return String(ecu.sysKey);
}

function reportStorageKey(report: ModuleDtcReport): string {
  return report.catalogSysKey != null ? String(report.catalogSysKey) : addressKey(report.txHex, report.rxHex);
}

async function readDiagVin(session: ObdBleSession, hint?: string | null): Promise<string | null> {
  const hinted = extractMitsubishiVin(hint);
  try {
    const identity = await session.readVehicleIdentity();
    const fromObd = extractMitsubishiVin(identity.vin);
    if (fromObd) return fromObd;
  } catch {
    /* Mitsubishi often has no Mode 09 VIN */
  }
  const probes: Array<[string, string, string]> = [
    ["7E0", "7E8", "1A 90"],
    ["7E0", "7E8", "21 90"],
    ["7E0", "7E8", "22 F1 90"],
    ["620", "504", "1A 90"],
    ["620", "504", "21 90"],
    ["6A0", "514", "21 90"],
    ["7E1", "7E9", "21 90"],
  ];
  for (const [tx, rx, request] of probes) {
    try {
      const { parsed } = await session.sendUds("6", tx, rx, request, false);
      if (parsed.kind !== "positive") continue;
      const vin = extractMitsubishiVin(parsed.payload) ?? extractMitsubishiVin(asciiFromKwpPayload(parsed.payload));
      if (vin) return vin;
    } catch {
      /* try the next module / service */
    }
  }
  return hinted;
}

export default function MutDiagPanel({ session, phase, section = "live", onShowLive, vinHint }: Props) {
  const [vehicles, setVehicles] = useState<CatalogVehicleSummary[]>([]);
  const [vinMatches, setVinMatches] = useState<CatalogVehicleSummary[]>([]);
  const [vehicle, setVehicle] = useState<CatalogVehicle | null>(null);
  const [vin, setVin] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<Record<string, ModuleDtcReport>>({});
  const [texts, setTexts] = useState<Record<string, Record<string, DtcText>>>({});
  const [selectedKey, setSelectedKey] = useState<number | null>(null);
  const [signals, setSignals] = useState<CatalogSignal[]>([]);
  const [signalQuery, setSignalQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [live, setLive] = useState(false);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [liveNow, setLiveNow] = useState<Record<string, string>>({});
  const stopScan = useRef(false);
  const stopLive = useRef(false);
  const liveRunning = useRef(false);
  const liveMinMaxRef = useRef<Map<string, { min: number; max: number }>>(new Map());
  const [liveMinMaxTick, setLiveMinMaxTick] = useState(0);
  const [tcm, setTcm] = useState<MitsubishiTcmTelemetry | null>(null);
  const [meter, setMeter] = useState<MitsubishiMeterReport | null>(null);
  const tcmLiveRef = useRef(false);
  const [tcmLive, setTcmLive] = useState(false);
  const [bigScreenOpen, setBigScreenOpen] = useState(false);
  const [selectedSkey, setSelectedSkey] = useState<string | null>(null);

  useScreenWakeLock(live || tcmLive || bigScreenOpen);
  const [serviceResult, setServiceResult] = useState<MitsubishiServiceExecutionResult | null>(null);
  const [mutActuators, setMutActuators] = useState<CatalogMutStep[]>([]);
  const [mutSpecial, setMutSpecial] = useState<CatalogMutFunctionGroup[]>([]);
  const [mutWorkspace, setMutWorkspace] = useState<"live" | "actuator" | "special">("live");
  const [mutResult, setMutResult] = useState<MitsubishiCatalogMutExecutionResult | null>(null);
  const [serviceTab, setServiceTab] = useState<"special" | "actuator" | "coding">("special");
  const [serviceEcuKey, setServiceEcuKey] = useState<number | null>(null);
  const [serviceMutSkey, setServiceMutSkey] = useState<string | null>(null);
  const [serviceMutNote, setServiceMutNote] = useState<string | null>(null);
  const [serviceMutActuators, setServiceMutActuators] = useState<CatalogMutStep[]>([]);
  const [serviceMutSpecial, setServiceMutSpecial] = useState<CatalogMutFunctionGroup[]>([]);
  const [serviceMutLoading, setServiceMutLoading] = useState(false);
  const [serviceSearch, setServiceSearch] = useState("");
  const [activeActuatorId, setActiveActuatorId] = useState<string | null>(null);
  const [actuatorElapsedSec, setActuatorElapsedSec] = useState(0);
  const stopActuatorRef = useRef(false);
  const [freezeFrames, setFreezeFrames] = useState<Record<string, MitsubishiFreezeFrameResult>>({});
  const [ffLoadingKey, setFfLoadingKey] = useState<string | null>(null);
  const [fcmStatus, setFcmStatus] = useState<FcmAlignmentStatus | null>(null);
  const [fcmNote, setFcmNote] = useState<string | null>(null);
  const [openedSpecialId, setOpenedSpecialId] = useState<string | null>(null);
  const [fileBackupNote, setFileBackupNote] = useState<string | null>(null);
  const [specialMonitorValues, setSpecialMonitorValues] = useState<Record<string, Record<string, string>>>({});
  const [specialInputValues, setSpecialInputValues] = useState<Record<string, number>>({});

  const catalogStarted = useRef(false);
  const vinAutoTried = useRef(false);
  const vehiclePickedManually = useRef(false);

  useEffect(() => {
    return () => {
      stopScan.current = true;
      stopLive.current = true;
      stopActuatorRef.current = true;
      tcmLiveRef.current = false;
    };
  }, []);

  const selected = vehicle?.ecus.find((ecu) => ecu.sysKey === selectedKey) ?? null;
  const pickedSignals = useMemo(() => {
    const wanted = new Set(picked);
    const seen = new Set<string>();
    return signals.filter((signal) => {
      if (!wanted.has(signal.id) || seen.has(signal.id)) return false;
      seen.add(signal.id);
      return true;
    });
  }, [signals, picked]);
  const availableProcedures = useMemo(
    () =>
      selected && selectedSkey
        ? getMitsubishiProceduresForEcu({
            skey: selectedSkey,
            txCanId: selected.txCanId,
            rxCanId: selected.rxCanId,
          })
        : [],
    [selected, selectedSkey],
  );

  const visibleSignals = useMemo(() => {
    const query = signalQuery.trim().toLowerCase();
    const matched = signals.filter((signal) => {
      if (picked.includes(signal.id)) return true;
      if (!query) return true;
      return `${signal.nameRu} ${signal.nameEn}`.toLowerCase().includes(query);
    });
    return matched.slice(0, query ? 40 : 24);
  }, [signals, signalQuery, picked]);

  const loadVehicle = async (query: string) => {
    const response = await fetch(`/api/etacs-coding/diag?${query}`);
    const body = (await response.json()) as {
      error?: string;
      vehicles?: CatalogVehicleSummary[];
      vehicle?: CatalogVehicle | null;
      vinMatches?: CatalogVehicleSummary[];
    };
    if (!response.ok) throw new Error(body.error || "Каталог недоступен");
    setVehicles(body.vehicles ?? []);
    setVinMatches(body.vinMatches ?? []);
    setVehicle(body.vehicle ?? null);
    setReports({});
    setTexts({});
    setFreezeFrames({});
    setSelectedKey(null);
    setSelectedSkey(null);
    setServiceEcuKey(null);
    setServiceMutSkey(null);
    setServiceMutNote(null);
    setServiceMutActuators([]);
    setServiceMutSpecial([]);
    setServiceResult(null);
    setSignals([]);
    setPicked([]);
    return { vehicle: body.vehicle ?? null, vinMatches: body.vinMatches ?? [] };
  };

  const identify = async () => {
    setBusy(true);
    setError(null);
    try {
      const found =
        phase === "vehicle" ? await readDiagVin(session, vinHint) : extractMitsubishiVin(vinHint);
      setVin(found);
      const result = await loadVehicle(found ? `vin=${encodeURIComponent(found)}` : "");
      if (result.vehicle) {
        setStatus(`Определено по VIN: ${result.vehicle.nameRu}`);
      } else if (found && result.vinMatches.length > 1) {
        setStatus(`По VIN ${found} подходит несколько моделей — выберите.`);
      } else if (found) {
        setStatus(`VIN ${found} прочитан, модель в каталоге не найдена — выберите вручную.`);
      } else if (phase === "vehicle") {
        setStatus("VIN не прочитан. Включите зажигание или выберите машину.");
      } else {
        setStatus("Подключите vLinker — модель определится по VIN автоматически.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось открыть каталог");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (phase !== "vehicle") {
      vinAutoTried.current = false;
      if (catalogStarted.current) return;
      catalogStarted.current = true;
      void identify();
      return;
    }
    if (vinAutoTried.current || vehiclePickedManually.current) return;
    vinAutoTried.current = true;
    catalogStarted.current = true;
    void identify();
  }, [phase]);

  const chooseVehicle = async (vkey: string) => {
    vehiclePickedManually.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await loadVehicle(`vkey=${encodeURIComponent(vkey)}`);
      setVinMatches([]);
      setStatus(result.vehicle?.nameRu ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось открыть каталог");
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    if (!vehicle) return;
    stopLive.current = true;
    setLive(false);
    stopScan.current = false;
    setBusy(true);
    setError(null);
    const targets: ModuleDtcTarget[] = vehicle.ecus.map((ecu) => ({
      tx: Number.parseInt(ecu.txCanId, 16),
      rx: Number.parseInt(ecu.rxCanId, 16),
      title: ecu.nameRu || ecu.nameEn,
      safetyCritical: !ecu.canSafeClear,
      canSafeClear: ecu.canSafeClear,
      mode03Fallback: ecu.txCanId === "7E0" || ecu.txCanId === "7E1",
      mitsubishiKwp: true,
      ...(ecu.protocolId ? { protocolId: ecu.protocolId } : {}),
      ...(ecu.dtcComMethod != null ? { dtcComMethod: ecu.dtcComMethod } : {}),
      catalogSysKey: ecu.sysKey,
    }));
    try {
      const found = await session.scanCatalogModules(
        "6",
        targets,
        (line, partial) => {
          setStatus(line);
          setReports((prev) => {
            const next = { ...prev };
            for (const report of partial) next[reportStorageKey(report)] = report;
            return next;
          });
        },
        () => stopScan.current,
      );
      const nextReports: Record<string, ModuleDtcReport> = {};
      for (const report of found) nextReports[reportStorageKey(report)] = report;
      setReports(nextReports);
      setFreezeFrames({});
      await describe(vehicle.ecus, nextReports);
      setStatus(`Опрошено блоков: ${found.length}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Опрос блоков не выполнен");
    } finally {
      setBusy(false);
    }
  };

  const describe = async (ecus: CatalogEcu[], nextReports: Record<string, ModuleDtcReport>) => {
    const byMaster = new Map<string, Set<string>>();
    for (const ecu of ecus) {
      const report = nextReports[ecuReportKey(ecu)];
      if (!report || report.dtcs.length === 0) continue;
      const bucket = byMaster.get(ecu.dtcMasterId) ?? new Set<string>();
      for (const dtc of report.dtcs) bucket.add(dtc.code);
      byMaster.set(ecu.dtcMasterId, bucket);
    }
    const next: Record<string, Record<string, DtcText>> = {};
    for (const [dtcMasterId, codes] of byMaster) {
      const response = await fetch("/api/etacs-coding/diag/dtc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dtcMasterId, codes: [...codes].slice(0, 80) }),
      });
      if (!response.ok) continue;
      const body = (await response.json()) as { descriptions?: Record<string, DtcText> };
      next[dtcMasterId] = body.descriptions ?? {};
    }
    setTexts(next);
  };

  const scanSingleEcu = async (ecu: CatalogEcu) => {
    if (phase !== "vehicle" || busy) return;
    stopLive.current = true;
    setLive(false);
    stopScan.current = false;
    setBusy(true);
    setError(null);
    const target: ModuleDtcTarget = {
      tx: Number.parseInt(ecu.txCanId, 16),
      rx: Number.parseInt(ecu.rxCanId, 16),
      title: ecu.nameRu || ecu.nameEn,
      safetyCritical: !ecu.canSafeClear,
      canSafeClear: ecu.canSafeClear,
      mode03Fallback: ecu.txCanId === "7E0" || ecu.txCanId === "7E1",
      mitsubishiKwp: true,
      ...(ecu.protocolId ? { protocolId: ecu.protocolId } : {}),
      ...(ecu.dtcComMethod != null ? { dtcComMethod: ecu.dtcComMethod } : {}),
      catalogSysKey: ecu.sysKey,
    };
    try {
      setStatus(`Опрос «${ecu.nameRu}»…`);
      const found = await session.scanCatalogModules("6", [target]);
      const report = found[0];
      if (report) {
        const key = ecuReportKey(ecu);
        const merged = { ...reports, [key]: report };
        setReports(merged);
        if (vehicle) await describe(vehicle.ecus, merged);
        setStatus(
          report.responded
            ? `${ecu.nameRu}: ${report.dtcs.length} ошибок`
            : `${ecu.nameRu}: нет ответа (блок не установлен или зажигание выключено)`,
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Опрос блока не выполнен");
    } finally {
      setBusy(false);
    }
  };

  const readDtcFreezeFrame = async (ecu: CatalogEcu, dtcCode: string) => {
    if (!vehicle || phase !== "vehicle" || busy) return;
    const ffKey = `${ecu.sysKey}-${dtcCode}`;
    setFfLoadingKey(ffKey);
    setBusy(true);
    setError(null);
    try {
      const report = reports[ecuReportKey(ecu)];
      const query = new URLSearchParams({
        vkey: vehicle.vkey,
        sysKey: String(ecu.sysKey),
      });
      if (report?.diagVersion) query.set("diagVersion", report.diagVersion);
      if (report?.partNumber) query.set("partNumber", report.partNumber);
      setStatus(`Загрузка схемы стоп-кадра «${ecu.nameRu}» (${dtcCode})…`);
      const response = await fetch(`/api/etacs-coding/diag/freeze-frame?${query.toString()}`);
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setFreezeFrames((prev) => ({
          ...prev,
          [ffKey]: {
            dtcCode,
            protocol: shouldPreferUdsOverKwp(ecu) ? "uds" : "kwp",
            requestHex: "",
            rawHex: null,
            readings: [],
            note: body.error || "Стоп-кадр для этого блока не описан в каталоге MUT",
          },
        }));
        setStatus(null);
        return;
      }
      const ffCatalog = (await response.json()) as { signals?: CatalogSignal[] };
      const ffSignals = ffCatalog.signals ?? [];
      setStatus(`Чтение стоп-кадра ${dtcCode} (${ecu.nameRu})…`);
      const result = await readMitsubishiFreezeFrame(session, {
        txCanId: ecu.txCanId,
        rxCanId: ecu.rxCanId,
        dtcCode,
        preferUds: shouldPreferUdsOverKwp(ecu),
        signals: ffSignals,
      });
      setFreezeFrames((prev) => ({ ...prev, [ffKey]: result }));
      setStatus(
        result.readings.length > 0
          ? `Стоп-кадр ${dtcCode}: считано ${result.readings.length} параметров`
          : result.note || `Стоп-кадр ${dtcCode} недоступен`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось считать стоп-кадр");
    } finally {
      setFfLoadingKey(null);
      setBusy(false);
    }
  };

  const clearEcu = async (ecu: CatalogEcu) => {
    if (!ecu.canSafeClear) return;
    const confirmed = window.confirm(`Сбросить ошибки блока «${ecu.nameRu}»?`);
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const message = await session.clearModuleDtcsSafe("6", ecu.txCanId, ecu.rxCanId, null, "mitsubishi");
      const key = ecuReportKey(ecu);
      setReports((prev) => {
        const existing = prev[key];
        if (!existing) return prev;
        return {
          ...prev,
          [key]: {
            ...existing,
            dtcs: [],
            rawStatus: "0 ошибок (после сброса)",
          },
        };
      });
      setStatus(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Сброс не выполнен");
    } finally {
      setBusy(false);
    }
  };

  const clearableEcusWithDtcs = useMemo(() => {
    if (!vehicle) return [];
    return vehicle.ecus.filter((ecu) => {
      if (!ecu.canSafeClear) return false;
      const rep = reports[ecuReportKey(ecu)];
      return Boolean(rep?.responded && rep.dtcs.length > 0);
    });
  }, [vehicle, reports]);

  const clearAllEcus = async () => {
    if (!vehicle || phase !== "vehicle" || busy || clearableEcusWithDtcs.length === 0) return;
    const skippedProtected = vehicle.ecus.filter((ecu) => {
      if (ecu.canSafeClear) return false;
      const rep = reports[ecuReportKey(ecu)];
      return Boolean(rep?.responded && rep.dtcs.length > 0);
    });
    const listText = clearableEcusWithDtcs.map((ecu) => `• ${ecu.nameRu}`).join("\n");
    const skipNote =
      skippedProtected.length > 0
        ? `\n\nЗащищённые блоки (пропущены для сохранности калибровок): ${skippedProtected.map((e) => e.nameRu).join(", ")}`
        : "";
    const confirmed = window.confirm(
      `Сбросить ошибки во всех найденных блоках (${clearableEcusWithDtcs.length})?\n\n${listText}${skipNote}`,
    );
    if (!confirmed) return;

    stopLive.current = true;
    setLive(false);
    setBusy(true);
    setError(null);
    let clearedCount = 0;
    const failedNames: string[] = [];
    try {
      for (const ecu of clearableEcusWithDtcs) {
        setStatus(`Сброс ошибок: ${ecu.nameRu}…`);
        try {
          await session.clearModuleDtcsSafe("6", ecu.txCanId, ecu.rxCanId, null, "mitsubishi");
          clearedCount += 1;
          const key = ecuReportKey(ecu);
          setReports((prev) => {
            const existing = prev[key];
            if (!existing) return prev;
            return {
              ...prev,
              [key]: {
                ...existing,
                dtcs: [],
                rawStatus: "0 ошибок (после сброса)",
              },
            };
          });
        } catch {
          failedNames.push(ecu.nameRu);
        }
      }
      if (failedNames.length > 0) {
        setStatus(`Сброшено блоков: ${clearedCount} из ${clearableEcusWithDtcs.length}`);
        setError(`Не удалось сбросить: ${failedNames.join(", ")}`);
      } else {
        setStatus(
          `Ошибки сброшены во всех блоках (${clearedCount})${skippedProtected.length > 0 ? `, пропущено защищённых: ${skippedProtected.length}` : ""}`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const readModuleIdentity = async (ecu: CatalogEcu) => {
    const { txCanId: tx, rxCanId: rx } = ecu;
    const cachedReport = reports[ecuReportKey(ecu)];
    if (cachedReport?.partNumber && cachedReport?.diagVersion) {
      return { partNumber: cachedReport.partNumber, diagVersion: cachedReport.diagVersion };
    }
    const readOnce = async () => {
      let partNumber: string | null = cachedReport?.partNumber ?? null;
      let diagVersion: string | null = cachedReport?.diagVersion ?? null;
      for (const request of ["1A 87", "1A 9C", "21 87", "1A 86"]) {
        if (partNumber && diagVersion) break;
        try {
          const { parsed } = await session.sendUds("6", tx, rx, request, false);
          if (parsed.kind !== "positive") continue;
          const identity = parseMitsubishiModuleIdentity(request, parsed.payload);
          partNumber = partNumber ?? identity.partNumber ?? identity.softwarePartNumber ?? null;
          diagVersion = diagVersion ?? identity.diagVersion;
        } catch {
          /* the next identification request */
        }
      }
      return { partNumber, diagVersion };
    };
    let identity = await readOnce();
    if (!identity.partNumber && !identity.diagVersion) {
      try {
        await session.sendUds("6", tx, rx, "10 92", false);
      } catch {
        try {
          await session.sendUds("6", tx, rx, "10 C0", false);
        } catch {
          /* identification still falls back to the catalog profile */
        }
      }
      identity = await readOnce();
    }
    return identity;
  };

  const serviceEcu = useMemo(
    () => vehicle?.ecus.find((ecu) => ecu.sysKey === serviceEcuKey) ?? null,
    [vehicle, serviceEcuKey],
  );

  const loadServiceEcuFunctions = async (ecu: CatalogEcu) => {
    if (!vehicle) return;
    setServiceEcuKey(ecu.sysKey);
    setOpenedSpecialId(null);
    setFileBackupNote(null);
    setServiceMutLoading(true);
    setServiceMutSkey(null);
    setServiceMutNote(null);
    setServiceMutActuators([]);
    setServiceMutSpecial([]);
    setMutResult(null);
    setError(null);
    try {
      const cached = reports[ecuReportKey(ecu)];
      let diagVersion: string | null = cached?.diagVersion ?? null;
      let partNumber: string | null = cached?.partNumber ?? null;
      if (phase === "vehicle" && !diagVersion && !partNumber && !busy) {
        const identity = await readModuleIdentity(ecu);
        diagVersion = identity.diagVersion;
        partNumber = identity.partNumber;
      }
      const query = new URLSearchParams({
        vkey: vehicle.vkey,
        sysKey: String(ecu.sysKey),
      });
      if (diagVersion) query.set("diagVersion", diagVersion);
      if (partNumber) query.set("partNumber", partNumber);
      const response = await fetch(`/api/etacs-coding/diag/mut-functions?${query.toString()}`);
      if (!response.ok) {
        const errBody = (await response.json().catch(() => ({}))) as { error?: string };
        setServiceMutNote(
          errBody.error
            ? `${errBody.error} (HTTP ${response.status})`
            : `В каталоге MUT нет Special Functions / Actuator Tests для этого блока (HTTP ${response.status}).`,
        );
        return;
      }
      const mutBody = (await response.json()) as {
        skey?: string;
        profileNoteRu?: string;
        actuatorTests?: CatalogMutStep[];
        specialFunctions?: CatalogMutFunctionGroup[];
      };
      setServiceMutSkey(mutBody.skey ?? null);
      setServiceMutNote(mutBody.profileNoteRu ?? null);
      setServiceMutActuators(mutBody.actuatorTests ?? []);
      setServiceMutSpecial(mutBody.specialFunctions ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось загрузить функции MUT");
    } finally {
      setServiceMutLoading(false);
    }
  };

  useEffect(() => {
    if (section !== "service" || !vehicle || vehicle.ecus.length === 0) return;
    if (serviceEcuKey != null && vehicle.ecus.some((e) => e.sysKey === serviceEcuKey)) return;
    const initial =
      (selectedKey != null ? vehicle.ecus.find((e) => e.sysKey === selectedKey) : null) ??
      vehicle.ecus[0];
    if (!initial) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadServiceEcuFunctions(initial);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, vehicle, serviceEcuKey, selectedKey]);

  const filteredServiceActuators = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    return serviceMutActuators
      .filter((step) => step.actType !== 2 && step.actType !== 4)
      .filter((step) => !q || `${step.nameRu} ${step.nameEn}`.toLowerCase().includes(q));
  }, [serviceMutActuators, serviceSearch]);

  const filteredServiceSpecial = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    if (!q) return serviceMutSpecial;
    return serviceMutSpecial
      .map((group) => {
        const groupHit = `${group.nameRu} ${group.nameEn} ${group.fid}`.toLowerCase().includes(q);
        const steps = groupHit
          ? group.steps
          : group.steps.filter((s) => `${s.nameRu} ${s.nameEn}`.toLowerCase().includes(q));
        return { ...group, steps };
      })
      .filter((group) => group.steps.length > 0);
  }, [serviceMutSpecial, serviceSearch]);

  const isFcmServiceEcu =
    serviceEcu?.txCanId === FCM_TX_HEX && serviceEcu?.rxCanId === FCM_RX_HEX;

  const runFcmMode = async (mode: FcmCalibrationModeNumber) => {
    if (!serviceEcu || phase !== "vehicle" || busy) return;
    const spec = FCM_CALIBRATION_MODES.find((m) => m.mode === mode)!;
    const confirmed = window.confirm(
      `Калибровка радара ACC / FCM — ${spec.titleRu}\n\n${spec.hintRu}\n\nКоманда: ${spec.commandHex}\n\nВыполнить Mode ${mode}?`,
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    setFcmNote(null);
    try {
      setStatus(`ACC/FCM: выполнение Mode ${mode} (${spec.commandHex})…`);
      const res = await executeFcmCalibrationMode(session, mode, serviceEcu.txCanId, serviceEcu.rxCanId);
      if (res.status) setFcmStatus(res.status);
      setFcmNote(res.noteRu);
      setStatus(res.success ? `ACC/FCM Mode ${mode} выполнен` : res.noteRu);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Ошибка ACC/FCM Mode ${mode}`);
    } finally {
      setBusy(false);
    }
  };

  const refreshFcmStatus = async () => {
    if (!serviceEcu || phase !== "vehicle" || busy) return;
    setBusy(true);
    setError(null);
    try {
      setStatus("ACC/FCM: чтение статуса калибровки (21 07)…");
      const next = await readFcmAlignmentStatus(session, serviceEcu.txCanId, serviceEcu.rxCanId);
      setFcmStatus(next);
      setFcmNote(next ? next.summaryRu : "Блок ACC/FCM не вернул данные 21 07.");
      setStatus(next ? "Статус калибровки ACC/FCM обновлён" : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось прочитать 21 07 ACC/FCM");
    } finally {
      setBusy(false);
    }
  };

  const readCalibrationFile = async (step: CatalogMutStep, ecu: CatalogEcu) => {
    const fb = step.fileBackup;
    if (!fb || fb.readServiceId == null || fb.readLocalId == null || phase !== "vehicle" || busy) return;
    setBusy(true);
    setError(null);
    setFileBackupNote(null);
    try {
      const useUds = shouldPreferUdsOverKwp(ecu) || fb.readServiceId === 0x22;
      try {
        await session.sendUds("6", ecu.txCanId, ecu.rxCanId, useUds ? "10 03" : "10 92", false);
      } catch {
        /* optional */
      }
      const req =
        fb.readServiceId === 0x22
          ? `22 ${fb.readLocalId.toString(16).padStart(4, "0")}`
          : `${fb.readServiceId.toString(16).padStart(2, "0")} ${fb.readLocalId.toString(16).padStart(2, "0")}`;
      setStatus(`Чтение файла калибровки «${ecu.nameRu}» (${req.toUpperCase()})…`);
      const { parsed } = await session.sendUds("6", ecu.txCanId, ecu.rxCanId, req, false);
      if (parsed.kind !== "positive") {
        const msg = parsed.kind === "negative" ? `Отказ блока: ${parsed.nrcText ?? "NRC"}` : "Нет ответа блока";
        setFileBackupNote(msg);
        setError(msg);
        return;
      }
      const headerLen = fb.readServiceId === 0x22 ? 2 : 1;
      const dataBytes = parsed.payload.slice(headerLen);
      const blob = new Blob([new Uint8Array(dataBytes)], { type: "application/octet-stream" });
      const link = document.createElement("a");
      const safeName = ecu.nameEn.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase();
      const fileName = `mut-calib-${safeName}-${vin || vehicle?.vkey || "ecu"}.bin`;
      link.href = URL.createObjectURL(blob);
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(link.href);
      const preview = dataBytes
        .slice(0, 16)
        .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
        .join(" ");
      const msg = `Файл ${fileName} сохранён (${dataBytes.length} байт · ${preview}${dataBytes.length > 16 ? " …" : ""})`;
      setFileBackupNote(msg);
      setStatus(msg);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось считать файл калибровки");
    } finally {
      try {
        await session.sendUds("6", ecu.txCanId, ecu.rxCanId, shouldPreferUdsOverKwp(ecu) ? "10 01" : "10 81", false);
      } catch {
        /* ignore */
      }
      setBusy(false);
    }
  };

  const writeCalibrationFile = async (step: CatalogMutStep, ecu: CatalogEcu) => {
    const fb = step.fileBackup;
    if (!fb || fb.writeServiceId == null || fb.writeLocalId == null || phase !== "vehicle" || busy) return;
    const file = await new Promise<File | null>((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".bin,.dat,.cal,.hex";
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.click();
    });
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length === 0) {
      setError("Выбран пустой файл");
      return;
    }
    if (fb.expectedBytes > 0 && bytes.length !== fb.expectedBytes) {
      const proceedSize = window.confirm(
        `Размер файла (${bytes.length} байт) отличается от ожидаемого для этого блока (${fb.expectedBytes} байт). Всё равно записать?`,
      );
      if (!proceedSize) return;
    }
    const confirmed = window.confirm(
      `Записать файл калибровки «${file.name}» (${bytes.length} байт) в блок «${ecu.nameRu}» (${ecu.txCanId}→${ecu.rxCanId})?\n\nЗажигание должно быть ВКЛ, двигатель заглушен.`,
    );
    if (!confirmed) return;
    const hexPayload = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    setBusy(true);
    setError(null);
    setFileBackupNote(null);
    try {
      setStatus(`Запись файла калибровки в «${ecu.nameRu}»…`);
      const res = await session.runMitsubishiCatalogMutStep({
        txCanId: ecu.txCanId,
        rxCanId: ecu.rxCanId,
        step: {
          ...step,
          udsServiceId: fb.writeServiceId,
          localId: fb.writeLocalId,
        },
        uploadHex: hexPayload,
        preferUds: shouldPreferUdsOverKwp(ecu) || fb.writeServiceId === 0x2e,
      });
      setMutResult(res);
      const msg = res.success
        ? `Файл «${file.name}» (${bytes.length} байт) успешно записан в блок.`
        : `Запись файла отклонена блоком: ${res.steps[res.steps.length - 1] ?? "ошибка"}`;
      setFileBackupNote(msg);
      setStatus(msg);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось записать файл калибровки");
    } finally {
      setBusy(false);
    }
  };

  const serviceEcuProcedures = useMemo(() => {
    if (!serviceEcu) return [];
    const bySkey = serviceMutSkey
      ? getMitsubishiProceduresForEcu({
          skey: serviceMutSkey,
          txCanId: serviceEcu.txCanId,
          rxCanId: serviceEcu.rxCanId,
        })
      : [];
    return bySkey.length > 0 ? bySkey : getMitsubishiProceduresForCatalogEcu(serviceEcu);
  }, [serviceEcu, serviceMutSkey]);

  const serviceEcuSpecialProcs = useMemo(
    () => serviceEcuProcedures.filter((proc) => proc.kind !== "actuator"),
    [serviceEcuProcedures],
  );
  const serviceEcuActuatorProcs = useMemo(
    () => serviceEcuProcedures.filter((proc) => proc.kind === "actuator"),
    [serviceEcuProcedures],
  );

  const coveredProcedureFids = useMemo(() => {
    const set = new Set<number>();
    if (isFcmServiceEcu) set.add(60000);
    for (const proc of serviceEcuSpecialProcs) set.add(proc.fid);
    return set;
  }, [isFcmServiceEcu, serviceEcuSpecialProcs]);

  const dedupedServiceSpecialGroups = useMemo(
    () => filteredServiceSpecial.filter((group) => !coveredProcedureFids.has(group.fid)),
    [filteredServiceSpecial, coveredProcedureFids],
  );

  const specialMenuItems = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    const items: Array<
      | { id: string; kind: "fcm_calibration"; titleRu: string; badge: string }
      | { id: string; kind: "procedure"; titleRu: string; badge: string; proc: MitsubishiServiceProcedure }
      | { id: string; kind: "group"; titleRu: string; badge: string; group: CatalogMutFunctionGroup }
    > = [];
    if (isFcmServiceEcu) {
      const titleRu = "Калибровка радара ACC / FCM (Mode 1 / Mode 2 / Mode 3)";
      if (!q || titleRu.toLowerCase().includes(q) || "обучение радар fcm".includes(q)) {
        items.push({ id: "fcm-cal", kind: "fcm_calibration", titleRu, badge: "Калибровка" });
      }
    }
    for (const proc of serviceEcuSpecialProcs) {
      if (q && !`${proc.nameRu} ${proc.nameEn}`.toLowerCase().includes(q)) continue;
      items.push({
        id: `proc-${proc.id}`,
        kind: "procedure",
        titleRu: proc.nameRu,
        badge: proc.kind === "calibration" ? "Калибровка" : proc.kind === "learning" ? "Обучение" : "Процедура",
        proc,
      });
    }
    for (const group of dedupedServiceSpecialGroups) {
      const hasFileBackup = group.steps.some((s) => Boolean(s.fileBackup));
      const allReadOnly = group.steps.every((s) => Boolean(s.readOnly));
      const cleanTitle =
        hasFileBackup
          ? "Файл калибровки (считать / записать при замене БУ)"
          : group.nameRu.replace(/^иниц\.$/i, "Инициализация").replace(/^обуч\.$/i, "Обучение").replace(/^пров\.$/i, "Проверка");
      items.push({
        id: `grp-${group.fid}`,
        kind: "group",
        titleRu: cleanTitle,
        badge: hasFileBackup ? "Файл" : allReadOnly ? "Чтение" : `${group.steps.length}`,
        group,
      });
    }
    return items;
  }, [isFcmServiceEcu, serviceEcuSpecialProcs, dedupedServiceSpecialGroups, serviceSearch]);

  const openedSpecialEntry = useMemo(
    () => specialMenuItems.find((item) => item.id === openedSpecialId) ?? null,
    [specialMenuItems, openedSpecialId],
  );

  const serviceSpecialCount = specialMenuItems.length;
  const serviceActuatorCount = useMemo(
    () =>
      serviceEcuActuatorProcs.length +
      serviceMutActuators.filter((step) => step.actType !== 2 && step.actType !== 4).length,
    [serviceEcuActuatorProcs, serviceMutActuators],
  );
  const codingEcus = useMemo(
    () => (vehicle?.ecus ?? []).filter((ecu) => ecu.coding != null),
    [vehicle],
  );

  const openEcu = async (ecu: CatalogEcu, serviceSet?: MitsubishiServiceSet) => {
    stopLive.current = true;
    setLive(false);
    setSelectedKey(ecu.sysKey);
    setSelectedSkey(null);
    setServiceResult(null);
    setSignalQuery("");
    setPicked([]);
    setSamples([]);
    setLiveNow({});
    setSignals([]);
    setMutActuators([]);
    setMutSpecial([]);
    setMutWorkspace("live");
    setMutResult(null);
    if (!vehicle) return;
    try {
      let diagVersion: string | null = null;
      let partNumber: string | null = null;
      if (phase === "vehicle") {
        setStatus("Читаю парт-номер и версию блока…");
        const identity = await readModuleIdentity(ecu);
        diagVersion = identity.diagVersion;
        partNumber = identity.partNumber;
      }
      const query = new URLSearchParams({
        vkey: vehicle.vkey,
        sysKey: String(ecu.sysKey),
      });
      if (diagVersion) query.set("diagVersion", diagVersion);
      if (partNumber) query.set("partNumber", partNumber);
      const [signalsResponse, mutResponse] = await Promise.all([
        fetch(`/api/etacs-coding/diag/signals?${query.toString()}`),
        fetch(`/api/etacs-coding/diag/mut-functions?${query.toString()}`),
      ]);
      const body = (await signalsResponse.json()) as {
        error?: string;
        skey?: string;
        signals?: CatalogSignal[];
        profileNoteRu?: string;
      };
      if (!signalsResponse.ok) throw new Error(body.error || "Список параметров недоступен");
      const list = body.signals ?? [];
      setSelectedSkey(body.skey ?? null);
      setSignals(list);
      if (mutResponse.ok) {
        const mutBody = (await mutResponse.json()) as {
          actuatorTests?: CatalogMutStep[];
          specialFunctions?: CatalogMutFunctionGroup[];
        };
        setMutActuators(mutBody.actuatorTests ?? []);
        setMutSpecial(mutBody.specialFunctions ?? []);
      } else {
        setMutActuators([]);
        setMutSpecial([]);
      }
      const serviceIds = serviceSet ? pickServiceSetSignals(list, serviceSet, MAX_LIVE) : [];
      setPicked(serviceIds.length > 0 ? serviceIds : pickPreferredMonitorSignals(list, MAX_LIVE));
      setStatus(null);
      requestAnimationFrame(() => {
        document.getElementById("mitsu-live-workspace")?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Список параметров недоступен");
    }
  };

  const resolveSkeyForEcu = async (ecu: CatalogEcu): Promise<string> => {
    if (selectedKey === ecu.sysKey && selectedSkey) return selectedSkey;
    if (!vehicle) throw new Error("Сначала выберите автомобиль из каталога.");
    let diagVersion: string | null = null;
    let partNumber: string | null = null;
    if (phase === "vehicle") {
      setStatus("Читаю парт-номер и версию блока…");
      const identity = await readModuleIdentity(ecu);
      diagVersion = identity.diagVersion;
      partNumber = identity.partNumber;
    }
    const query = new URLSearchParams({
      vkey: vehicle.vkey,
      sysKey: String(ecu.sysKey),
    });
    if (diagVersion) query.set("diagVersion", diagVersion);
    if (partNumber) query.set("partNumber", partNumber);
    const response = await fetch(`/api/etacs-coding/diag/signals?${query.toString()}`);
    const body = (await response.json()) as { error?: string; skey?: string };
    if (!response.ok) throw new Error(body.error || "Не удалось определить блок");
    if (!body.skey) throw new Error("Каталог MMC не нашёл этот блок.");
    return body.skey;
  };

  const readStepMonitorSignals = async (step: CatalogMutStep, ecu: CatalogEcu) => {
    const monSignals = step.monitorSignals ?? [];
    if (monSignals.length === 0 || phase !== "vehicle") return;
    const tx = ecu.txCanId;
    const rx = ecu.rxCanId;
    try {
      await session.sendUds("6", tx, rx, shouldPreferUdsOverKwp(ecu) ? "10 03" : "10 92", false);
    } catch {
      /* optional session */
    }
    const groups = new Map<string, CatalogSignal[]>();
    for (const sig of monSignals) {
      const k = `${sig.service.toString(16)}-${sig.localId.toString(16)}`;
      const bucket = groups.get(k) ?? [];
      bucket.push(sig);
      groups.set(k, bucket);
    }
    const decodedMap: Record<string, string> = {};
    for (const group of groups.values()) {
      const first = group[0]!;
      const req =
        first.service === 0x22
          ? `22 ${first.localId.toString(16).padStart(4, "0")}`
          : `${first.service.toString(16).padStart(2, "0")} ${first.localId.toString(16).padStart(2, "0")}`;
      try {
        const { parsed } = await session.sendUds("6", tx, rx, req, false);
        for (const sig of group) {
          const d = parsed.kind === "positive" ? decodeCatalogSignal(sig, parsed.payload) : null;
          decodedMap[sig.id] = d ? `${d.text}${sig.unit ? ` ${sig.unit}` : ""}` : "—";
        }
      } catch {
        for (const sig of group) decodedMap[sig.id] = "—";
      }
    }
    setSpecialMonitorValues((prev) => ({ ...prev, [step.id]: decodedMap }));
  };

  const runCatalogMutStep = async (
    step: CatalogMutStep,
    ecu: CatalogEcu,
    uploadHex?: string,
    inputValue?: number,
  ) => {
    if (phase !== "vehicle" || busy) return;
    if (liveRunning.current) {
      stopLive.current = true;
      setLive(false);
    }
    if (step.readOnly && step.monitorSignals && step.monitorSignals.length > 0) {
      setBusy(true);
      setError(null);
      try {
        setStatus(`Чтение: ${step.nameRu}…`);
        await readStepMonitorSignals(step, ecu);
        setStatus(`Считано: ${step.nameRu} (${step.monitorSignals.length} параметров)`);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Не удалось считать показания");
      } finally {
        setBusy(false);
      }
      return;
    }
    let binaryHex = uploadHex;
    if (step.expectsBinaryUpload && !binaryHex) {
      const file = await new Promise<File | null>((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".dat,.bin,.snapshot,.hex";
        input.onchange = () => resolve(input.files?.[0] ?? null);
        input.click();
      });
      if (!file) return;
      const buffer = await file.arrayBuffer();
      binaryHex = [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    const chosenInput = inputValue ?? specialInputValues[step.id] ?? step.inputParam?.options[0]?.value;
    const chosenLabel =
      step.inputParam?.options.find((opt) => opt.value === chosenInput)?.ru ??
      step.inputParam?.options.find((opt) => opt.value === chosenInput)?.en;
    const confirmed = window.confirm(
      `${step.nameRu}${chosenLabel ? ` (${chosenLabel})` : ""}\n\nБлок: ${ecu.nameRu}\nАдрес: ${ecu.txCanId}→${ecu.rxCanId}\n\nВыполнить команду MUT?`,
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    setMutResult(null);
    const isInteractiveActuator =
      (step.udsServiceId === 0x30 || step.udsServiceId === 0x2f) &&
      step.actType !== 2 &&
      step.actType !== 4;
    if (isInteractiveActuator) {
      stopActuatorRef.current = false;
      setActiveActuatorId(step.id);
      setActuatorElapsedSec(0);
    }
    try {
      setStatus(`MUT: ${step.nameRu}…`);
      const res = await session.runMitsubishiCatalogMutStep({
        txCanId: ecu.txCanId,
        rxCanId: ecu.rxCanId,
        step,
        uploadHex: binaryHex,
        ...(chosenInput != null ? { inputValue: chosenInput } : {}),
        preferUds: shouldPreferUdsOverKwp(ecu),
        ...(isInteractiveActuator
          ? {
              shouldStop: () => stopActuatorRef.current,
              maxHoldMs: 15_000,
              onHoldTick: (sec: number) => {
                setActuatorElapsedSec(sec);
                setStatus(`Тест «${step.nameRu}»: активно ${sec} с (автостоп через 15 с)…`);
              },
            }
          : {}),
      });
      setMutResult(res);
      if (res.success && step.monitorSignals && step.monitorSignals.length > 0) {
        await readStepMonitorSignals(step, ecu);
      }
      setStatus(res.success ? `Выполнено: ${step.nameRu}` : `Отказ: ${step.nameRu}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Функция MUT не выполнена");
    } finally {
      setActiveActuatorId(null);
      setBusy(false);
    }
  };

  const runServiceProcedure = async (proc: MitsubishiServiceProcedure, ecu: CatalogEcu) => {
    if (phase !== "vehicle" || busy) return;
    if (liveRunning.current) {
      stopLive.current = true;
      setLive(false);
    }
    setBusy(true);
    setError(null);
    setServiceResult(null);
    try {
      setStatus("Определяю блок…");
      const skey = await resolveSkeyForEcu(ecu);
      const confirmed = window.confirm(
        `${proc.nameRu}\n\nАвтомобиль: ${vehicle?.nameRu ?? "—"}\nБлок: ${ecu.nameRu}\n\nНазначение:\n${proc.descriptionRu}\n\nОбязательные условия:\n${proc.preconditionsRu}\n\nВыполнить процедуру?`,
      );
      if (!confirmed) {
        setStatus(null);
        return;
      }
      setStatus(`Выполняю «${proc.nameRu}»…`);
      const res = await session.runMitsubishiServiceProcedure({
        procedureId: proc.id,
        skey,
        txCanId: ecu.txCanId,
        rxCanId: ecu.rxCanId,
      });
      setServiceResult(res);
      setStatus(`Выполнено: ${proc.nameRu}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Сервисная процедура не выполнена");
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const readTcmOnce = async () => {
    if (phase !== "vehicle" || busy) return;
    setBusy(true);
    setError(null);
    try {
      setTcm(await session.readMitsubishiTransmission());
    } catch (cause) {
      setTcm(null);
      setError(cause instanceof Error ? cause.message : "Нет ответа коробки передач");
    } finally {
      setBusy(false);
    }
  };

  const toggleTcmLive = async () => {
    if (tcmLiveRef.current) {
      tcmLiveRef.current = false;
      setTcmLive(false);
      return;
    }
    if (phase !== "vehicle" || busy) return;
    tcmLiveRef.current = true;
    setTcmLive(true);
    setError(null);
    try {
      while (tcmLiveRef.current) {
        setTcm(await session.readMitsubishiTransmission());
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Сбой live АКПП/CVT");
    } finally {
      tcmLiveRef.current = false;
      setTcmLive(false);
    }
  };

  const readMeterOnce = async () => {
    if (phase !== "vehicle" || busy) return;
    setBusy(true);
    setError(null);
    try {
      setMeter(await session.readMitsubishiMeter());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Нет ответа приборки");
    } finally {
      setBusy(false);
    }
  };

  const toggleSignal = (id: string) => {
    setPicked((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= MAX_LIVE) return current;
      return [...current, id];
    });
  };

  const startLive = async () => {
    if (!selected || pickedSignals.length === 0 || liveRunning.current) return;
    liveRunning.current = true;
    stopLive.current = false;
    setLive(true);
    setError(null);
    liveMinMaxRef.current.clear();
    const tx = selected.txCanId;
    const rx = selected.rxCanId;
    try {
      try {
        await session.sendUds("6", tx, rx, "10 92", false);
      } catch {
        try {
          await session.sendUds("6", tx, rx, "10 03", false);
        } catch {
          /* some modules answer data requests without an explicit session */
        }
      }
      while (!stopLive.current) {
      const now: Record<string, string> = {};
      const numeric: Record<string, number | null> = {};
      const groups = new Map<string, CatalogSignal[]>();
      for (const signal of pickedSignals) {
        const key = `${signal.service.toString(16)}-${signal.localId.toString(16)}`;
        const bucket = groups.get(key) ?? [];
        bucket.push(signal);
        groups.set(key, bucket);
      }
      for (const group of groups.values()) {
        if (stopLive.current) break;
        const first = group[0]!;
        const request =
          first.service === 0x22
            ? `22 ${first.localId.toString(16).padStart(4, "0")}`
            : `21 ${first.localId.toString(16).padStart(2, "0")}`;
        try {
          const { parsed } = await session.sendUds("6", tx, rx, request, false);
          for (const signal of group) {
            const decoded = parsed.kind === "positive" ? decodeCatalogSignal(signal, parsed.payload) : null;
            now[signal.id] = decoded?.text ?? "—";
            numeric[signal.id] = decoded?.numeric ?? null;
          }
        } catch {
          for (const signal of group) {
            now[signal.id] = "—";
            numeric[signal.id] = null;
          }
        }
      }
      if (stopLive.current) break;
      for (const signal of pickedSignals) {
        const n = numeric[signal.id];
        if (n == null || Number.isNaN(n)) continue;
        const prev = liveMinMaxRef.current.get(signal.id);
        liveMinMaxRef.current.set(signal.id, {
          min: prev ? Math.min(prev.min, n) : n,
          max: prev ? Math.max(prev.max, n) : n,
        });
      }
      setLiveMinMaxTick((t) => t + 1);
      setLiveNow(now);
      setSamples((prev) => [...prev, { t: Date.now(), values: numeric }].slice(-MAX_POINTS));
      await new Promise((resolve) => setTimeout(resolve, 40));
      }
    } finally {
      liveRunning.current = false;
      setLive(false);
    }
  };

  const downloadVisit = () => {
    const pressures = pickedSignals
      .filter((signal) => /pressure|давлени/i.test(`${signal.nameEn} ${signal.nameRu}`))
      .map((signal) => ({
        label: signal.nameRu || signal.nameEn,
        value: liveNow[signal.id] ?? "",
      }));
    const csv = buildMitsubishiVisitReport({
      vin,
      vehicleName: vehicle ? vehicle.nameRu : null,
      modules: (vehicle?.ecus ?? []).map((ecu) => {
        const report = reports[ecuReportKey(ecu)];
        const master = texts[ecu.dtcMasterId] ?? {};
        return {
          nameRu: ecu.nameRu,
          address: `${ecu.txCanId}→${ecu.rxCanId}`,
          responded: report ? report.responded : null,
          partNumber: report?.partNumber ?? null,
          dtcs: (report?.dtcs ?? []).map((dtc) => ({
            code: dtc.code,
            textRu: master[dtc.code]?.ru || dtc.description,
            remedy: dtc.remedy ?? remedyForDtcCode(dtc.code),
            active: dtc.active,
          })),
        };
      }),
      transmission: tcm
        ? {
            kind: tcm.transmissionType,
            tempC: tcm.atfTempC,
            pipeC: tcm.atfTempPipeC,
            panC: tcm.atfTempPanC,
            formula: tcm.atfFormula === "a-55" ? "CVT A-55" : "8AT/5AT A-50",
            bandRu: tcm.atfTempC != null ? mitsubishiFluidBand(tcm.atfTempC, tcm.transmissionType).labelRu : null,
            selector: tcm.selectorPosition,
            gear: tcm.currentGearText,
            inputRpm: tcm.inputShaftRpm,
            outputRpm: tcm.outputShaftRpm,
            degradation: tcm.cvtDegradationCount,
          }
        : null,
      pressures,
      tpms: [],
      meter: meter ? { fuelLiters: meter.fuelLiters, odometerKm: meter.odometerKm } : null,
      live: pickedSignals.map((signal) => ({
        name: signal.nameRu || signal.nameEn,
        value: liveNow[signal.id] ?? "",
        unit: signal.unit,
      })),
    });
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `qhub-visit-${vin || vehicle?.vkey || "mitsubishi"}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const serviceButtons: Array<{ set: MitsubishiServiceSet; label: string }> = [
    { set: "engine", label: "Двигатель" },
    { set: "gearbox", label: "Коробка" },
    { set: "4wd", label: "4WD" },
    { set: "body", label: "Кузов" },
  ];

  const liveWorkspace =
    selected ? (
      <div
        id="mitsu-live-workspace"
        className="scroll-mt-3 space-y-2 rounded-xl border border-emerald-500/30 bg-white p-3"
      >
        <div className="sticky top-0 z-20 -mx-3 space-y-2 border-b border-gray-200 bg-white/95 px-3 pb-3 pt-0.5 backdrop-blur-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-emerald-700">Live · {selected.nameRu}</h3>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={phase !== "vehicle" || busy || picked.length === 0}
                onClick={() => {
                  if (live) {
                    stopLive.current = true;
                    setLive(false);
                    return;
                  }
                  void startLive();
                }}
                className={`shrink-0 rounded-xl px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-40 ${
                  live ? "bg-amber-600" : "bg-emerald-600"
                }`}
              >
                {live ? "Стоп" : `Старт (${picked.length})`}
              </button>
              <button
                type="button"
                disabled={picked.length === 0}
                onClick={() => setBigScreenOpen(true)}
                className="shrink-0 rounded-xl border border-gray-900 bg-gray-900 px-3 py-2.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
              >
                ⛶ Большой экран
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              className="rounded border border-gray-300 px-2 py-1 text-[10px] text-gray-700"
              onClick={() => setPicked(pickPreferredMonitorSignals(signals, MAX_LIVE))}
            >
              Датчики MMC
            </button>
            <button
              type="button"
              className="rounded border border-gray-300 px-2 py-1 text-[10px] text-gray-700"
              onClick={() => setPicked(signals.slice(0, MAX_LIVE).map((s) => s.id))}
            >
              Первые {MAX_LIVE}
            </button>
            <button
              type="button"
              className="rounded border border-gray-300 px-2 py-1 text-[10px] text-gray-700"
              onClick={() => setPicked([])}
            >
              Сброс
            </button>
          </div>
          {mutActuators.length > 0 || mutSpecial.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-1">
              {(
                [
                  ["live", `Data List (${signals.length})`],
                  ...(mutActuators.length > 0
                    ? ([["actuator", `Actuator (${mutActuators.length})`]] as const)
                    : []),
                  ...(mutSpecial.length > 0
                    ? ([["special", `Special (${mutSpecial.reduce((n, g) => n + g.steps.length, 0)})`]] as const)
                    : []),
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMutWorkspace(id)}
                  className={`rounded-lg px-2.5 py-1 text-[10px] font-medium ${
                    mutWorkspace === id
                      ? "border border-gray-900 bg-gray-900 text-white"
                      : "border border-gray-300 text-gray-800"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {mutWorkspace === "live" && pickedSignals.length > 0 ? (
          <LiveMetricCards
            items={pickedSignals.map((signal) => {
              void liveMinMaxTick;
              const stats = liveMinMaxRef.current.get(signal.id);
              const digits = Math.min(Math.max(signal.decimals, 0), 6);
              return {
                id: signal.id,
                label: signal.nameRu || signal.nameEn,
                value: liveNow[signal.id] ?? "—",
                unit: signal.unit,
                minText: stats ? stats.min.toFixed(digits) : null,
                maxText: stats ? stats.max.toFixed(digits) : null,
                highlight: live,
              };
            })}
          />
        ) : mutWorkspace === "live" ? (
          <p className="text-xs text-gray-500">Отметьте параметры в «Настройка» ниже.</p>
        ) : null}

        {mutWorkspace === "live" ? (
        <details className="rounded-lg border border-gray-200 bg-gray-50 p-2">
          <summary className="cursor-pointer text-xs font-semibold text-gray-700">
            Настройка параметров ({picked.length}/{MAX_LIVE})
          </summary>
          <input
            value={signalQuery}
            onChange={(event) => setSignalQuery(event.target.value)}
            placeholder="Поиск"
            className="mt-2 w-full min-w-0 rounded-lg border border-gray-300 bg-gray-50 px-2 py-2 text-sm text-gray-900"
          />
          <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto">
            {visibleSignals.map((signal) => {
              const checked = picked.includes(signal.id);
              return (
                <li key={signal.id}>
                  <label className="flex items-center gap-2 text-xs text-gray-800">
                    <input type="checkbox" checked={checked} onChange={() => toggleSignal(signal.id)} />
                    <span className="min-w-0 flex-1 truncate">{signal.nameRu || signal.nameEn}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </details>
        ) : null}

        <LiveBigScreenModal
          open={bigScreenOpen}
          onClose={() => setBigScreenOpen(false)}
          title={selected ? `MMC · ${selected.nameRu}` : "MMC Live"}
          subtitle="Data List · Экран не гаснет"
          items={pickedSignals.map((signal) => {
            void liveMinMaxTick;
            const stats = liveMinMaxRef.current.get(signal.id);
            const digits = Math.min(Math.max(signal.decimals, 0), 6);
            return {
              id: signal.id,
              label: signal.nameRu || signal.nameEn,
              value: liveNow[signal.id] ?? "—",
              unit: signal.unit,
              minText: stats ? stats.min.toFixed(digits) : null,
              maxText: stats ? stats.max.toFixed(digits) : null,
              highlight: live,
            };
          })}
          liveActive={live}
          canToggleLive={phase === "vehicle" && !busy && picked.length > 0}
          onToggleLive={() => {
            if (live) {
              stopLive.current = true;
              setLive(false);
              return;
            }
            void startLive();
          }}
        />

        {mutWorkspace === "actuator" ? (
          <div className="space-y-2">
            <p className="text-[11px] text-gray-600">
              Actuator test из профиля MUT (SKEY {selectedSkey ?? "—"}). Удерживается с TesterPresent (3E 00) до нажатия «Стоп» (автостоп 15 с).
            </p>
            <ul className="max-h-80 space-y-2 overflow-y-auto">
              {mutActuators
                .filter((step) => step.actType !== 2 && step.actType !== 4)
                .map((step) => {
                const isRunningThis = activeActuatorId === step.id;
                return (
                <li key={step.id} className="rounded-lg border border-gray-200 bg-gray-50 p-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 text-xs font-medium text-gray-900">
                      {step.nameRu || step.nameEn}
                      {step.udsServiceId === 0x2f ? (
                        <span className="ml-1.5 font-mono text-[10px] font-normal text-gray-500">UDS 2F</span>
                      ) : null}
                    </div>
                    {isRunningThis ? (
                      <button
                        type="button"
                        onClick={() => {
                          stopActuatorRef.current = true;
                        }}
                        className="shrink-0 rounded-lg border border-red-600 bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-700"
                      >
                        Стоп ({actuatorElapsedSec} с)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={phase !== "vehicle" || busy}
                        onClick={() => void runCatalogMutStep(step, selected)}
                        className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40"
                      >
                        Пуск
                      </button>
                    )}
                  </div>
                </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {mutWorkspace === "special" ? (
          <div className="max-h-96 space-y-3 overflow-y-auto">
            {mutSpecial.map((group) => (
              <div key={group.fid} className="rounded-lg border border-gray-200 bg-gray-50 p-2.5">
                <h4 className="text-xs font-semibold text-gray-900">
                  {group.nameRu}
                </h4>
                <ul className="mt-2 space-y-2">
                  {group.steps.map((step) => (
                    <li key={step.id} className="rounded border border-white bg-white p-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="min-w-0 text-[11px] text-gray-800">
                          {step.nameRu || step.nameEn}
                          {step.expectsBinaryUpload ? (
                            <span className="ml-1 text-amber-800">· файл .dat / snapshot</span>
                          ) : null}
                        </p>
                        <button
                          type="button"
                          disabled={phase !== "vehicle" || busy}
                          onClick={() => void runCatalogMutStep(step, selected)}
                          className="shrink-0 rounded border border-gray-900 px-2 py-1 text-[10px] font-semibold text-gray-900 disabled:opacity-40"
                        >
                          {step.expectsBinaryUpload ? "Загрузить…" : "Выполнить"}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : null}

        {mutResult ? (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs text-emerald-950">
            <div className="font-semibold">MUT: {mutResult.nameRu}</div>
            <div className="mt-1 text-[11px]">{mutResult.success ? "Успех" : "Отказ или неполный ответ"}</div>
            <ul className="mt-1 max-h-28 list-disc overflow-y-auto pl-4 text-[10px]">
              {mutResult.steps.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {mutWorkspace === "live" && availableProcedures.length > 0 ? (
          <details open className="rounded-lg border border-amber-300/80 bg-amber-50/40 p-2.5">
            <summary className="cursor-pointer text-xs font-semibold text-gray-900">
              Калибровки, сбросы адаптаций и тесты MMC ({availableProcedures.length})
            </summary>
            <p className="mt-1 text-[11px] leading-snug text-gray-600">
              Показаны процедуры для блока «{selected.nameRu}» автомобиля {vehicle?.nameRu}. Полный список — на вкладке «Сервис и тесты».
            </p>
            <div className="mt-2 space-y-2">
              {availableProcedures.map((proc) => (
                <div
                  key={proc.id}
                  className="rounded-lg border border-gray-200 bg-white p-2.5 shadow-2xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-gray-900">{proc.nameRu}</div>
                    </div>
                    <button
                      type="button"
                      disabled={phase !== "vehicle" || busy}
                      onClick={() => void runServiceProcedure(proc, selected)}
                      className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
                    >
                      Выполнить
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-gray-700">{proc.descriptionRu}</p>
                  <p className="mt-1 text-[10px] font-medium text-amber-900">
                    Условия: {proc.preconditionsRu}
                  </p>
                </div>
              ))}
            </div>
            {serviceResult ? (
              <div className="mt-2 rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs text-emerald-950">
                <div className="font-semibold">Результат: {serviceResult.nameRu}</div>
                {serviceResult.decodedSummary ? (
                  <div className="mt-1 font-mono text-[11px] font-bold text-emerald-900">
                    {serviceResult.decodedSummary}
                  </div>
                ) : null}
              </div>
            ) : null}
          </details>
        ) : null}

        {mutWorkspace === "live" ? <LiveChart signals={pickedSignals} samples={samples} /> : null}
      </div>
    ) : null;

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        {vehicles.length > 0 ? (
          <label className="flex w-full sm:min-w-[240px] sm:flex-1 flex-col gap-1 text-xs text-gray-500">
            <span>{vinMatches.length > 1 && !vehicle ? "Модели по VIN" : "Машина"}</span>
            <select
              value={vehicle?.vkey ?? ""}
              onChange={(event) => {
                if (event.target.value) void chooseVehicle(event.target.value);
              }}
              className="w-full rounded-lg border border-gray-300 bg-gray-50 px-3 py-2 text-sm text-gray-900"
            >
              <option value="">Выберите</option>
              {(vinMatches.length > 1 && !vehicle ? vinMatches : vehicles).map((item) => (
                <option key={item.vkey} value={item.vkey}>
                  {item.nameRu}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            vinAutoTried.current = true;
            vehiclePickedManually.current = false;
            void identify();
          }}
          className="rounded-lg border border-gray-900 bg-gray-900 hover:bg-gray-800 px-3 py-2 text-xs font-medium text-white disabled:opacity-40"
        >
          Определить по VIN
        </button>
      </div>
      {vin ? <p className="truncate font-mono text-[10px] text-gray-500">VIN {vin}</p> : null}
      {status ? <p className="text-xs text-emerald-800">{status}</p> : null}
      {error ? (
        <p className="rounded-lg border border-red-300 bg-red-50 p-2 text-xs text-red-800">{error}</p>
      ) : null}
      {phase !== "vehicle" ? (
        <p className="text-xs text-gray-500">Подключите vLinker для опроса блоков.</p>
      ) : null}

      {section === "service" ? (
      <div className="space-y-3 rounded-xl border border-amber-300/80 bg-white p-3">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-gray-900">Сервис и тесты · MUT-III</h3>
          <p className="mt-0.5 text-[11px] leading-snug text-gray-500">
            {vehicle
              ? `Выберите блок автомобиля «${vehicle.nameRu}» — доступны Special Functions, Actuator Tests, калибровки и Coding как в MUT-SW.`
              : "Подключите адаптер или выберите машину вручную, чтобы открыть функции MUT-III."}
          </p>
        </div>

        {/* MUT-SW style inner tabs */}
        <div className="flex min-w-0 flex-wrap gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1">
          <button
            type="button"
            onClick={() => setServiceTab("special")}
            className={`min-w-[6.5rem] flex-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
              serviceTab === "special" ? "bg-gray-900 text-white" : "text-gray-600 hover:text-gray-900"
            }`}
          >
            Special Function{serviceSpecialCount > 0 ? ` (${serviceSpecialCount})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setServiceTab("actuator")}
            className={`min-w-[6.5rem] flex-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
              serviceTab === "actuator" ? "bg-gray-900 text-white" : "text-gray-600 hover:text-gray-900"
            }`}
          >
            Actuator Test{serviceActuatorCount > 0 ? ` (${serviceActuatorCount})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setServiceTab("coding")}
            className={`min-w-[4.5rem] flex-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
              serviceTab === "coding" ? "bg-gray-900 text-white" : "text-gray-600 hover:text-gray-900"
            }`}
          >
            Coding
          </button>
        </div>

        {/* ECU Selector for Special Functions & Actuator Tests */}
        {vehicle && (serviceTab === "special" || serviceTab === "actuator") ? (
          <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-[11px] text-gray-500">
                <span>Блок управления (ECU)</span>
                <select
                  value={serviceEcuKey ?? ""}
                  disabled={serviceMutLoading}
                  onChange={(event) => {
                    const key = Number(event.target.value);
                    const ecu = vehicle.ecus.find((item) => item.sysKey === key);
                    if (ecu) void loadServiceEcuFunctions(ecu);
                  }}
                  className="w-full rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-900"
                >
                  {vehicle.ecus.map((ecu) => (
                    <option key={ecu.sysKey} value={ecu.sysKey}>
                      {ecu.nameRu} ({ecu.txCanId}→{ecu.rxCanId})
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-[160px] flex-1 flex-col gap-1 text-[11px] text-gray-500">
                <span>Поиск функции / теста</span>
                <input
                  type="search"
                  value={serviceSearch}
                  onChange={(event) => setServiceSearch(event.target.value)}
                  placeholder="Поиск функции или теста…"
                  className="w-full rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs text-gray-900"
                />
              </label>
            </div>
            {serviceMutSkey || serviceMutNote ? (
              <p className="font-mono text-[10px] text-gray-500">
                {serviceMutSkey ? `SKEY ${serviceMutSkey}` : ""}
                {serviceMutSkey && serviceMutNote ? " · " : ""}
                {serviceMutNote ?? ""}
              </p>
            ) : null}
          </div>
        ) : null}

        {/* TAB 1: Special Function — 2-level MUT-SW navigation (Menu -> Focused Function Screen) */}
        {serviceTab === "special" ? (
          <div className="space-y-2.5">
            {serviceMutLoading ? (
              <p className="text-xs text-gray-500">Загрузка Special Function блока…</p>
            ) : !serviceEcu ? (
              <p className="text-xs text-gray-500">Выберите автомобиль и блок управления.</p>
            ) : openedSpecialEntry ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 border-b border-gray-200 pb-2">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenedSpecialId(null);
                      setFileBackupNote(null);
                    }}
                    className="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-50"
                  >
                    ← Назад к списку
                  </button>
                  <span className="truncate text-xs font-semibold text-gray-900">{openedSpecialEntry.titleRu}</span>
                </div>

                {openedSpecialEntry.kind === "fcm_calibration" ? (
                  <div className="space-y-2.5 rounded-xl border border-amber-400/80 bg-amber-50/50 p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-xs font-bold text-gray-900">
                          Калибровка радара ACC / FCM (Mode 1 / Mode 2 / Mode 3)
                        </h4>
                        <p className="mt-0.5 text-[11px] leading-snug text-gray-600">
                          По бюллетеню MSB-16X35-001: ровная площадка, мишень MB993007 на 1070 мм по оси авто, зажигание ON (двигатель заглушен), сектор 5×2,5 м перед радаром свободен.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={phase !== "vehicle" || busy}
                        onClick={() => void refreshFcmStatus()}
                        className="shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-40"
                      >
                        Статус (21 07)
                      </button>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-3">
                      {FCM_CALIBRATION_MODES.map((spec) => {
                        const done =
                          spec.mode === 1
                            ? fcmStatus?.mode1Done
                            : spec.mode === 2
                              ? fcmStatus?.mode2Done
                              : fcmStatus?.mode3Done;
                        return (
                          <div
                            key={spec.mode}
                            className={`flex flex-col justify-between gap-2 rounded-lg border p-2.5 ${
                              done ? "border-emerald-400 bg-emerald-50/70" : "border-gray-200 bg-white"
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-xs font-bold text-gray-900">Mode {spec.mode}</span>
                                <span
                                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                    done
                                      ? "bg-emerald-600 text-white"
                                      : fcmStatus
                                        ? "bg-gray-200 text-gray-700"
                                        : "bg-gray-100 text-gray-500"
                                  }`}
                                >
                                  {done ? "Done" : fcmStatus ? "Not done" : spec.mirrorAngleRu}
                                </span>
                              </div>
                              <p className="mt-1 text-[10px] leading-snug text-gray-600">{spec.hintRu}</p>
                            </div>
                            <button
                              type="button"
                              disabled={phase !== "vehicle" || busy}
                              onClick={() => void runFcmMode(spec.mode)}
                              className="w-full rounded-lg border border-gray-900 bg-gray-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
                            >
                              Запустить Mode {spec.mode}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {fcmStatus ? (
                      <div
                        className={`rounded-lg border p-2.5 text-xs ${
                          fcmStatus.outcome === "ok"
                            ? "border-emerald-400 bg-emerald-50 text-emerald-950"
                            : fcmStatus.outcome === "failed_8"
                              ? "border-red-400 bg-red-50 text-red-950"
                              : "border-amber-300 bg-white text-gray-900"
                        }`}
                      >
                        <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                          <div>
                            <div className="text-[10px] text-gray-500">Винт верт. (No.57)</div>
                            <div className="font-mono text-sm font-bold">
                              {fcmStatus.verticalScrewTurns > 0 ? "+" : ""}
                              {fcmStatus.verticalScrewTurns.toFixed(2)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-gray-500">Винт гориз. (No.58)</div>
                            <div className="font-mono text-sm font-bold">
                              {fcmStatus.horizontalScrewTurns > 0 ? "+" : ""}
                              {fcmStatus.horizontalScrewTurns.toFixed(2)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-gray-500">Угол верт. (измер.)</div>
                            <div className="font-mono text-sm font-semibold">
                              {fcmStatus.verticalMeasuredDeg != null ? `${fcmStatus.verticalMeasuredDeg}°` : "—"}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-gray-500">Угол гориз. (измер.)</div>
                            <div className="font-mono text-sm font-semibold">
                              {fcmStatus.horizontalMeasuredDeg != null ? `${fcmStatus.horizontalMeasuredDeg}°` : "—"}
                            </div>
                          </div>
                        </div>
                        <p className="mt-2 text-[11px] font-medium">{fcmNote || fcmStatus.summaryRu}</p>
                      </div>
                    ) : fcmNote ? (
                      <p className="rounded-lg border border-gray-200 bg-white p-2 text-[11px] text-gray-700">
                        {fcmNote}
                      </p>
                    ) : null}
                  </div>
                ) : openedSpecialEntry.kind === "procedure" ? (
                  <ServiceProcedureCard
                    proc={openedSpecialEntry.proc}
                    disabled={phase !== "vehicle" || busy}
                    onRun={() => void runServiceProcedure(openedSpecialEntry.proc, serviceEcu)}
                  />
                ) : (
                  <ul className="space-y-2">
                    {openedSpecialEntry.group.steps.map((step) => {
                      const monVals = specialMonitorValues[step.id];
                      const chosenInput =
                        specialInputValues[step.id] ?? step.inputParam?.options[0]?.value;
                      if (step.fileBackup) {
                        return (
                          <li key={step.id} className="space-y-2.5 rounded-xl border border-gray-200 bg-gray-50 p-3">
                            <div>
                              <div className="text-xs font-bold text-gray-900">{step.nameRu}</div>
                              <p className="mt-1 text-[11px] leading-snug text-gray-600">
                                Используется при замене блока управления (например, блока кругового обзора / камеры): сначала считайте файл калибровки со старого блока и сохраните его, затем запишите этот файл в новый блок.
                                {step.fileBackup.expectedBytes > 0
                                  ? ` Ожидаемый размер: ${step.fileBackup.expectedBytes} байт.`
                                  : ""}
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {step.fileBackup.readServiceId != null ? (
                                <button
                                  type="button"
                                  disabled={phase !== "vehicle" || busy}
                                  onClick={() => void readCalibrationFile(step, serviceEcu)}
                                  className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
                                >
                                  Считать и сохранить файл
                                </button>
                              ) : null}
                              {step.fileBackup.writeServiceId != null ? (
                                <button
                                  type="button"
                                  disabled={phase !== "vehicle" || busy}
                                  onClick={() => void writeCalibrationFile(step, serviceEcu)}
                                  className="rounded-lg border border-amber-700 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-40"
                                >
                                  Загрузить файл и записать
                                </button>
                              ) : null}
                            </div>
                            {fileBackupNote ? (
                              <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-2 font-mono text-[11px] text-emerald-950">
                                {fileBackupNote}
                              </p>
                            ) : null}
                          </li>
                        );
                      }
                      return (
                        <li key={step.id} className="space-y-2 rounded-lg border border-gray-200 bg-white p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="min-w-0 flex-1 text-xs font-medium text-gray-900">
                              {step.nameRu || step.nameEn}
                              {step.readOnly ? (
                                <span className="ml-1.5 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-normal text-gray-600">
                                  только чтение · {step.monitorSignals?.length ?? 0} парам.
                                </span>
                              ) : null}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {!step.readOnly && step.monitorSignals && step.monitorSignals.length > 0 ? (
                                <button
                                  type="button"
                                  disabled={phase !== "vehicle" || busy}
                                  onClick={() => void readStepMonitorSignals(step, serviceEcu)}
                                  className="shrink-0 rounded-lg border border-gray-300 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                                >
                                  Статус
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={phase !== "vehicle" || busy}
                                onClick={() => void runCatalogMutStep(step, serviceEcu, undefined, chosenInput)}
                                className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
                              >
                                {step.readOnly
                                  ? "Считать"
                                  : step.expectsBinaryUpload
                                    ? "Загрузить…"
                                    : "Выполнить"}
                              </button>
                            </div>
                          </div>
                          {step.inputParam ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] text-gray-500">Режим:</span>
                              {step.inputParam.options.map((opt) => (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() =>
                                    setSpecialInputValues((prev) => ({ ...prev, [step.id]: opt.value }))
                                  }
                                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                                    chosenInput === opt.value
                                      ? "border-gray-900 bg-gray-900 text-white"
                                      : "border-gray-300 bg-gray-50 text-gray-700 hover:bg-gray-100"
                                  }`}
                                >
                                  {opt.ru || opt.en}
                                </button>
                              ))}
                            </div>
                          ) : null}
                          {step.monitorSignals && step.monitorSignals.length > 0 ? (
                            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded border border-gray-100 bg-gray-50/80 p-2 text-[10px]">
                              {step.monitorSignals.map((sig) => (
                                <div key={sig.id} className="min-w-0">
                                  <dt className="truncate text-gray-500">{sig.nameRu || sig.nameEn}</dt>
                                  <dd className="font-mono font-semibold text-gray-900">
                                    {monVals?.[sig.id] ?? "—"}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : specialMenuItems.length === 0 ? (
              <p className="text-xs text-gray-500">
                {serviceSearch.trim()
                  ? "По запросу ничего не найдено."
                  : `Для блока «${serviceEcu.nameRu}» в каталоге MUT нет Special Function.`}
              </p>
            ) : (
              <ul className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
                {specialMenuItems.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenedSpecialId(item.id);
                        setFileBackupNote(null);
                        setMutResult(null);
                        setServiceResult(null);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition hover:bg-gray-50"
                    >
                      <span className="min-w-0 flex-1 text-xs font-medium text-gray-900">
                        {item.titleRu}
                      </span>
                      <span className="shrink-0 rounded-md bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600">
                        {item.badge}
                      </span>
                      <span className="shrink-0 text-xs text-gray-400">→</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {/* TAB 2: Actuator Test (MUT-III fid=48 KWP / fid=60006 UDS 0x2F) */}
        {serviceTab === "actuator" ? (
          <div className="space-y-2">
            <p className="text-[11px] text-gray-600">
              Исполнитель удерживается с TesterPresent (3E 00) до нажатия «Стоп» (автостоп 15 с).
            </p>
            {serviceEcu && serviceEcuActuatorProcs.length > 0 ? (
              <div className="space-y-2 rounded-lg border border-amber-300/80 bg-amber-50/40 p-2.5">
                <div className="text-[11px] font-semibold text-amber-950">
                  Пошаговые тесты с проверкой ({serviceEcuActuatorProcs.length})
                </div>
                <div className="space-y-2">
                  {serviceEcuActuatorProcs.map((proc) => (
                    <ServiceProcedureCard
                      key={proc.id}
                      proc={proc}
                      disabled={phase !== "vehicle" || busy}
                      onRun={() => void runServiceProcedure(proc, serviceEcu)}
                    />
                  ))}
                </div>
              </div>
            ) : null}
            {serviceMutLoading ? (
              <p className="text-xs text-gray-500">Загрузка Actuator Test блока…</p>
            ) : !serviceEcu ? (
              <p className="text-xs text-gray-500">Выберите автомобиль и блок управления.</p>
            ) : filteredServiceActuators.length === 0 && serviceEcuActuatorProcs.length === 0 ? (
              <p className="text-xs text-gray-500">
                {serviceSearch.trim()
                  ? "По запросу ничего не найдено."
                  : `Для блока «${serviceEcu.nameRu}» в каталоге MUT нет Actuator Test.`}
              </p>
            ) : filteredServiceActuators.length > 0 ? (
              <ul className="max-h-[28rem] space-y-2 overflow-y-auto pr-0.5">
                {filteredServiceActuators.map((step) => {
                  const isRunningThis = activeActuatorId === step.id;
                  const chosenInput =
                    specialInputValues[step.id] ?? step.inputParam?.options[0]?.value;
                  return (
                    <li key={step.id} className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 text-xs font-medium text-gray-900">
                          {step.nameRu || step.nameEn}
                          {step.udsServiceId === 0x2f ? (
                            <span className="ml-1.5 font-mono text-[10px] font-normal text-gray-500">UDS 2F</span>
                          ) : null}
                        </div>
                        {isRunningThis ? (
                          <button
                            type="button"
                            onClick={() => {
                              stopActuatorRef.current = true;
                            }}
                            className="shrink-0 rounded-lg border border-red-600 bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-700"
                          >
                            Стоп ({actuatorElapsedSec} с)
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={phase !== "vehicle" || busy}
                            onClick={() => void runCatalogMutStep(step, serviceEcu, undefined, chosenInput)}
                            className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40"
                          >
                            Пуск
                          </button>
                        )}
                      </div>
                      {step.inputParam ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] text-gray-500">Режим:</span>
                          {step.inputParam.options.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={isRunningThis}
                              onClick={() =>
                                setSpecialInputValues((prev) => ({ ...prev, [step.id]: opt.value }))
                              }
                              className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                                chosenInput === opt.value
                                  ? "border-gray-900 bg-gray-900 text-white"
                                  : "border-gray-300 bg-white text-gray-700 hover:bg-gray-100"
                              }`}
                            >
                              {opt.ru || opt.en}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : null}

        {/* TAB 4: Coding (MUT-III Variant & Custom Coding) */}
        {serviceTab === "coding" ? (
          <div className="space-y-2.5">
            <p className="text-xs text-gray-600">
              Кодирование Variant / Custom (`.kon` / `.cuf`) с автоматическим бэкапом и контрольной суммой CRC выполняется в модуле Mitsubishi ETACS Coding.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Link
                href="/tools/etacs-coding?scenario=etacs_kon"
                className="rounded-xl border border-emerald-700/40 bg-emerald-50/60 p-3 transition hover:bg-emerald-50"
              >
                <div className="text-xs font-bold text-emerald-950">ETACS Coding (Variant / Custom)</div>
                <p className="mt-1 text-[11px] text-emerald-900/80">
                  Свет, DRL, замки, зеркала, TPMS, сигнализация, автозапирание и др. (620→504).
                </p>
              </Link>
              <Link
                href="/tools/etacs-coding?scenario=engine_kon"
                className="rounded-xl border border-gray-300 bg-gray-50 p-3 transition hover:bg-gray-100"
              >
                <div className="text-xs font-bold text-gray-900">Engine ECU Coding (Variant)</div>
                <p className="mt-1 text-[11px] text-gray-600">
                  Кодирование комплектации блока двигателя (круиз-контроль, КПП, рынок, 7E0→7E8).
                </p>
              </Link>
            </div>
            {codingEcus.length > 0 ? (
              <p className="text-[11px] text-gray-500">
                Блоки с поддержкой кодирования для этой модели: {codingEcus.map((e) => e.nameRu).join(", ")}.
              </p>
            ) : null}
          </div>
        ) : null}

        {mutResult ? (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs text-emerald-950">
            <div className="font-semibold">MUT: {mutResult.nameRu}</div>
            <div className="mt-1 text-[11px]">{mutResult.success ? "Успех" : "Отказ или неполный ответ"}</div>
            <ul className="mt-1 max-h-28 list-disc overflow-y-auto pl-4 text-[10px]">
              {mutResult.steps.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {serviceResult ? (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs text-emerald-950">
            <div className="font-semibold">
              Результат: {serviceResult.nameRu}
            </div>
            {serviceResult.decodedSummary ? (
              <div className="mt-1 font-mono text-[11px] font-bold text-emerald-900">
                {serviceResult.decodedSummary}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      ) : section === "live" ? (
      <>
      <div className="rounded-xl border border-gray-200 bg-white p-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-gray-900">Топливо и пробег</h3>
            <p className="text-[11px] text-gray-500">Показания приборной панели.</p>
          </div>
          <button
            type="button"
            disabled={phase !== "vehicle" || busy}
            onClick={() => void readMeterOnce()}
            className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
          >
            Считать
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[10px] uppercase tracking-wide text-gray-500">Топливо в баке</div>
            <div className="mt-1 font-mono text-3xl font-bold text-gray-900">
              {meter?.fuelLiters != null ? meter.fuelLiters.toFixed(1) : "—"}
              <span className="ml-1 text-base font-semibold text-gray-500">л</span>
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[10px] uppercase tracking-wide text-gray-500">Пробег</div>
            <div className="mt-1 font-mono text-3xl font-bold text-gray-900">
              {meter?.odometerKm != null ? meter.odometerKm.toLocaleString("ru-RU") : "—"}
              <span className="ml-1 text-base font-semibold text-gray-500">км</span>
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-gray-900">АКПП / CVT · температура масла</h3>
            <p className="text-[11px] text-gray-500">
              AT8 по картеру: 40–43 °C на 6B31 и 43–46 °C на 4N15. При 47 °C индикатор мигает, уровень не проверяют. CVT — при 70–80 °C, селектор P, холостой ход.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={phase !== "vehicle" || busy}
              onClick={() => void readTcmOnce()}
              className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
            >
              Считать АКПП
            </button>
            <button
              type="button"
              disabled={phase !== "vehicle" || busy}
              onClick={() => void toggleTcmLive()}
              className={`rounded-lg px-3 py-2 text-xs font-semibold text-white disabled:opacity-40 ${
                tcmLive ? "bg-amber-600" : "border border-emerald-600 bg-emerald-600"
              }`}
            >
              {tcmLive ? "Стоп live" : "Live АКПП"}
            </button>
          </div>
        </div>
        {tcm ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 col-span-2 sm:col-span-1">
              <div className="text-[10px] uppercase tracking-wide text-gray-500">
                {tcm.transmissionType === "CVT" ? "Масло CVT" : "ATF (картер / труба)"}
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-emerald-800">
                {tcm.atfTempC != null ? `${tcm.atfTempC} °C` : "—"}
              </div>
              {tcm.atfTempC != null ? (
                <div className="mt-1 text-[11px] font-medium text-gray-800">
                  {mitsubishiFluidBand(tcm.atfTempC, tcm.transmissionType).labelRu}
                </div>
              ) : null}
              <div className="mt-1 font-mono text-[10px] text-gray-500">
                {tcm.atfFormula === "a-55" ? "CVT" : "АКПП"}
                {tcm.atfTempPipeC != null ? ` · труба ${tcm.atfTempPipeC} °C` : ""}
                {tcm.atfTempPanC != null ? ` · картер ${tcm.atfTempPanC} °C` : ""}
              </div>
            </div>
            <div className="rounded-lg border border-gray-200 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-gray-500">Передача</div>
              <div className="mt-1 text-sm font-semibold text-gray-900">{tcm.currentGearText}</div>
              <div className="mt-1 text-[11px] text-gray-500">Селектор: {tcm.selectorPosition}</div>
            </div>
            <div className="rounded-lg border border-gray-200 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-gray-500">Валы / скорость</div>
              <div className="mt-1 text-xs text-gray-800">
                In {tcm.inputShaftRpm ?? "—"} · Out {tcm.outputShaftRpm ?? "—"} об/мин
              </div>
              <div className="mt-1 text-[11px] text-gray-500">
                {tcm.vehicleSpeedKmh != null ? `${tcm.vehicleSpeedKmh} км/ч` : "скорость —"}
                {tcm.torqueConverterSlipRpm != null ? ` · скольж. ${tcm.torqueConverterSlipRpm} об/мин` : ""}
                {tcm.lockUpDutyPct != null ? ` · блок. ${tcm.lockUpDutyPct}%` : ""}
                {tcm.cvtDegradationCount != null ? ` · деградация CVT ${tcm.cvtDegradationCount}` : ""}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-gray-500">
            Зажигание ON. На Pajero Sport III читается 8AT, на Outlander III — вариатор.
          </p>
        )}
        <div className="flex flex-wrap gap-1.5">
          {vehicle?.ecus.find((ecu) => isTransmissionEcu(ecu.nameEn, ecu.nameRu)) ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const ecu = vehicle.ecus.find((item) => isTransmissionEcu(item.nameEn, item.nameRu));
                if (ecu) void openEcu(ecu);
              }}
              className="rounded-lg border border-emerald-700 px-3 py-1.5 text-[11px] text-emerald-800 disabled:opacity-40"
            >
              Параметры АКПП
            </button>
          ) : null}
        </div>
      </div>

      {vehicle ? (
        <div className="flex flex-wrap gap-1.5">
          {serviceButtons.map((item) => {
            const ecu = vehicle.ecus.find((candidate) =>
              ecuMatchesServiceSet(candidate.nameEn, candidate.nameRu, item.set),
            );
            if (!ecu) return null;
            return (
              <button
                key={item.set}
                type="button"
                disabled={busy}
                onClick={() => void openEcu(ecu, item.set)}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-[11px] text-gray-800 disabled:opacity-40"
              >
                {item.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={downloadVisit}
            className="rounded-lg border border-gray-900 px-3 py-1.5 text-[11px] font-medium text-gray-900"
          >
            Отчёт визита
          </button>
        </div>
      ) : null}

      {liveWorkspace}
      </>
      ) : (
      <div className="rounded-xl border border-gray-200 bg-white p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-gray-900">
              Блоки{vehicle ? ` · ${vehicle.ecus.length}` : ""}
            </h3>
            <p className="mt-0.5 text-[11px] leading-snug text-gray-500">
              {vehicle
                ? "«Считать ошибки» опрашивает все блоки. «Параметры» открывает показания блока на вкладке «Блоки и live»."
                : "Подключите адаптер, чтобы определить модель по VIN, или выберите машину вручную."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {clearableEcusWithDtcs.length > 0 ? (
              <button
                type="button"
                disabled={busy || phase !== "vehicle"}
                onClick={() => void clearAllEcus()}
                className="shrink-0 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:opacity-40"
              >
                Стереть все ({clearableEcusWithDtcs.length})
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy || phase !== "vehicle" || !vehicle}
              onClick={() => void scan()}
              className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
            >
              Считать ошибки
            </button>
          </div>
        </div>
      {vehicle ? (
      <div className="mt-3 flex flex-col gap-2">
        {[...vehicle.ecus]
          .sort((a, b) => {
            const ra = reports[ecuReportKey(a)];
            const rb = reports[ecuReportKey(b)];
            const score = (r: ModuleDtcReport | undefined) => {
              if (!r) return 1;
              if (r.responded && r.dtcs.length > 0) return 0;
              if (r.responded) return 1;
              return 2;
            };
            return score(ra) - score(rb);
          })
          .map((ecu) => {
          const report = reports[ecuReportKey(ecu)];
          const master = texts[ecu.dtcMasterId] ?? {};
          const active = selectedKey === ecu.sysKey;
          return (
            <article
              key={ecu.sysKey}
              className={`rounded-xl border p-3 ${active ? "border-emerald-600 bg-white" : report && !report.responded ? "border-gray-200 bg-gray-50/60 opacity-75" : "border-gray-200 bg-gray-50"}`}
            >
              <div className="w-full text-left">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-medium text-gray-900">{ecu.nameRu}</h3>
                </div>
                <p className="mt-1 text-xs text-gray-500">
                  {report
                    ? report.responded
                      ? `${report.dtcs.length} ошибок`
                      : "не установлен в этой комплектации (нет ответа)"
                    : "ошибки ещё не считаны"}
                </p>
                {report?.responded ? (
                  <details className="mt-1.5 rounded-lg border border-gray-200/80 bg-white/80 px-2 py-1 text-[11px] text-gray-600">
                    <summary className="cursor-pointer select-none font-mono text-[10px] text-gray-500">
                      Инфо блока
                      {report.partNumber ? ` · ${report.partNumber}` : ""}
                      {report.diagVersion ? ` · v${report.diagVersion}` : ""}
                      {` · ${ecu.txCanId}→${ecu.rxCanId}`}
                    </summary>
                    <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                      <div>
                        <dt className="text-gray-400">CAN адрес</dt>
                        <dd className="font-mono text-gray-800">
                          {ecu.txCanId} → {ecu.rxCanId}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-gray-400">Протокол</dt>
                        <dd className="font-mono text-gray-800">
                          {ecu.protocolId === "00010204" || ecu.protocolId === "00010205" || (ecu.dtcComMethod ?? 0) >= 9
                            ? `UDS (${ecu.protocolId ?? "ISO 14229"})`
                            : `KWP-CAN (${ecu.protocolId ?? "MMC"})`}
                        </dd>
                      </div>
                      {report.partNumber ? (
                        <div>
                          <dt className="text-gray-400">Парт-номер (HW)</dt>
                          <dd className="font-mono text-gray-800">{report.partNumber}</dd>
                        </div>
                      ) : null}
                      {report.diagVersion ? (
                        <div>
                          <dt className="text-gray-400">Версия диагностики</dt>
                          <dd className="font-mono text-gray-800">0x{report.diagVersion}</dd>
                        </div>
                      ) : null}
                      {report.hardwareVersion ? (
                        <div>
                          <dt className="text-gray-400">HW версия</dt>
                          <dd className="font-mono text-gray-800">{report.hardwareVersion}</dd>
                        </div>
                      ) : null}
                      {report.softwareVersion ? (
                        <div>
                          <dt className="text-gray-400">SW версия</dt>
                          <dd className="font-mono text-gray-800">{report.softwareVersion}</dd>
                        </div>
                      ) : null}
                      {report.softwarePartNumber ? (
                        <div>
                          <dt className="text-gray-400">Парт-номер (SW)</dt>
                          <dd className="font-mono text-gray-800">{report.softwarePartNumber}</dd>
                        </div>
                      ) : null}
                      {report.systemName ? (
                        <div>
                          <dt className="text-gray-400">Имя системы</dt>
                          <dd className="font-mono text-gray-800">{report.systemName}</dd>
                        </div>
                      ) : null}
                      <div className="col-span-2">
                        <dt className="text-gray-400">Статус чтения</dt>
                        <dd className="font-mono text-gray-700">{report.rawStatus}</dd>
                      </div>
                    </dl>
                  </details>
                ) : null}
              </div>
              {report && report.dtcs.length > 0 ? (
                <ul className="mt-2 space-y-1 text-xs text-gray-700">
                  {report.dtcs.map((dtc) => {
                    const ffKey = `${ecu.sysKey}-${dtc.code}`;
                    const ff = freezeFrames[ffKey];
                    const ffLoading = ffLoadingKey === ffKey;
                    return (
                    <li key={dtc.code} className="rounded bg-gray-100 px-2 py-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-amber-900">{dtc.code}</span>{" "}
                          {master[dtc.code]?.ru || dtc.description}
                          {dtc.active ? "" : " · в памяти"}
                        </div>
                        <button
                          type="button"
                          disabled={busy || phase !== "vehicle"}
                          onClick={() => void readDtcFreezeFrame(ecu, dtc.code)}
                          className="shrink-0 rounded border border-gray-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                        >
                          {ffLoading ? "…" : "Стоп-кадр"}
                        </button>
                      </div>
                      <div className="mt-0.5 text-[10px] leading-snug text-gray-500">
                        {dtc.remedy ?? remedyForDtcCode(dtc.code)}
                      </div>
                      {ff ? (
                        <div className="mt-1.5 rounded border border-gray-200 bg-white p-2 text-[10px]">
                          <div className="flex items-center justify-between gap-2 text-gray-500">
                            <span className="font-semibold text-gray-800">
                              Стоп-кадр {dtc.code} ({ff.protocol.toUpperCase()})
                            </span>
                            {ff.requestHex ? <span className="font-mono">{ff.requestHex}</span> : null}
                          </div>
                          {ff.readings.length > 0 ? (
                            <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1">
                              {ff.readings.map((item) => (
                                <div key={item.id} className="min-w-0">
                                  <dt className="truncate text-gray-500">{item.nameRu}</dt>
                                  <dd className="font-mono font-semibold text-gray-900">
                                    {item.value}
                                    {item.unit ? ` ${item.unit}` : ""}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <p className="mt-1 text-gray-500">{ff.note || "Данные стоп-кадра отсутствуют"}</p>
                          )}
                        </div>
                      ) : null}
                    </li>
                    );
                  })}
                </ul>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                <button
                  type="button"
                  disabled={busy || phase !== "vehicle"}
                  onClick={() => void scanSingleEcu(ecu)}
                  className="rounded border border-gray-300 bg-white px-2 py-1 font-medium text-gray-800 disabled:opacity-40"
                >
                  Считать
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void openEcu(ecu);
                    onShowLive?.();
                  }}
                  className="rounded border border-gray-900 px-2 py-1 font-medium text-gray-900 disabled:opacity-40"
                >
                  Параметры
                </button>
                {ecu.canSafeClear && (report?.responded || (report?.dtcs.length ?? 0) > 0) ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void clearEcu(ecu)}
                    className="rounded border border-red-300 bg-red-50 px-2 py-1 font-medium text-red-900 hover:bg-red-100 disabled:opacity-40"
                  >
                    Стереть ошибки
                  </button>
                ) : null}
                {ecu.coding ? (
                  <Link
                    href={`/tools/etacs-coding?scenario=${ecu.coding === "engine" ? "engine_kon" : "etacs_kon"}`}
                    className="rounded border border-emerald-800 px-2 py-1 text-emerald-800"
                  >
                    Кодирование
                  </Link>
                ) : null}
              </div>
            </article>
          );
        })}
        {vehicle.ecus.length === 0 ? (
          <p className="text-xs text-gray-500">В каталоге этой машины нет блоков.</p>
        ) : null}
      </div>
      ) : null}
      </div>
      )}
    </section>
  );
}

function ServiceProcedureCard({
  proc,
  disabled,
  onRun,
}: {
  proc: MitsubishiServiceProcedure;
  disabled: boolean;
  onRun: () => void;
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-2.5 shadow-2xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-gray-900">{proc.nameRu}</div>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={onRun}
          className="shrink-0 rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
        >
          Выполнить
        </button>
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-gray-700">{proc.descriptionRu}</p>
      <p className="mt-1 text-[10px] font-medium text-amber-900">Условия: {proc.preconditionsRu}</p>
    </div>
  );
}

function LiveChart({ signals, samples }: { signals: CatalogSignal[]; samples: Sample[] }) {
  if (signals.length === 0 || samples.length < 2) return null;
  const width = 320;
  const height = 96;
  const colors = ["#34d399", "#38bdf8", "#fbbf24", "#f472b6"];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="mt-3 h-24 w-full" role="img" aria-label="График параметров">
      {signals.map((signal, index) => {
        const series = samples.map((sample) => sample.values[signal.id]).filter((value): value is number => value != null);
        if (series.length < 2) return null;
        const min = Math.min(...series);
        const max = Math.max(...series);
        const span = max - min || 1;
        const points = samples
          .map((sample, sampleIndex) => {
            const value = sample.values[signal.id];
            if (value == null) return null;
            const x = (sampleIndex / (samples.length - 1)) * width;
            const y = height - ((value - min) / span) * (height - 8) - 4;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .filter((point): point is string => point != null)
          .join(" ");
        return (
          <polyline
            key={signal.id}
            fill="none"
            stroke={colors[index % colors.length]}
            strokeWidth="1.5"
            points={points}
          />
        );
      })}
    </svg>
  );
}

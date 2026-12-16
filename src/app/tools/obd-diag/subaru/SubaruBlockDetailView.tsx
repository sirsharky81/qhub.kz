"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ManualDtcLink } from "@/components/subaru/ManualDtcLink";
import { remedyForDtcCode } from "@/lib/obd/dtc-remedies";
import type { ModuleDtcReport, ObdBleSession } from "@/lib/obd/obd-session";
import { subaruPidGroups } from "@/lib/obd/subaru-pid-groups";
import {
  buildSsm4RequestHex,
  decodeSsm4SignalPayload,
  type Ssm4SignalDef,
  type Ssm4SystemEntry,
  type Ssm4VehicleModel,
} from "@/lib/obd/subaru-ssm4-catalog";
import {
  classifySubaruDtcStatus,
  formatSubaruUserValue,
  getSubaruBlockProfile,
  getSubaruBlockScanStatus,
  getSubaruCandidateCanTargets,
  subaruReadError,
  subaruTargetReportKey,
  type SubaruCanTargetPair,
  type SubaruFunctionTabId,
  type SubaruVehicleContext,
} from "@/lib/obd/subaru-ssm4-modules";
import { useScreenWakeLock } from "@/lib/obd/use-screen-wake-lock";
import { LiveBigScreenModal } from "../LiveBigScreenModal";
import { LiveMetricCards, type LiveMetricCard } from "../LiveMetricCards";
import { useObservations } from "./useDriverAssistant";
import {
  SubaruFunctionPageView,
  type SelectedBlockFunction,
} from "./SubaruFunctionPageView";

interface Props {
  system: Ssm4SystemEntry;
  session: ObdBleSession;
  ready: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  report?: ModuleDtcReport;
  canScan: boolean;
  safeToClear: boolean;
  onScanSingle: () => void;
  onClearSingle: () => void;
  onBackToList: () => void;
  vin?: string | null;
  vehicle?: Ssm4VehicleModel;
  modelYear?: number | null;
  vehicleContext?: SubaruVehicleContext;
}

const TAB_LABELS: Record<SubaruFunctionTabId, string> = {
  dtc: "F1 DTC",
  "cancel-code": "F2 Cancel Code",
  "data-monitor": "F3 Data Monitor",
  "active-test": "F4 Active Test",
  "work-support": "F5 Work Support",
  customize: "F6 Customize",
  "ecu-info": "F10 ECU Info",
};

const MAX_LIVE = 16;

interface EcuInfoRow {
  label: string;
  didHex: string;
  value: string;
}

export function SubaruBlockDetailView({
  system,
  session,
  ready,
  busy,
  setBusy,
  setError,
  report,
  onScanSingle,
  onClearSingle,
  canScan,
  safeToClear,
  onBackToList,
  vin,
  vehicle,
  modelYear,
  vehicleContext,
}: Props) {
  const observations = useObservations();
  const ccu7d0Ok = Boolean(vehicleContext?.reportsByTx?.["7D0"]?.responded);
  const mfd7d5Ok = Boolean(vehicleContext?.reportsByTx?.["7D5"]?.responded);
  const profile = useMemo(
    () => getSubaruBlockProfile(system, vehicleContext),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [system, vehicleContext?.vehicleId, vehicleContext?.vin, vehicleContext?.modelYear, ccu7d0Ok, mfd7d5Ok],
  );
  const [activeTab, setActiveTab] = useState<SubaruFunctionTabId>("dtc");
  const [selectedFn, setSelectedFn] = useState<SelectedBlockFunction | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  // Data Monitor state
  const defaultSignalCount = system.id === "sys-tpm" ? Math.min(13, MAX_LIVE) : 10;
  const [customListFilter, setCustomListFilter] = useState<string>("ALL");
  const [sigQuery, setSigQuery] = useState("");
  const [signalLimit, setSignalLimit] = useState(100);
  const [pickedIds, setPickedIds] = useState<string[]>(() =>
    profile.signals.slice(0, defaultSignalCount).map((s) => s.id),
  );
  const [liveActive, setLiveActive] = useState(false);
  const [bigScreenOpen, setBigScreenOpen] = useState(false);
  const [pressureUnit, setPressureUnit] = useState<"kpa" | "bar" | "psi">("kpa");
  const [liveStatusNote, setLiveStatusNote] = useState<string | null>(null);
  const [liveValues, setLiveValues] = useState<Record<string, { text: string; numeric: number | null }>>({});
  const [liveMinMax, setLiveMinMax] = useState<Record<string, { min: number; max: number }>>({});
  const liveStopRef = useRef(false);

  useScreenWakeLock(liveActive || bigScreenOpen);

  // Customize state
  const [customizeValues, setCustomizeValues] = useState<Record<string, string | null>>({});
  const [customizeRawByDid, setCustomizeRawByDid] = useState<Record<string, number[]>>({});
  const [customizeSelected, setCustomizeSelected] = useState<Record<string, number>>({});
  const [customizeTarget, setCustomizeTarget] = useState<SubaruCanTargetPair | null>(null);
  const [customizeWriteStatus, setCustomizeWriteStatus] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const customizeRun = useRef<symbol | null>(null);
  useEffect(() => {
    return () => {
      customizeRun.current = null;
    };
  }, [profile.customizeItems, ready, session, activeTab]);

  // ECU Info state
  const [ecuInfoRows, setEcuInfoRows] = useState<EcuInfoRow[]>([]);

  // The parent keys this component by connection, vehicle and physical ECU.
  // New reports on the same vehicle must not reset the selected tab.
  useEffect(() => {
    return () => {
      liveStopRef.current = true;
    };
  }, []);

  const customLists = useMemo(() => {
    const set = new Set<string>();
    for (const s of profile.signals) {
      if (s.customList) set.add(s.customList);
    }
    return ["ALL", ...Array.from(set)];
  }, [profile.signals]);

  const pidGroups = useMemo(
    () => subaruPidGroups(profile.system, profile.signals, vehicleContext?.vin, vehicleContext),
    [profile, vehicleContext],
  );
  const pidGroup = pidGroups.find((group) => group.id === customListFilter);
  const visibleSignals = useMemo(() => {
    const q = sigQuery.trim().toLowerCase();
    return (pidGroup?.signals ?? profile.signals).filter((s) => {
      if (!pidGroup && customListFilter !== "ALL" && s.customList !== customListFilter) return false;
      if (!q) return true;
      return `${s.nameEn} ${s.nameRu} ${s.shortName} $${s.addressOrDid}`.toLowerCase().includes(q);
    });
  }, [profile.signals, pidGroup, customListFilter, sigQuery]);

  const pickedSignals = useMemo(
    () => profile.signals.filter((s) => pickedIds.includes(s.id)),
    [profile.signals, pickedIds],
  );

  // If Level 3 (specific function page) is open, render it exclusively
  if (selectedFn) {
    return (
      <SubaruFunctionPageView
        system={system}
        selectedFn={selectedFn}
        session={session}
        ready={ready}
        busy={busy}
        setBusy={setBusy}
        setError={setError}
        vin={vin}
        vehicleContext={vehicleContext}
        onBack={() => setSelectedFn(null)}
      />
    );
  }

  const toggleSignal = (id: string) => {
    setPickedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= MAX_LIVE) return prev;
      return [...prev, id];
    });
  };

  const showMonitor = (dids: readonly { didHex: string }[]) => {
    const wanted = new Set(dids.map((item) => item.didHex));
    const signals = profile.signals.filter((s) => s.protocol === "uds-22" && wanted.has(s.addressOrDid));
    setPickedIds(signals.slice(0, MAX_LIVE).map((s) => s.id));
    setLiveValues({});
    setLiveMinMax({});
    setLiveStatusNote("Выбраны параметры для наблюдения. Управляющие команды не отправляются.");
    setActiveTab("data-monitor");
  };

  const toggleLiveMonitor = async () => {
    if (liveActive) {
      liveStopRef.current = true;
      setLiveStatusNote("Завершение опроса…");
      return;
    }
    if (!ready || busy || pickedSignals.length === 0) return;
    const generation = observations?.generation;
    liveStopRef.current = false;
    setBusy(true);
    setLiveActive(true);
    setLiveValues({});
    setLiveStatusNote(null);
    setLiveMinMax({});
    setError(null);
    const localMinMax = new Map<string, { min: number; max: number }>();

    const candidates = getSubaruCandidateCanTargets(
      system.txHex,
      system.rxHex,
      system.nTaHex,
      vehicleContext,
      system.abbr,
    );
    const triedSessions = new Set<string>();
    const openedSessions = new Map<string, SubaruCanTargetPair>();
    const silentTargets = new Set<string>();
    const singleFrameProvenReqs = new Set<string>();
    const obd01FallbackReqs = new Set<string>();
    const targetKey = (t: SubaruCanTargetPair) => subaruTargetReportKey(t.txHex, t.nTaHex);
    let lastKeepAliveAt = Date.now();

    const openExtendedSessionOnce = async (target: SubaruCanTargetPair): Promise<boolean> => {
      const key = targetKey(target);
      if (triedSessions.has(key)) return false;
      triedSessions.add(key);
      try {
        const res = await session.sendUds(
          "6",
          target.txHex,
          target.rxHex,
          "10 03",
          false,
          target.nTaHex,
          { singleFrame: !target.nTaHex, timeoutMs: 1_500 },
        );
        if (res.parsed.kind === "positive") {
          openedSessions.set(key, target);
          silentTargets.delete(key);
          lastKeepAliveAt = Date.now();
          return true;
        }
        if (res.parsed.kind === "empty") {
          silentTargets.add(key);
        }
        return false;
      } catch {
        silentTargets.add(key);
        return false;
      }
    };

    const isSessionIdle = () => session.phase === "idle";

    try {
      if (!candidates.length) throw new Error("Нет адреса для этого блока.");
      const resolvedTargetByReq = new Map<string, SubaruCanTargetPair | null>();
      let passCount = 0;
      let recoveredChannelOnce = false;
      let consecutiveSilentPasses = 0;

      while (!liveStopRef.current && !isSessionIdle()) {
        passCount++;
        const nextValues: Record<string, { text: string; numeric: number | null }> = {};
        let positiveCount = 0;

        // Every physical UDS 22 request already resets the ECU's 5s S3 session timer;
        // only send explicit 3E 00 if >2.5s elapsed since the last positive traffic.
        if (passCount > 1 && openedSessions.size > 0 && Date.now() - lastKeepAliveAt > 2_500) {
          for (const activeTarget of openedSessions.values()) {
            if (liveStopRef.current) break;
            try {
              await session.sendUds(
                "6",
                activeTarget.txHex,
                activeTarget.rxHex,
                "3E 00",
                false,
                activeTarget.nTaHex,
                { singleFrame: !activeTarget.nTaHex, timeoutMs: 1_200 },
              );
              lastKeepAliveAt = Date.now();
            } catch {
              /* ignore keepalive errors */
            }
          }
        }

        // Group identical requests (e.g. multi-wheel TPMS DID $1022/$1021/$1028) to avoid duplicate CAN traffic
        const byReq = new Map<string, { reqSpaced: string; signals: Ssm4SignalDef[] }>();
        for (const sig of pickedSignals) {
          const built = buildSsm4RequestHex(sig);
          const cleanReq = built.requestHex.replace(/\s+/g, "").toUpperCase();
          const bucket = byReq.get(cleanReq);
          if (bucket) {
            bucket.signals.push(sig);
          } else {
            byReq.set(cleanReq, { reqSpaced: built.requestHex, signals: [sig] });
          }
        }

        for (const [cleanReq, group] of byReq.entries()) {
          if (liveStopRef.current) break;
          const cachedTarget = resolvedTargetByReq.get(cleanReq);
          // Skip requests that were unsupported on all candidate CAN addresses, re-probing every 10th pass
          if (cachedTarget === null && passCount > 1 && passCount % 10 !== 0) {
            for (const sig of group.signals) {
              nextValues[sig.id] = { text: "—", numeric: null };
            }
            continue;
          }

          const baseOrder: SubaruCanTargetPair[] =
            cachedTarget != null
              ? [cachedTarget, ...candidates.filter((c) => targetKey(c) !== targetKey(cachedTarget))]
              : candidates;

          const tryOrder: SubaruCanTargetPair[] =
            cachedTarget != null
              ? baseOrder
              : [
                  ...baseOrder.filter((c) => !silentTargets.has(targetKey(c))),
                  ...baseOrder.filter((c) => silentTargets.has(targetKey(c))),
                ];

          let matchedDecodedById: Record<string, ReturnType<typeof decodeSsm4SignalPayload>> | null =
            null;
          let matchedTarget: SubaruCanTargetPair | null = null;
          const isUds22 = cleanReq.startsWith("22");
          const isF4Mirror = cleanReq.startsWith("22F4") && cleanReq.length === 6;
          const useSingleFrame = singleFrameProvenReqs.has(cleanReq);

          for (const target of tryOrder) {
            if (liveStopRef.current) break;
            const key = targetKey(target);
            const canTryMode01 =
              isF4Mirror && !target.nTaHex && (target.txHex === "7E0" || target.txHex === "7E1");
            const probeMode01 = async () => {
              const pidHex = cleanReq.slice(4);
              const res01 = await session.sendUds(
                "6",
                target.txHex,
                target.rxHex,
                `01 ${pidHex}`,
                false,
                undefined,
                { singleFrame: pidHex !== "34", timeoutMs: 1_500 },
              );
              if (res01.parsed.kind === "positive" && res01.parsed.payload.length >= 2) {
                return {
                  kind: "positive" as const,
                  sid: 0x62,
                  payload: [0xf4, ...res01.parsed.payload],
                };
              }
              return res01.parsed;
            };
            const probeTarget = async (sf: boolean) =>
              session.sendUds(
                "6",
                target.txHex,
                target.rxHex,
                group.reqSpaced,
                false,
                target.nTaHex,
                { singleFrame: sf && !target.nTaHex, timeoutMs: 2_000 },
              );

            try {
              let parsed =
                canTryMode01 && obd01FallbackReqs.has(`${key}:${cleanReq}`)
                  ? await probeMode01()
                  : (await probeTarget(useSingleFrame)).parsed;
              if (parsed.kind !== "positive" && isUds22 && !triedSessions.has(key)) {
                const openedNow = await openExtendedSessionOnce(target);
                if (openedNow && !liveStopRef.current) {
                  ({ parsed } = await probeTarget(false));
                }
              }
              if (parsed.kind !== "positive" && canTryMode01 && !liveStopRef.current) {
                const fallbackParsed = await probeMode01();
                if (fallbackParsed.kind === "positive") {
                  obd01FallbackReqs.add(`${key}:${cleanReq}`);
                  parsed = fallbackParsed;
                }
              }

              if (parsed.kind === "positive") {
                silentTargets.delete(key);
                lastKeepAliveAt = Date.now();
                if (!target.nTaHex && parsed.payload.length <= 6) {
                  singleFrameProvenReqs.add(cleanReq);
                }
                const decodedMap: Record<string, ReturnType<typeof decodeSsm4SignalPayload>> = {};
                let anyDecoded = false;
                for (const sig of group.signals) {
                  const d = decodeSsm4SignalPayload(sig, parsed.payload);
                  decodedMap[sig.id] = d;
                  if (d !== null) anyDecoded = true;
                }
                if (anyDecoded) {
                  matchedDecodedById = decodedMap;
                  matchedTarget = target;
                  break;
                }
              } else if (parsed.kind === "negative") {
                silentTargets.delete(key);
              }
            } catch {
              if (isUds22 && !triedSessions.has(key)) {
                const openedNow = await openExtendedSessionOnce(target);
                if (openedNow && !liveStopRef.current) {
                  try {
                    const { parsed } = await probeTarget(false);
                    if (parsed.kind === "positive") {
                      silentTargets.delete(key);
                      lastKeepAliveAt = Date.now();
                      if (!target.nTaHex && parsed.payload.length <= 6) {
                        singleFrameProvenReqs.add(cleanReq);
                      }
                      const decodedMap: Record<string, ReturnType<typeof decodeSsm4SignalPayload>> =
                        {};
                      let anyDecoded = false;
                      for (const sig of group.signals) {
                        const d = decodeSsm4SignalPayload(sig, parsed.payload);
                        decodedMap[sig.id] = d;
                        if (d !== null) anyDecoded = true;
                      }
                      if (anyDecoded) {
                        matchedDecodedById = decodedMap;
                        matchedTarget = target;
                        break;
                      }
                    }
                  } catch {
                    /* try next candidate CAN target */
                  }
                }
              }
            }
          }

          if (!liveStopRef.current && observations && observations.generation === generation) {
            for (const sig of group.signals) {
              observations.monitor(system.abbr, sig, matchedDecodedById?.[sig.id]?.text ?? null);
            }
          }
          if (matchedDecodedById && matchedTarget) {
            resolvedTargetByReq.set(cleanReq, matchedTarget);
            for (const sig of group.signals) {
              const decoded = matchedDecodedById[sig.id] ?? null;
              if (decoded) positiveCount++;
              nextValues[sig.id] = {
                text: decoded?.text ?? "—",
                numeric: decoded?.numeric ?? null,
              };
              if (decoded?.numeric != null && !Number.isNaN(decoded.numeric)) {
                const prev = localMinMax.get(sig.id);
                localMinMax.set(sig.id, {
                  min: prev ? Math.min(prev.min, decoded.numeric) : decoded.numeric,
                  max: prev ? Math.max(prev.max, decoded.numeric) : decoded.numeric,
                });
              }
            }
          } else {
            resolvedTargetByReq.set(cleanReq, null);
            for (const sig of group.signals) {
              nextValues[sig.id] = { text: "—", numeric: null };
            }
          }
        }

        if (liveStopRef.current || isSessionIdle()) break;

        if (positiveCount === 0 && !recoveredChannelOnce) {
          recoveredChannelOnce = true;
          triedSessions.clear();
          silentTargets.clear();
          resolvedTargetByReq.clear();
          setLiveValues({});
          try {
            await session.recoverUdsChannel("6");
            continue;
          } catch {
            /* proceed to show status note */
          }
        }

        if (positiveCount > 0) {
          consecutiveSilentPasses = 0;
        } else {
          consecutiveSilentPasses++;
        }

        setLiveStatusNote(
          positiveCount === 0
            ? "Блок не ответил на выбранные параметры (проверьте зажигание IG ON и условия работы)."
            : null,
        );
        setLiveMinMax(Object.fromEntries(localMinMax.entries()));
        setLiveValues(nextValues);
        if (consecutiveSilentPasses >= 3) {
          liveStopRef.current = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    } catch (err) {
      if (!isSessionIdle()) {
        setLiveValues({});
        setError(err instanceof Error ? err.message : "Сбой Data Monitor");
      }
    } finally {
      liveStopRef.current = true;
      if (!isSessionIdle()) {
        for (const activeTarget of openedSessions.values()) {
          if (activeTarget.txHex === "763" || activeTarget.txHex === "750") continue;
          try {
            await session.sendUds(
              "6",
              activeTarget.txHex,
              activeTarget.rxHex,
              "10 01",
              false,
              activeTarget.nTaHex,
              { singleFrame: !activeTarget.nTaHex, timeoutMs: 1_200 },
            );
          } catch {
            /* ignore */
          }
        }
      }
      setLiveActive(false);
      setLiveStatusNote((s) => s === "Завершение опроса…" ? "Опрос остановлен. Показаны последние значения." : s);
      setBusy(false);
    }
  };

  const readEcuInfo = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const candidates = getSubaruCandidateCanTargets(
      system.txHex,
      system.rxHex,
      system.nTaHex,
      vehicleContext,
      system.abbr,
    );
    const opened = new Map<string, SubaruCanTargetPair>();
    const targetKey = (t: SubaruCanTargetPair) => subaruTargetReportKey(t.txHex, t.nTaHex);
    try {
      if (!candidates.length) throw new Error("Нет адреса для этого блока.");
      let preferred = candidates[0]!;
      for (const c of candidates) {
        try {
          await session.sendUds("6", c.txHex, c.rxHex, "10 03", false, c.nTaHex);
          opened.set(targetKey(c), c);
          preferred = c;
          break;
        } catch {
          /* try next candidate */
        }
      }

      const probes: Array<{ label: string; cmd: string; sid: number; didHex: string }> = [
        { label: "ECU Parts Number", cmd: "22 F1 87", sid: 0x22, didHex: "F187" },
        { label: "Subaru Part Number", cmd: "22 F1 8E", sid: 0x22, didHex: "F18E" },
        { label: "Software Information", cmd: "22 F1 89", sid: 0x22, didHex: "F189" },
        { label: "Calibration ID", cmd: "22 F1 82", sid: 0x22, didHex: "F182" },
        { label: "Boot Software", cmd: "22 F1 80", sid: 0x22, didHex: "F180" },
        { label: "System Name", cmd: "22 F1 97", sid: 0x22, didHex: "F197" },
        { label: "VIN", cmd: "22 F1 90", sid: 0x22, didHex: "F190" },
        { label: "Счётчик запусков и таймер IG", cmd: "22 10 1E", sid: 0x22, didHex: "101E" },
      ];
      if (!system.nTaHex && (system.txHex === "7E0" || system.txHex === "7E1")) {
        probes.push(
          { label: "OBD Calibration ID", cmd: "09 04", sid: 0x09, didHex: "0904" },
          { label: "OBD CVN", cmd: "09 06", sid: 0x09, didHex: "0906" },
        );
      }

      const out: EcuInfoRow[] = [];
      for (const p of probes) {
        const order = [preferred, ...candidates.filter((c) => targetKey(c) !== targetKey(preferred))];
        let resolvedValue: string | null = null;
        let sawNegative = false;
        for (const target of order) {
          const key = targetKey(target);
          if (!opened.has(key)) {
            opened.set(key, target);
            try {
              await session.sendUds("6", target.txHex, target.rxHex, "10 03", false, target.nTaHex);
            } catch {
              /* ignore */
            }
          }
          try {
            const { parsed } = await session.sendUds(
              "6",
              target.txHex,
              target.rxHex,
              p.cmd,
              false,
              target.nTaHex,
            );
            if (parsed.kind === "positive" && (p.sid === 0x22
              ? parsed.payload.length > 2 && parsed.payload[0] * 256 + parsed.payload[1] === parseInt(p.didHex, 16)
              : parsed.payload.length > 1 && parsed.payload[0] === parseInt(p.didHex.slice(-2), 16))) {
              preferred = target;
              resolvedValue = formatSubaruUserValue(parsed.payload, p.sid, target.txHex);
              break;
            }
            if (parsed.kind === "negative") sawNegative = true;
          } catch {
            /* try next target */
          }
        }
        out.push({
          label: p.label,
          didHex: p.didHex,
          value: resolvedValue ?? (sawNegative ? "Не поддерживается" : "Нет ответа"),
        });
      }
      setEcuInfoRows(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка чтения ECU Info");
    } finally {
      for (const target of opened.values()) {
        try {
          await session.sendUds("6", target.txHex, target.rxHex, "10 01", false, target.nTaHex);
        } catch {
          /* ignore */
        }
      }
      setBusy(false);
    }
  };

  const readCustomizeCurrent = async () => {
    if (!ready || busy || liveActive || profile.customizeItems.length === 0) return;
    const candidates = getSubaruCandidateCanTargets(
      system.txHex,
      system.rxHex,
      system.nTaHex,
      vehicleContext,
      system.abbr,
    );
    if (!candidates.length) {
      setError("Нет подтверждённого адреса блока для чтения Customize.");
      return;
    }
    const run = Symbol();
    customizeRun.current = run;
    setBusy(true);
    setError(null);
    setCustomizeValues({});
    setCustomizeWriteStatus({});
    const opened = new Map<string, SubaruCanTargetPair>();
    const targetKey = (t: SubaruCanTargetPair) => subaruTargetReportKey(t.txHex, t.nTaHex);
    try {
      if (system.txHex.trim().toUpperCase() === "787" || system.txHex.trim().toUpperCase() === "785") {
        await session.prepareSubaruGateway();
      }
      const groups = new Map<string, (typeof profile.customizeItems)[number][]>();
      for (const item of profile.customizeItems) {
        if (!item.decode || !/^(?!35)[0-9A-F]{4}$/.test(item.didHex)) continue;
        const group = groups.get(item.didHex) ?? [];
        group.push(item);
        groups.set(item.didHex, group);
      }

      let targets = candidates;
      for (const [did, items] of groups) {
        const id = parseInt(did, 16);
        let data: number[] | undefined;
        for (const target of targets) {
          if (run !== customizeRun.current) return;
          const key = targetKey(target);
          if (!opened.has(key)) {
            opened.set(key, target);
            try {
              await session.sendUds("6", target.txHex, target.rxHex, "10 03", false, target.nTaHex, {
                timeoutMs: 1_500,
              });
            } catch {
              /* optional */
            }
          }
          try {
            const { parsed } = await session.sendUds(
              "6",
              target.txHex,
              target.rxHex,
              `22 ${did.slice(0, 2)} ${did.slice(2)}`,
              false,
              target.nTaHex,
              { timeoutMs: 1_500 },
            );
            const { payload } = parsed;
            if (
              parsed.kind !== "positive" || parsed.sid !== 0x22 || payload.length < 3 ||
              payload[0] !== (id >> 8) || payload[1] !== (id & 0xff)
            ) continue;
            data = payload.slice(2);
            targets = [target];
            setCustomizeTarget(target);
            break;
          } catch {
            // No verified response from this target.
          }
        }
        if (run !== customizeRun.current) return;
        if (data) {
          setCustomizeRawByDid((prev) => ({ ...prev, [did]: data! }));
        }
        const values: Record<string, string | null> = {};
        const selectedNext: Record<string, number> = {};
        for (const item of items) {
          const decoded = data ? item.decode?.(data) ?? null : null;
          values[item.id] = decoded;
          if (decoded && item.patternValues?.length) {
            const matched = item.patternValues.find((p) => p.labelRu === decoded);
            if (matched) selectedNext[item.id] = matched.value;
          }
        }
        setCustomizeValues((prev) => ({ ...prev, ...values }));
        if (Object.keys(selectedNext).length > 0) {
          setCustomizeSelected((prev) => ({ ...prev, ...selectedNext }));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка чтения Customize");
    } finally {
      for (const target of opened.values()) {
        try {
          await session.sendUds("6", target.txHex, target.rxHex, "10 01", false, target.nTaHex, {
            timeoutMs: 1_000,
          });
        } catch {
          /* ignore */
        }
      }
      setBusy(false);
    }
  };

  const writeCustomizeItem = async (item: (typeof profile.customizeItems)[number]) => {
    if (!ready || busy || liveActive || !item.encode || !item.patternValues?.length) return;
    const selectedValue = customizeSelected[item.id] ?? item.patternValues[0]!.value;
    const targetOpt = item.patternValues.find((p) => p.value === selectedValue);
    if (!targetOpt) return;
    const candidates = getSubaruCandidateCanTargets(
      system.txHex,
      system.rxHex,
      system.nTaHex,
      vehicleContext,
      system.abbr,
    );
    const target = customizeTarget ?? candidates[0] ?? { txHex: system.txHex, rxHex: system.rxHex, nTaHex: system.nTaHex };
    setBusy(true);
    setError(null);
    setCustomizeWriteStatus((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      let currentBytes = customizeRawByDid[item.didHex];
      const readId = parseInt(item.didHex, 16);
      if (!currentBytes) {
        try {
          const { parsed } = await session.sendUds(
            "6",
            target.txHex,
            target.rxHex,
            `22 ${item.didHex.slice(0, 2)} ${item.didHex.slice(2)}`,
            false,
            target.nTaHex,
            { timeoutMs: 1_500 },
          );
          if (
            parsed.kind === "positive" &&
            parsed.sid === 0x22 &&
            parsed.payload.length >= 3 &&
            parsed.payload[0] === (readId >> 8) &&
            parsed.payload[1] === (readId & 0xff)
          ) {
            currentBytes = parsed.payload.slice(2);
          }
        } catch {
          /* proceed with default byte width */
        }
      }
      const encoded = item.encode(selectedValue, currentBytes);
      if (!encoded || encoded.length === 0) {
        setCustomizeWriteStatus((prev) => ({
          ...prev,
          [item.id]: { ok: false, text: "Не удалось закодировать выбранное значение." },
        }));
        return;
      }
      const writeDid = (item.writeDidHex ?? item.didHex).toUpperCase();
      const dataHex = encoded.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
      const payloads: string[] = [];
      if (item.companionWrite) {
        payloads.push(`2E${item.companionWrite.didHex}${item.companionWrite.dataHex}`);
      }
      payloads.push(`2E${writeDid}${dataHex}`);

      const writeRes = await session.runSubaruUdsProcedure({
        txHex: target.txHex,
        rxHex: target.rxHex,
        nTaHex: target.nTaHex,
        payloads,
        stopOnWriteSuccess: false,
        requireAllWrites: true,
        requireCgwFilterRemove: target.txHex === "787" || target.txHex === "785",
        autoSecurityAccess: true,
      });

      // Read back to verify
      let verifiedLabel: string | null = null;
      let readbackBytes: number[] | undefined;
      try {
        const { parsed } = await session.sendUds(
          "6",
          target.txHex,
          target.rxHex,
          `22 ${item.didHex.slice(0, 2)} ${item.didHex.slice(2)}`,
          false,
          target.nTaHex,
          { timeoutMs: 1_500 },
        );
        if (
          parsed.kind === "positive" &&
          parsed.sid === 0x22 &&
          parsed.payload.length >= 3 &&
          parsed.payload[0] === (readId >> 8) &&
          parsed.payload[1] === (readId & 0xff)
        ) {
          readbackBytes = parsed.payload.slice(2);
          verifiedLabel = item.decode?.(readbackBytes) ?? null;
        }
      } catch {
        /* ignore */
      }

      if (readbackBytes) {
        setCustomizeRawByDid((prev) => ({ ...prev, [item.didHex]: readbackBytes! }));
      }
      if (verifiedLabel !== null) {
        setCustomizeValues((prev) => ({ ...prev, [item.id]: verifiedLabel }));
      }

      const ok = writeRes.success && (verifiedLabel === null || verifiedLabel === targetOpt.labelRu);
      setCustomizeWriteStatus((prev) => ({
        ...prev,
        [item.id]: {
          ok,
          text: ok
            ? `Записано: ${verifiedLabel ?? targetOpt.labelRu}`
            : `Блок не подтвердил запись (${writeRes.steps[writeRes.steps.length - 1] ?? "нет ответа"})`,
        },
      }));
    } catch (err) {
      setCustomizeWriteStatus((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          text: err instanceof Error ? err.message : "Ошибка записи параметра",
        },
      }));
    } finally {
      setBusy(false);
    }
  };

  const scanStatus = getSubaruBlockScanStatus(report);

  return (
    <div className="space-y-3">
      {/* Level 2 Header (Selected Block) */}
      <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onBackToList}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-100"
          >
            ← К списку блоков
          </button>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-gray-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
              {system.abbr}
            </span>
            <span className="rounded bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-700">
              {system.group}
            </span>
            {scanStatus !== "unscanned" && (
              <span
                className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                  scanStatus === "current"
                    ? "bg-red-600 text-white"
                    : scanStatus === "history"
                      ? "bg-amber-500 text-white"
                      : scanStatus === "no_dtc"
                        ? "bg-emerald-600 text-white"
                        : "bg-gray-200 text-gray-600"
                }`}
              >
                {scanStatus === "current"
                  ? "Current DTC"
                  : scanStatus === "history"
                    ? "History DTC"
                    : scanStatus === "no_dtc"
                      ? "No DTC"
                      : scanStatus === "no_stored" ? "OBD · нет сохранённых кодов"
                      : subaruReadError(scanStatus) ?? "Нет ответа"}
              </span>
            )}
          </div>
        </div>

        <div>
          <h3 className="text-base font-bold text-gray-900">{system.nameEn}</h3>
          <p className="text-xs text-gray-600">{system.nameRu}</p>
        </div>

        {/* Select Function Tabs (SSM4 Left Menu) */}
        <div className="flex flex-wrap gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1">
          {profile.tabs.map((tabId) => {
            const active = activeTab === tabId;
            return (
              <button
                key={tabId}
                type="button"
                disabled={busy}
                onClick={() => { setConfirmClear(false); setActiveTab(tabId); }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-gray-900 text-white shadow-2xs"
                    : "text-gray-600 hover:bg-white hover:text-gray-900"
                }`}
              >
                {TAB_LABELS[tabId]}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: F1 DTC */}
      {activeTab === "dtc" && (
        <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-gray-900">
                F1 DTC · Диагностические коды неисправностей
              </h4>
              <p className="text-[11px] text-gray-500">
                Считывает текущие (Current) и сохранённые (History) ошибки выбранного блока.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!ready || busy || !canScan}
                onClick={() => { setConfirmClear(false); onScanSingle(); }}
                className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
              >
                Считать ошибки
              </button>
              {safeToClear ? (
                <button
                  type="button"
                  disabled={!ready || busy}
                  onClick={() => setConfirmClear(true)}
                  className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100 disabled:opacity-40"
                >
                  Очистить DTC
                </button>
              ) : (
                <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">
                  {canScan ? "Очистка доступна после подтверждения кодов и адреса блока" : "Нет таблицы DTC для этого блока"}
                </span>
              )}
            </div>
          </div>

          {confirmClear && safeToClear && (
            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs space-y-2">
              <div className="font-bold text-red-950">
                Очистить ошибки в блоке {system.nameEn}?
              </div>
              {report?.dtcReadService === 0x03 && (
                <p>Очистка OBD также сбросит готовность экологических мониторов.</p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmClear(false);
                    onClearSingle();
                  }}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  Да, очистить
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-800"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {!report ? (
            <p className="text-xs text-gray-500">
              Нажмите «Считать ошибки» для опроса этого блока.
            </p>
          ) : subaruReadError(scanStatus) ? (
            <p className="text-xs text-orange-800">
              {subaruReadError(scanStatus)}. Результат проверки не подтверждён. {report.rawStatus}
            </p>
          ) : !report.responded ? (
            <p className="text-xs text-gray-500">
              Блок не ответил ({report.rawStatus}).
            </p>
          ) : scanStatus === "no_stored" ? (
            <p className="text-xs text-blue-800">Сохранённых кодов OBD нет. Полный список DTC блока не проверен.</p>
          ) : report.dtcs.length === 0 ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
              No DTC · Ошибок в блоке не обнаружено.
            </div>
          ) : (
            <ul className="space-y-2">
              {report.dtcs.map((dtc) => {
                const sev = classifySubaruDtcStatus(dtc);
                return (
                  <li
                    key={`${dtc.code}-${dtc.statusByte}`}
                    className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-gray-900">
                        {dtc.code}
                      </span>
                      <ManualDtcLink code={dtc.code} module={system.abbr} vin={vin} />
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          sev === "current"
                            ? "bg-red-100 text-red-800"
                            : "bg-blue-100 text-blue-800"
                        }`}
                      >
                        {sev === "current" ? "Current" : "History"}
                      </span>
                      <span className="font-medium text-gray-800">{dtc.description}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-gray-600">
                      {dtc.remedy ?? remedyForDtcCode(dtc.code)}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* TAB 2: F2 Cancel Code */}
      {activeTab === "cancel-code" && (
        <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-2.5">
          <div>
            <h4 className="text-sm font-bold text-gray-900">
              F2 Cancel Code · Причины временной отмены / остановки систем
            </h4>
            <p className="text-[11px] text-gray-500">
              Выберите пункт — откроется отдельная страница для считывания флагов отмены.
            </p>
          </div>
          {profile.cancelCodes.length === 0 ? (
            <p className="text-xs text-gray-500">
              Для этого блока нет отдельных регистров Cancel Code; проверьте вкладку F1 DTC.
            </p>
          ) : (
            <div className="space-y-2">
              {profile.cancelCodes.map((cc) => (
                <button
                  key={cc.id}
                  type="button"
                  onClick={() => setSelectedFn({ kind: "cancel-code", item: cc })}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-left transition hover:border-gray-900 hover:bg-white"
                >
                  <div>
                    <div className="text-xs font-bold text-gray-900">{cc.nameEn}</div>
                    <div className="text-[11px] text-gray-600">{cc.nameRu}</div>
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-gray-900">
                    Открыть →
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: F3 Data Monitor */}
      {activeTab === "data-monitor" && (() => {
        const isKpaSignal = (sig: Ssm4SignalDef) => /^(?:кПа|kPa)$/i.test(sig.unit.trim());
        const hasKpaSignals = pickedSignals.some(isKpaSignal);

        // For TPMS, arrange 4-wheel groups in top-down vehicle layout:
        // Row 1: FL (byte 0) | FR (byte 1)
        // Row 2: RL (byte 3) | RR (byte 2)
        const displayPickedSignals =
          system.id === "sys-tpm"
            ? (() => {
                const ordered = [...pickedSignals];
                for (let i = 0; i + 3 < ordered.length; i++) {
                  const a = ordered[i]!;
                  const b = ordered[i + 1]!;
                  const c = ordered[i + 2]!;
                  const d = ordered[i + 3]!;
                  if (
                    a.addressOrDid === b.addressOrDid &&
                    a.addressOrDid === c.addressOrDid &&
                    a.addressOrDid === d.addressOrDid &&
                    a.byteIndex === 0 &&
                    b.byteIndex === 1 &&
                    c.byteIndex === 2 &&
                    d.byteIndex === 3
                  ) {
                    // Swap RR (index 2) and RL (index 3) so left column = FL/RL, right column = FR/RR
                    ordered[i + 2] = d;
                    ordered[i + 3] = c;
                    i += 3;
                  }
                }
                return ordered;
              })()
            : pickedSignals;

        const formatPressure = (kpa: number) => {
          if (pressureUnit === "psi") return (kpa * 0.1450377).toFixed(1);
          if (pressureUnit === "bar") return (kpa / 100).toFixed(2);
          return kpa.toFixed(1);
        };
        const pressureUnitLabel =
          pressureUnit === "psi" ? "PSI" : pressureUnit === "bar" ? "бар" : "кПа";

        const monitorCards: LiveMetricCard[] = displayPickedSignals.map((sig) => {
          const live = liveValues[sig.id];
          const mm = liveMinMax[sig.id];
          const convertKpa = isKpaSignal(sig);
          const fmtBound = (v: number) =>
            convertKpa
              ? formatPressure(v)
              : sig.decimals > 0
                ? v.toFixed(sig.decimals)
                : String(Math.round(v));
          const valueText =
            convertKpa && live?.numeric != null
              ? formatPressure(live.numeric)
              : (live?.text ?? "—");
          return {
            id: sig.id,
            label: sig.nameRu || sig.nameEn,
            value: valueText,
            unit: convertKpa ? pressureUnitLabel : sig.unit,
            minText: mm ? fmtBound(mm.min) : null,
            maxText: mm ? fmtBound(mm.max) : null,
            highlight: liveActive,
          };
        });
        return (
          <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-bold text-gray-900">
                    F3 Data Monitor · Поток данных ({profile.signals.length} параметров)
                  </h4>
                  {vehicle && (
                    <span className="rounded-md bg-gray-100 px-2 py-0.5 text-[10px] font-semibold text-gray-700">
                      {vehicle.modelCode}
                      {modelYear ? ` · ${modelYear} MY` : ""}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-gray-500">
                  Отметьте до {MAX_LIVE} параметров и запустите Live-опрос.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hasKpaSignals && (
                  <div
                    role="group"
                    aria-label="Единицы давления"
                    className="inline-flex rounded-lg border border-gray-300 bg-gray-100 p-0.5 text-[11px] font-semibold"
                  >
                    {(
                      [
                        ["kpa", "кПа"],
                        ["psi", "PSI"],
                        ["bar", "бар"],
                      ] as const
                    ).map(([u, lbl]) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setPressureUnit(u)}
                        className={`rounded-md px-2 py-1 transition ${
                          pressureUnit === u
                            ? "bg-gray-900 text-white shadow-2xs"
                            : "text-gray-600 hover:text-gray-900"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  disabled={!ready || (busy && !liveActive) || pickedSignals.length === 0}
                  onClick={() => void toggleLiveMonitor()}
                  className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 ${
                    liveActive ? "bg-amber-600 hover:bg-amber-700" : "bg-emerald-600 hover:bg-emerald-700"
                  }`}
                >
                  {liveActive ? "Стоп Live" : `Старт Live (${pickedSignals.length})`}
                </button>
                <button
                  type="button"
                  disabled={pickedSignals.length === 0}
                  onClick={() => setBigScreenOpen(true)}
                  className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
                >
                  ⛶ Большой экран
                </button>
              </div>
            </div>

            {liveStatusNote && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {liveStatusNote}
              </div>
            )}

            {pickedSignals.length > 0 && <LiveMetricCards items={monitorCards} />}

            <LiveBigScreenModal
              open={bigScreenOpen}
              onClose={() => setBigScreenOpen(false)}
              title={`${system.abbr} · ${system.nameRu || system.nameEn}`}
              subtitle="Data Monitor · Экран не гаснет"
              items={monitorCards}
              liveActive={liveActive}
              canToggleLive={ready && pickedSignals.length > 0}
              onToggleLive={() => void toggleLiveMonitor()}
            />

          {profile.signals.length > 0 ? (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={sigQuery}
                  onChange={(e) => { setSigQuery(e.target.value); setSignalLimit(100); }}
                  placeholder="Название или DID…"
                  className="w-full sm:w-56 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
                />
                {(customLists.length > 1 || pidGroups.length > 0) && (
                  <select
                    aria-label="Группа параметров"
                    value={customListFilter}
                    onChange={(e) => { setCustomListFilter(e.target.value); setSignalLimit(100); }}
                    className="max-w-full rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    {customLists.map((cl) => (
                      <option key={cl} value={cl}>
                        {cl === "ALL" ? "Все группы" : cl}
                      </option>
                    ))}
                    {pidGroups.length > 0 && (
                      <optgroup label="Группы параметров блока">
                        {pidGroups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.label} ({group.signals.length})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                )}
                <button
                  type="button"
                  disabled={liveActive || visibleSignals.length === 0}
                  onClick={() =>
                    setPickedIds(visibleSignals.slice(0, MAX_LIVE).map((s) => s.id))
                  }
                  className="rounded border border-gray-300 bg-white px-2 py-1 text-[11px] text-gray-700"
                >
                  {visibleSignals.length > MAX_LIVE ? `Первые ${MAX_LIVE}` : `Выбрать (${visibleSignals.length})`}
                </button>
                <button
                  type="button"
                  disabled={liveActive}
                  onClick={() => setPickedIds([])}
                  className="rounded border border-gray-300 bg-white px-2 py-1 text-[11px] text-gray-700"
                >
                  Сбросить выбор
                </button>
              </div>
              {pidGroup && (
                <p className="text-[11px] text-gray-600">
                  Показаны доступные параметры выбранной группы. Выбор группы не запускает тест.
                </p>
              )}
              <div className="max-h-56 overflow-y-auto divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white">
                {visibleSignals.slice(0, signalLimit).map((sig) => {
                  const checked = pickedIds.includes(sig.id);
                  return (
                    <label
                      key={sig.id}
                      className="flex cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-xs hover:bg-gray-50"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={liveActive || (!checked && pickedIds.length >= MAX_LIVE)}
                          onChange={() => toggleSignal(sig.id)}
                        />
                        <span className="truncate font-medium text-gray-900">
                          {sig.nameRu || sig.nameEn}
                        </span>
                        {sig.protocol === "uds-22" && (
                          <span className="shrink-0 font-mono text-[10px] text-gray-500">{sig.addressOrDid}</span>
                        )}
                      </span>
                      {sig.unit ? (
                        <span className="shrink-0 font-mono text-[10px] text-gray-500">
                          {sig.unit}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
                {visibleSignals.length > signalLimit && (
                  <button type="button" className="w-full p-2 text-xs text-blue-800"
                    onClick={() => setSignalLimit((n) => n + 100)}>
                    Показать ещё ({signalLimit} из {visibleSignals.length})
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-gray-500">
              Для данного подмодуля используйте вкладку F10 ECU Info / F5 Work Support.
            </p>
          )}
        </div>
        );
      })()}

      {/* TAB 4: F4 Active Test */}
      {activeTab === "active-test" && (
        <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-2.5">
          <div>
            <h4 className="text-sm font-bold text-gray-900">
              F4 Active Test · Активные тесты исполнительных механизмов
            </h4>
            <p className="text-[11px] text-gray-500">
              Выберите исполнительный механизм для открытия панели управления (ON / OFF) и контроля параметров.
            </p>
          </div>
          {profile.activeTests.length === 0 ? (
            <p className="text-xs text-gray-500">
              Для этого блока нет активных тестов.
            </p>
          ) : (
            <div className="space-y-1.5">
              {profile.activeTests.map((test) => (
                <button
                  key={test.id}
                  disabled={busy}
                  type="button"
                  onClick={() => setSelectedFn({ kind: "active-test", item: test })}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-left transition hover:border-gray-900 hover:bg-white"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-900">{test.nameEn}</div>
                    <div className="text-[11px] text-gray-600">{test.nameRu}</div>
                  </div>
                  <span className="shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-gray-900">
                    Открыть →
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: F5 Work Support */}
      {activeTab === "work-support" && (
        <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-2.5">
          <div>
            <h4 className="text-sm font-bold text-gray-900">
              F5 Work Support · Сервисные функции и калибровки блока {system.abbr}
            </h4>
            <p className="text-[11px] text-gray-500">
              Выберите сервисную функцию, обучение или инспекцию для открытия страницы процедуры.
            </p>
          </div>

          {/* Standard SSM4 top 2 Work Support rows: ECU Parts Number & Software Information */}
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => {
                setActiveTab("ecu-info");
                if (ready && ecuInfoRows.length === 0) void readEcuInfo();
              }}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-left transition hover:border-gray-900 hover:bg-white"
            >
              <div>
                <div className="text-xs font-bold text-gray-900">ECU Parts Number</div>
                <div className="text-[11px] text-gray-600">
                  Номер детали и аппаратная идентификация блока
                </div>
              </div>
              <span className="shrink-0 text-xs font-semibold text-gray-900">Открыть →</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("ecu-info");
                if (ready && ecuInfoRows.length === 0) void readEcuInfo();
              }}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-left transition hover:border-gray-900 hover:bg-white"
            >
              <div>
                <div className="text-xs font-bold text-gray-900">Software information</div>
                <div className="text-[11px] text-gray-600">
                  Версия ПО, CalID и CVN прошивки блока
                </div>
              </div>
              <span className="shrink-0 text-xs font-semibold text-gray-900">Открыть →</span>
            </button>

            {profile.workSupport.map((ws) => (
              <button
                key={ws.id}
                disabled={busy}
                type="button"
                onClick={() => setSelectedFn({ kind: "work-support", item: ws })}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-left transition hover:border-gray-900 hover:bg-white"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-gray-900">{ws.nameEn}</div>
                  <div className="text-[11px] text-gray-600">{ws.nameRu}</div>
                </div>
                <span className="shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-gray-900">
                  Открыть →
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* TAB 6: F6 Customize */}
      {activeTab === "customize" && (
        <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-gray-900">
                F6 Customize · Настройки и кодирование блока {system.abbr} ({profile.customizeItems.length})
              </h4>
              <p className="text-[11px] text-gray-500">
                Чтение текущих значений (UDS 0x22) и запись выбранного параметра (UDS 0x2E) с проверкой применения.
              </p>
            </div>
            {profile.customizeItems.length > 0 && (
              <button
                type="button"
                disabled={!ready || busy || liveActive}
                onClick={() => void readCustomizeCurrent()}
                className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
              >
                Считать текущие значения
              </button>
            )}
          </div>

          {profile.customizeItems.length === 0 ? (
            <p className="text-xs text-gray-500">
              Для этого блока нет настроек Customize.
            </p>
          ) : (
            <div className="space-y-2">
              {profile.customizeItems.map((item) => {
                const patternValues = item.patternValues ?? [];
                const selectedVal =
                  customizeSelected[item.id] ?? patternValues[0]?.value ?? 0;
                const status = customizeWriteStatus[item.id];
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-gray-900">{item.nameRu}</div>
                        <div className="text-[11px] text-gray-600">{item.nameEn}</div>
                      </div>
                      <span className="rounded bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-gray-600 border border-gray-200">
                        ${item.didHex}
                        {item.writeDidHex && item.writeDidHex !== item.didHex
                          ? ` → $${item.writeDidHex}`
                          : ""}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-1.5 text-[11px]">
                      <span className="text-gray-500">Текущее значение</span>
                      <span className={customizeValues[item.id] ? "font-semibold text-emerald-700" : "text-gray-500"}>
                        {customizeValues[item.id] ?? (customizeValues[item.id] === null ? "Не поддерживается комплектацией" : "Не прочитано")}
                      </span>
                    </div>
                    {patternValues.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <select
                          value={selectedVal}
                          disabled={busy || liveActive}
                          onChange={(e) =>
                            setCustomizeSelected((prev) => ({
                              ...prev,
                              [item.id]: Number(e.target.value),
                            }))
                          }
                          className="w-full sm:w-auto sm:min-w-[200px] sm:flex-1 rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-xs font-medium text-gray-900"
                        >
                          {patternValues.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.labelRu}
                              {opt.labelEn !== opt.labelRu ? ` · ${opt.labelEn}` : ""} (${opt.writeHex})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!ready || busy || liveActive}
                          onClick={() => void writeCustomizeItem(item)}
                          className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-40"
                        >
                          Записать
                        </button>
                      </div>
                    )}
                    {status && (
                      <div
                        className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
                          status.ok
                            ? "border border-emerald-300 bg-emerald-50 text-emerald-900"
                            : "border border-amber-300 bg-amber-50 text-amber-900"
                        }`}
                      >
                        {status.text}
                      </div>
                    )}
                    {item.noteRu && (
                      <div className="text-[10px] text-amber-800">{item.noteRu}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 7: F10 ECU Info */}
      {activeTab === "ecu-info" && (
        <div className="rounded-xl border border-gray-200 bg-white p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-gray-900">
                F10 ECU Info · Паспорт блока {system.nameEn}
              </h4>
              <p className="text-[11px] text-gray-500">
                ECU Parts Number, Software Information, Calibration ID, VIN и счётчик IG.
              </p>
            </div>
            <button
              type="button"
              disabled={!ready || busy}
              onClick={() => void readEcuInfo()}
              className="rounded-lg border border-gray-900 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
            >
              Считать паспорт ЭБУ
            </button>
          </div>

          {ecuInfoRows.length === 0 ? (
            <p className="text-xs text-gray-500">
              Нажмите «Считать паспорт ЭБУ» при включённом зажигании.
            </p>
          ) : (
            <div className="divide-y divide-gray-200 rounded-lg border border-gray-200">
              {ecuInfoRows.map((row) => (
                <div
                  key={row.didHex}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <span className="font-medium text-gray-700">{row.label}</span>
                  <span className="font-mono text-gray-900">{row.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

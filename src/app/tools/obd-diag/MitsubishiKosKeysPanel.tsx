"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ObdBleSession, type ObdConnectionPhase } from "@/lib/obd/obd-session";
import {
  KOS_ADDITIONAL_KEY_WINDOW_SEC,
  KOS_DEFAULT_PINS,
  KOS_MAX_KEYS,
  encodeMitsubishiKosPin,
  finishKosRegistration,
  registerKosKey,
  runKosPreflightCheck,
  runKosSecurityInfoCheck,
  type KosPreflightReport,
  type KosStepResult,
} from "@/lib/obd/mitsubishi-kos-keys";
import {
  createAssistRoom,
  leaveAssistRoom,
  pollAssistRoom,
  pushAssistStatusApi,
  type AssistSession,
} from "@/lib/subaru-assist/client";
import { AssistElmChannel } from "@/lib/subaru-assist/elm-channel";
import { AssistPeer, type AssistLinkState } from "@/lib/subaru-assist/peer";
import { clearAssistRoom, loadAssistRoom, saveAssistRoom } from "@/lib/subaru-assist/persist";
import { RemoteElm327 } from "@/lib/subaru-assist/remote-elm";
import { ASSIST_ROOM_TTL_MS, assistRemainingMs } from "@/lib/subaru-assist/room-clock";
import type { AssistStatusCode } from "@/lib/subaru-assist/status";
import type { AssistRoomState } from "@/lib/subaru-assist/store";
import { AssistRoomClock } from "@/app/tools/subaru-coding/AssistRoomClock";

interface Props {
  session: ObdBleSession;
  phase: ObdConnectionPhase;
}

type AccessState =
  | { kind: "loading" }
  | { kind: "allowed"; phone: string }
  | { kind: "unauthenticated"; error: string }
  | { kind: "denied"; phone?: string; error: string };

type TransportMode = "local" | "remote";

function maskPhone(phone?: string): string {
  if (!phone || phone.length < 7) return phone ?? "";
  return `${phone.slice(0, 5)} *** ${phone.slice(-4)}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function MitsubishiKosKeysPanel({ session, phase }: Props) {
  const [access, setAccess] = useState<AccessState>({ kind: "loading" });
  const [mode, setMode] = useState<TransportMode>("local");

  // Remote room state
  const [assistSession, setAssistSession] = useState<AssistSession | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [roomState, setRoomState] = useState<AssistRoomState | null>(null);
  const [clientHere, setClientHere] = useState(false);
  const [linkState, setLinkState] = useState<AssistLinkState>("idle");
  const [remoteAttached, setRemoteAttached] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<"code" | "link" | null>(null);

  const remoteObdRef = useRef<ObdBleSession | null>(null);
  const peerRef = useRef<AssistPeer | null>(null);
  const channelRef = useRef<AssistElmChannel | null>(null);
  const assistSessionRef = useRef<AssistSession | null>(null);
  const adapterOnlineRef = useRef(false);
  const linkRef = useRef<AssistLinkState>("idle");
  const attachedRef = useRef(false);

  useEffect(() => {
    assistSessionRef.current = assistSession;
  }, [assistSession]);

  // KOS wizard state
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState("8A42");
  const [secCode, setSecCode] = useState("");
  const [showSecCode, setShowSecCode] = useState(false);
  const [wrongPinCount, setWrongPinCount] = useState(0);
  const [preflight, setPreflight] = useState<KosPreflightReport | null>(null);
  const [secCheck, setSecCheck] = useState<KosStepResult | null>(null);
  const [lastStep, setLastStep] = useState<KosStepResult | null>(null);
  const [registeredInRun, setRegisteredInRun] = useState(0);
  const [windowSecLeft, setWindowSecLeft] = useState<number>(0);
  const [rawLogs, setRawLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);

  const fetchAccess = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setAccess({ kind: "loading" });
    try {
      const res = await fetch("/api/mitsubishi-keys/access", { cache: "no-store" });
      const data = (await res.json()) as { allowed?: boolean; phone?: string; reason?: string; error?: string };
      if (res.ok && data.allowed) {
        setAccess({ kind: "allowed", phone: data.phone ?? "" });
        const stored = loadAssistRoom("master", "mitsubishi");
        if (stored && !assistSessionRef.current) {
          setAssistSession(stored.session);
          setExpiresAt(stored.expiresAt);
          setMode("remote");
        }
        return;
      }
      if (res.status === 401 || data.reason === "unauthenticated") {
        setAccess({
          kind: "unauthenticated",
          error: data.error ?? "Войдите по номеру телефона в Messenger.",
        });
        return;
      }
      setAccess({
        kind: "denied",
        phone: data.phone,
        error: data.error ?? "Этот номер не допущен к прописке ключей Mitsubishi KOS.",
      });
    } catch {
      setAccess({ kind: "denied", error: "Не удалось проверить доступ. Попробуйте обновить страницу." });
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => fetchAccess(false));
  }, [fetchAccess]);

  // 60-second countdown between 1st key and additional keys
  useEffect(() => {
    if (windowSecLeft <= 0) return;
    const t = setInterval(() => {
      setWindowSecLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [windowSecLeft]);

  const emitRemoteStatus = useCallback(async (code: AssistStatusCode) => {
    channelRef.current?.publishStatus(code);
    const current = assistSessionRef.current;
    if (!current) return;
    try {
      await pushAssistStatusApi(current, code);
    } catch {
      /* data channel already carried it */
    }
  }, []);

  const detachRemoteElm = useCallback(() => {
    if (!attachedRef.current) return;
    remoteObdRef.current?.detachRemoteElm();
    attachedRef.current = false;
    setRemoteAttached(false);
  }, []);

  const attachRemoteElm = useCallback(() => {
    const channel = channelRef.current;
    if (!channel || attachedRef.current) return;
    if (!remoteObdRef.current) remoteObdRef.current = new ObdBleSession();
    const elm = new RemoteElm327((command, timeoutMs) => channel.request(command, timeoutMs));
    remoteObdRef.current.attachRemoteElm(elm);
    attachedRef.current = true;
    setRemoteAttached(adapterOnlineRef.current);
  }, []);

  const dropRoom = useCallback(
    (msg: string | null) => {
      peerRef.current?.close();
      peerRef.current = null;
      channelRef.current = null;
      detachRemoteElm();
      clearAssistRoom("master", "mitsubishi");
      setAssistSession(null);
      setExpiresAt(null);
      setRoomState(null);
      setClientHere(false);
      setLinkState("idle");
      setRoomError(msg);
    },
    [detachRemoteElm],
  );

  // Bind WebRTC peer whenever assistSession changes
  const assistRoomId = assistSession?.roomId ?? "";
  useEffect(() => {
    if (!assistRoomId || !assistSessionRef.current) {
      peerRef.current?.close();
      peerRef.current = null;
      channelRef.current = null;
      detachRemoteElm();
      return;
    }
    const current = assistSessionRef.current;
    let cancelled = false;
    const peer = new AssistPeer(current, (state) => {
      if (cancelled) return;
      setLinkState(state);
      linkRef.current = state;
      if (state === "connected") {
        attachRemoteElm();
        setRemoteAttached(adapterOnlineRef.current);
      } else if (state === "reconnecting") {
        setRemoteAttached(false);
        channelRef.current?.failAll("Канал между устройствами переподключается");
      }
    });
    channelRef.current = new AssistElmChannel(peer, () => undefined);
    peerRef.current = peer;
    void peer.start().catch((err: unknown) => {
      if (cancelled) return;
      setRoomError(err instanceof Error ? err.message : "Не удалось открыть WebRTC канал");
    });

    return () => {
      cancelled = true;
      peerRef.current?.close();
      peerRef.current = null;
      channelRef.current = null;
      detachRemoteElm();
    };
  }, [assistRoomId, attachRemoteElm, detachRemoteElm]);

  // Poll room state
  useEffect(() => {
    if (!assistSession) return;
    let stop = false;
    const tick = async () => {
      try {
        const snapshot = await pollAssistRoom(assistSession, 0);
        if (stop) return;
        setRoomState(snapshot.state);
        setClientHere(snapshot.members.some((m) => m.role === "client"));
        adapterOnlineRef.current = snapshot.state.adapter === "online";
        if (linkRef.current === "connected") attachRemoteElm();
        setRemoteAttached(linkRef.current === "connected" && adapterOnlineRef.current);
        if (snapshot.expiresAt) {
          setExpiresAt(snapshot.expiresAt);
          saveAssistRoom("master", { session: assistSession, expiresAt: snapshot.expiresAt }, "mitsubishi");
          if (assistRemainingMs(snapshot.expiresAt) <= 0 || snapshot.closed) {
            dropRoom("Час комнаты истёк. Создайте новую и отправьте код клиенту.");
          }
        }
      } catch (err) {
        if (stop) return;
        const status = (err as { status?: number }).status;
        const message = err instanceof Error ? err.message : "Комната недоступна";
        if (status === 401 || status === 404) dropRoom(message);
        else setRoomError(message);
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 1500);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [assistSession, attachRemoteElm, dropRoom]);

  const handleCreateRoom = async () => {
    setRoomError(null);
    try {
      const created = await createAssistRoom("mitsubishi-keys");
      const expiry = Date.now() + ASSIST_ROOM_TTL_MS;
      saveAssistRoom("master", { session: created, expiresAt: expiry }, "mitsubishi");
      setExpiresAt(expiry);
      setAssistSession(created);
      setMode("remote");
    } catch (err) {
      setRoomError(err instanceof Error ? err.message : "Не удалось создать комнату");
    }
  };

  const handleCloseRoom = async () => {
    if (!assistSession) return;
    if (!window.confirm("Закрыть удалённую комнату? Код перестанет действовать.")) return;
    try {
      await leaveAssistRoom(assistSession);
    } catch {
      /* ignore */
    }
    dropRoom(null);
  };

  const appendLogs = (lines: string[]) => {
    if (!lines.length) return;
    const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setRawLogs((prev) => [...prev, ...lines.map((l) => `[${stamp}] ${l}`)].slice(-80));
  };

  const getActiveSession = (): ObdBleSession | null =>
    mode === "remote" ? (remoteAttached ? remoteObdRef.current : null) : phase !== "idle" ? session : null;
  const transportReady = mode === "remote" ? remoteAttached : phase !== "idle";

  let encodedPinPreview: string | null = null;
  let pinValid = false;
  try {
    encodedPinPreview = encodeMitsubishiKosPin(pin).match(/.{1,2}/g)!.join(" ");
    pinValid = true;
  } catch {
    encodedPinPreview = null;
    pinValid = false;
  }

  const handlePreflight = async () => {
    const activeSession = getActiveSession();
    if (!activeSession) return;
    setBusy(true);
    setWizardError(null);
    if (mode === "remote") void emitRemoteStatus("kos_sync");
    try {
      const rep = await runKosPreflightCheck(activeSession);
      setPreflight(rep);
      appendLogs(rep.rawLog);
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : "Ошибка предпроверки KOS");
    } finally {
      setBusy(false);
    }
  };

  const handleSecurityCheck = async () => {
    const activeSession = getActiveSession();
    if (!activeSession) return;
    setBusy(true);
    setWizardError(null);
    if (mode === "remote") void emitRemoteStatus("kos_existing_key");
    try {
      const res = await runKosSecurityInfoCheck(activeSession);
      setSecCheck(res);
      setLastStep(res);
      appendLogs(res.rawLog);
      if (mode === "remote") void emitRemoteStatus(res.ok ? "key_ok" : "key_fail");
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : "Ошибка проверки безопасности KOS");
      if (mode === "remote") void emitRemoteStatus("key_fail");
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterKey = async (kind: "first" | "additional") => {
    const activeSession = getActiveSession();
    if (!activeSession) return;
    setBusy(true);
    setWizardError(null);
    if (mode === "remote") void emitRemoteStatus(kind === "first" ? "kos_existing_key" : "key_step");
    try {
      const res = await registerKosKey(activeSession, kind, pin, secCode || undefined);
      setLastStep(res);
      appendLogs(res.rawLog);
      if (res.ok) {
        setRegisteredInRun((n) => (kind === "first" ? 1 : Math.min(KOS_MAX_KEYS, n + 1)));
        setWindowSecLeft(KOS_ADDITIONAL_KEY_WINDOW_SEC);
        if (mode === "remote") void emitRemoteStatus(kind === "first" ? "kos_new_key" : "key_ok");
      } else {
        if (res.status?.severity === "lockout") {
          setWrongPinCount((c) => c + 1);
        }
        if (mode === "remote") void emitRemoteStatus("key_fail");
      }
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : "Ошибка прописки ключа");
      if (mode === "remote") void emitRemoteStatus("key_fail");
    } finally {
      setBusy(false);
    }
  };

  const handleFinish = async () => {
    const activeSession = getActiveSession();
    if (!activeSession) return;
    setBusy(true);
    setWizardError(null);
    try {
      const res = await finishKosRegistration(activeSession);
      setLastStep(res);
      setWindowSecLeft(0);
      appendLogs(res.rawLog);
      if (mode === "remote") void emitRemoteStatus("kos_done");
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : "Ошибка завершения сессии KOS");
    } finally {
      setBusy(false);
    }
  };

  // --- Access gate UI ---
  if (access.kind === "loading") {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-5 text-sm text-gray-500">
        Проверка доступа по номеру телефона…
      </div>
    );
  }

  if (access.kind === "unauthenticated" || access.kind === "denied") {
    return (
      <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-5">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-gray-900">Прописка ключей Mitsubishi (KOS)</h2>
          <p className="text-sm text-gray-600">{access.error}</p>
          {access.kind === "denied" && access.phone && (
            <p className="text-xs text-gray-500">
              Текущий номер: <span className="font-mono font-semibold">{maskPhone(access.phone)}</span>
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {access.kind === "unauthenticated" && (
            <Link
              href="/tools/messenger"
              className="rounded-xl bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
            >
              Войти через Messenger
            </Link>
          )}
          <button
            type="button"
            onClick={() => void fetchAccess(true)}
            className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            Проверить доступ снова
          </button>
        </div>
        <div className="border-t border-gray-100 pt-3">
          <p className="text-xs text-gray-500">
            Если вы клиент и мастер дал вам код удалённой комнаты, авторизация по телефону не нужна:
          </p>
          <Link
            href="/tools/mitsubishi-diag/key-room"
            className="mt-1.5 inline-block text-xs font-semibold text-blue-700 underline hover:text-blue-900"
          >
            Войти в удалённую комнату по коду мастера →
          </Link>
        </div>
      </div>
    );
  }

  const roomJoinUrl =
    typeof window !== "undefined" && assistSession
      ? `${window.location.origin}/tools/mitsubishi-diag/key-room?code=${encodeURIComponent(assistSession.roomCode)}`
      : assistSession
        ? `/tools/mitsubishi-diag/key-room?code=${encodeURIComponent(assistSession.roomCode)}`
        : "";

  return (
    <div className="space-y-3">
      {/* Header & transport switcher */}
      <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-gray-900">Прописка ключей Mitsubishi KOS</h2>
            <p className="text-xs text-gray-500">
              Доступ открыт ({maskPhone(access.phone)}) · протокол MUT-III SE (KOS 773→774 + ЭБУ 7E0→7E8)
            </p>
          </div>
          <div className="flex rounded-xl border border-gray-200 bg-gray-50 p-1 text-xs">
            <button
              type="button"
              onClick={() => setMode("local")}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                mode === "local" ? "bg-gray-900 text-white" : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Локально
            </button>
            <button
              type="button"
              onClick={() => setMode("remote")}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                mode === "remote" ? "bg-gray-900 text-white" : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Удалённо (комната)
            </button>
          </div>
        </div>

        {/* Remote Room Desk */}
        {mode === "remote" && (
          <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
            {!assistSession ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs text-blue-950">
                  <div className="font-semibold">Удалённая прописка через комнату</div>
                  <p className="mt-0.5 text-blue-900/80">
                    Создайте комнату и передайте код или ссылку клиенту. Клиент подключит свой vLinker без авторизации,
                    а команды и PIN останутся только у вас.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCreateRoom()}
                  className="shrink-0 rounded-xl bg-gray-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-gray-800"
                >
                  Создать комнату
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] uppercase tracking-wide text-blue-700">Код комнаты для клиента</div>
                    <div className="font-mono text-2xl font-bold tracking-widest text-gray-900">
                      {assistSession.roomCode}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyText(assistSession.roomCode)) {
                          setCopiedKind("code");
                          setTimeout(() => setCopiedKind(null), 1800);
                        }
                      }}
                      className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-800"
                    >
                      {copiedKind === "code" ? "Скопировано" : "Копировать код"}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyText(roomJoinUrl)) {
                          setCopiedKind("link");
                          setTimeout(() => setCopiedKind(null), 1800);
                        }
                      }}
                      className="rounded-lg border border-blue-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-blue-800"
                    >
                      {copiedKind === "link" ? "Ссылка скопирована" : "Копировать ссылку"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCloseRoom()}
                      className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-700"
                    >
                      Закрыть
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5">
                    <AssistRoomClock expiresAt={expiresAt} />
                  </div>
                  <div className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5">
                    <div className="text-gray-500">Клиент</div>
                    <div className={`font-semibold ${clientHere ? "text-emerald-700" : "text-gray-500"}`}>
                      {clientHere ? "в комнате" : "ожидание…"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5">
                    <div className="text-gray-500">Зажигание / vLinker</div>
                    <div
                      className={`font-semibold ${
                        roomState?.adapter === "online" ? "text-emerald-700" : "text-amber-700"
                      }`}
                    >
                      {roomState?.ignition ? "IG-ON · " : ""}
                      {roomState?.adapter === "online" ? "онлайн" : "не подключён"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5">
                    <div className="text-gray-500">Канал ELM</div>
                    <div className={`font-semibold ${remoteAttached ? "text-emerald-700" : "text-gray-500"}`}>
                      {remoteAttached ? "готов к работе" : linkState === "connected" ? "ждём vLinker" : linkState}
                    </div>
                  </div>
                </div>
              </div>
            )}
            {roomError && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-700">
                {roomError}
              </p>
            )}
          </div>
        )}

        {mode === "local" && phase === "idle" && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Для локальной прописки подключите vLinker / ELM327 в шапке страницы выше — либо переключитесь на «Удалённо
            (комната)».
          </p>
        )}
      </div>

      {/* Important preconditions & collapsible full guide */}
      <div className="space-y-2.5 rounded-2xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-950">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold">Условия MUT-III SE и инструкция по прописке</div>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
          >
            {showGuide ? "Скрыть инструкцию" : "Пошаговая инструкция"}
          </button>
        </div>
        <ul className="list-disc space-y-1 pl-4">
          <li>
            Зажигание <b>IG-ON</b> (двигатель заглушен), селектор АКПП в <b>P</b>, АКБ ≥ <b>12.5 В</b>.
          </li>
          <li>
            Процедура <b>перезаписывает</b> список ключей (макс. {KOS_MAX_KEYS}): <b>1-м всегда прописывается рабочий
            ключ</b>, затем в течение 60 сек — каждый новый чистый/обнулённый ключ.
          </li>
          <li>
            <b>Осторожно с PIN:</b> серия неверных попыток ($8A/$8B) блокирует блок KOS на 16 минут!
          </li>
        </ul>

        {showGuide && (
          <div className="space-y-3 rounded-xl border border-amber-200/90 bg-white p-3.5 text-xs text-gray-800">
            <div>
              <div className="font-bold text-gray-900">1. Подготовка перед началом</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-gray-700">
                <li>
                  Подготовьте <b>все ключи</b>, которые должны работать с машиной (максимум 4): текущий рабочий + новый
                  чистый или обнулённый (virginized) ключ KOS нужной частоты (433 МГц / 315 МГц). Б/у ключ от другого
                  авто без обнуления блок отклонит кодом <code>$05</code>.
                </li>
                <li>
                  Включите зажигание <b>IG-ON</b> (кнопка START дважды без тормоза), двигатель не запускайте, селектор в{" "}
                  <b>P</b>, закройте двери. Напряжение АКБ — не ниже <b>12.5 В</b> (при просадке подключите зарядку).
                </li>
                <li>
                  В салоне держите <b>только один ключ</b> — тот, который прописывается на текущем шаге. Остальные ключи
                  уберите минимум на 1–2 метра от автомобиля.
                </li>
              </ul>
            </div>

            <div>
              <div className="font-bold text-gray-900">2. Локальный или удалённый режим</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-gray-700">
                <li>
                  <b>Локально:</b> подключите vLinker / ELM327 к OBD-II и соедините его в шапке страницы.
                </li>
                <li>
                  <b>Удалённо (комната):</b> переключитесь на «Удалённо (комната)» → нажмите «Создать комнату» →
                  передайте клиенту код или ссылку. Клиент открывает ссылку без входа по телефону, подтверждает IG-ON и
                  подключает свой vLinker. Когда статус «Канал ELM: готов к работе», вы управляете всеми шагами со
                  своего экрана, а клиент видит только подсказки.
                </li>
              </ul>
            </div>

            <div>
              <div className="font-bold text-gray-900">3. Порядок выполнения шагов (как в MUT-III SE)</div>
              <ol className="mt-1 list-decimal space-y-1.5 pl-4 text-gray-700">
                <li>
                  <b>Шаг 1 · Предпроверка KOS:</b> нажмите «Проверить KOS». Убедитесь, что АКБ ≥ 12.5 В, прочитан VIN и
                  текущее количество ключей.
                </li>
                <li>
                  <b>Шаг 2 · PIN-код (4 HEX):</b> введите PIN автомобиля (для большинства Outlander III / Pajero Sport
                  III / ASX / Eclipse Cross заводской PIN — <code>8A42</code>, на части L200/MPS3 — <code>0146</code>).
                  Поле Security Code оставьте пустым (<code>000000</code>), оно нужно только при утере всех ключей или
                  замене блока KOS.
                </li>
                <li>
                  <b>Шаг 3 · Проверка рабочего ключа + СКЦ:</b> приложите <b>рабочий ключ</b> логотипом вплотную к
                  кнопке START (или вставьте в слот KEY SLOT в подлокотнике/бардачке, если он есть) и нажмите «3.
                  Проверка рабочего ключа + СКЦ». Блок KOS проверит ключ и синхронизирует код с ЭБУ двигателя.
                </li>
                <li>
                  <b>Шаг 4А · Прописать 1-й (рабочий) ключ:</b> не убирая рабочий ключ от кнопки START, нажмите «4А.
                  Прописать 1-й (рабочий) ключ». При успехе запустится <b>таймер 60 секунд</b>.
                </li>
                <li>
                  <b>Шаг 4Б · Прописать следующий ключ (2-й рабочий или новый):</b> уберите предыдущий ключ из салона
                  (на 1–2 м), сразу приложите <b>следующий ключ</b> логотипом вплотную к кнопке START и в течение 60
                  секунд нажмите «4Б. Прописать следующий ключ». Если у вас 2 рабочих ключа и 1 новый — на 4А пишете
                  1-й рабочий, на 4Б сначала 2-й рабочий, затем на этом же шаге 4Б — 3-й новый (всего до 4 ключей).
                </li>
                <li>
                  <b>Важно про родной ключ:</b> если случайно забыть прописать один из родных рабочих ключей, он
                  временно отвяжется, но <b>обнулять его не нужно</b> — достаточно повторить процедуру и снова добавить
                  его на шаге 4Б (он привяжется обратно, т.к. в нём уже записан SKC именно этого блока KOS).
                </li>
                <li>
                  <b>Шаг 5 · Завершение и проверка:</b> нажмите «5. Завершить и проверить» — убедитесь, что счётчик
                  ключей увеличился (например, стало 2 / 4). Выключите зажигание, подождите 5–10 секунд, затем проверьте
                  кнопки ЦЗ (открыть/закрыть) и запуск двигателя <b>каждым</b> ключом по отдельности.
                </li>
              </ol>
            </div>

            <div>
              <div className="font-bold text-gray-900">4. Частые коды ответов блока KOS</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-gray-700">
                <li>
                  <code>$00</code> — ключ не виден антенной: прижмите логотип ключа прямо к кнопке START (если села
                  батарейка — транспондер всё равно читается вплотную) и уберите второй ключ из салона.
                </li>
                <li>
                  <code>$05</code> — б/у ключ от другого авто: нужен новый чистый или обнулённый ключ.
                </li>
                <li>
                  <code>$8A / $8B</code> — неверный PIN: <b>не перебирайте наугад</b>. После серии ошибок блок
                  заблокируется на 16 минут (снять блокировку можно только выждав 16 минут с включённым IG-ON).
                </li>
                <li>
                  <code>$8C–$8F</code> — блок требует 6-значный Security Code (обычно после замены KOS или при утере
                  всех ключей).
                </li>
              </ul>
            </div>
          </div>
        )}
      </div>

      {/* Step 1: Pre-flight */}
      <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-bold text-gray-900">Шаг 1. Предпроверка KOS и АКБ</div>
            <div className="text-xs text-gray-500">Чтение напряжения (ATRV), VIN (1A 90), числа ключей (21 61) и сессии 10 92.</div>
          </div>
          <button
            type="button"
            disabled={busy || !transportReady}
            onClick={() => void handlePreflight()}
            className="rounded-xl bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-40"
          >
            {busy ? "Выполняется…" : "Проверить KOS"}
          </button>
        </div>

        {preflight && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2">
                <div className="text-gray-500">АКБ</div>
                <div className={`font-semibold ${preflight.batteryLow ? "text-red-700" : "text-gray-900"}`}>
                  {preflight.batteryVolts !== null ? `${preflight.batteryVolts.toFixed(1)} В` : "—"}
                </div>
              </div>
              <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2">
                <div className="text-gray-500">Ключей в KOS</div>
                <div className="font-semibold text-gray-900">
                  {preflight.registeredKeyCount !== null ? `${preflight.registeredKeyCount} / ${KOS_MAX_KEYS}` : "—"}
                </div>
              </div>
              <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2 sm:col-span-2">
                <div className="text-gray-500">VIN в блоке KOS</div>
                <div className="font-mono font-semibold text-gray-900">{preflight.vin ?? "не прочитан"}</div>
              </div>
            </div>
            {preflight.warnings.map((w, i) => (
              <p key={i} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                {w}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Step 2: PIN code */}
      <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
        <div>
          <div className="text-sm font-bold text-gray-900">Шаг 2. PIN-код иммобилайзера (4 HEX)</div>
          <div className="text-xs text-gray-500">
            Кодируется по алгоритму MUT-III SE (MutDiag mode=1) перед отправкой в 31 2B / 31 2C.
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="w-full sm:w-44 text-xs text-gray-600">
            PIN-код (4 HEX)
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value.toUpperCase().replace(/[^0-9A-F]/g, "").slice(0, 4))}
              placeholder="8A42"
              maxLength={4}
              className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2 font-mono text-base font-bold tracking-widest uppercase text-gray-900"
            />
          </label>
          <div className="flex flex-wrap gap-1.5">
            {KOS_DEFAULT_PINS.map((preset) => (
              <button
                key={preset.pin}
                type="button"
                onClick={() => setPin(preset.pin)}
                title={preset.label}
                className={`rounded-lg border px-2.5 py-2 text-xs font-mono font-semibold ${
                  pin === preset.pin
                    ? "border-gray-900 bg-gray-900 text-white"
                    : "border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100"
                }`}
              >
                {preset.pin}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-gray-500">
            {pinValid ? (
              <>
                Кодированный PIN для KOS: <code className="font-mono font-semibold text-gray-800">{encodedPinPreview}</code>
              </>
            ) : (
              <span className="text-red-600">Введите ровно 4 HEX-символа (0–9, A–F).</span>
            )}
          </span>
          <button
            type="button"
            onClick={() => setShowSecCode((v) => !v)}
            className="text-xs font-medium text-gray-500 underline hover:text-gray-800"
          >
            {showSecCode ? "Скрыть Security Code" : "+ Security Code (если требуется)"}
          </button>
        </div>

        {showSecCode && (
          <label className="block text-xs text-gray-600">
            Security Code (6 HEX, по умолчанию 000000 — только для утери всех ключей / нового KOS)
            <input
              value={secCode}
              onChange={(e) => setSecCode(e.target.value.toUpperCase().replace(/[^0-9A-F]/g, "").slice(0, 6))}
              placeholder="000000"
              maxLength={6}
              className="mt-1 w-full max-w-xs rounded-xl border border-gray-300 px-3 py-2 font-mono text-sm uppercase text-gray-900"
            />
          </label>
        )}

        {wrongPinCount > 0 && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
            Внимание: зафиксирована ошибка PIN-кода ({wrongPinCount} раз). Не подбирайте PIN наугад — после серии
            неверных попыток блок KOS заблокируется на 16 минут!
          </div>
        )}
      </div>

      {/* Step 3 & 4 & 5: Execution buttons */}
      <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
        <div className="text-sm font-bold text-gray-900">Шаги 3–5. Проверка и прописка ключей</div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            disabled={busy || !transportReady}
            onClick={() => void handleSecurityCheck()}
            className="flex flex-col items-start rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-left transition hover:bg-gray-50 disabled:opacity-40"
          >
            <span className="text-xs font-bold text-gray-900">3. Проверка рабочего ключа + СКЦ</span>
            <span className="mt-0.5 text-[11px] text-gray-500">
              Рабочий ключ у кнопки START → 31 09 → 31 0A → ЭБУ 31 06
            </span>
          </button>

          <button
            type="button"
            disabled={busy || !transportReady || !pinValid}
            onClick={() => void handleRegisterKey("first")}
            className="flex flex-col items-start rounded-xl border border-gray-900 bg-gray-900 px-3.5 py-3 text-left text-white transition hover:bg-gray-800 disabled:opacity-40"
          >
            <span className="text-xs font-bold">4А. Прописать 1-й (рабочий) ключ</span>
            <span className="mt-0.5 text-[11px] text-gray-300">
              Команда 31 2B с PIN — запускает окно 60 сек для нового ключа
            </span>
          </button>

          <button
            type="button"
            disabled={busy || !transportReady || !pinValid}
            onClick={() => void handleRegisterKey("additional")}
            className="flex flex-col items-start rounded-xl border border-emerald-700 bg-emerald-700 px-3.5 py-3 text-left text-white transition hover:bg-emerald-800 disabled:opacity-40"
          >
            <span className="text-xs font-bold">
              4Б. Прописать следующий ключ #{Math.max(2, registeredInRun + 1)} (2-й рабочий или новый)
              {windowSecLeft > 0 ? ` · ${windowSecLeft}с` : ""}
            </span>
            <span className="mt-0.5 text-[11px] text-emerald-100">
              Команда 31 2C · уберите предыдущий ключ, поднесите следующий к кнопке START (до {KOS_MAX_KEYS} ключей)
            </span>
          </button>

          <button
            type="button"
            disabled={busy || !transportReady}
            onClick={() => void handleFinish()}
            className="flex flex-col items-start rounded-xl border border-gray-300 bg-gray-50 px-3.5 py-3 text-left transition hover:bg-gray-100 disabled:opacity-40"
          >
            <span className="text-xs font-bold text-gray-900">5. Завершить и проверить (21 61 + 10 81)</span>
            <span className="mt-0.5 text-[11px] text-gray-500">
              Читает итоговое число ключей и закрывает диагностическую сессию
            </span>
          </button>
        </div>

        {windowSecLeft > 0 && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-950">
            Окно добавления следующего ключа: осталось <span className="font-mono text-sm">{windowSecLeft}</span> сек.
            Поднесите новый ключ логотипом вплотную к кнопке START и нажмите «4Б. Прописать новый ключ».
          </div>
        )}

        {wizardError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{wizardError}</div>
        )}

        {lastStep && (
          <div
            className={`rounded-xl border px-3.5 py-3 text-xs ${
              lastStep.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                : lastStep.status?.severity === "lockout" || lastStep.status?.severity === "fatal"
                  ? "border-red-300 bg-red-50 text-red-950"
                  : "border-amber-200 bg-amber-50 text-amber-950"
            }`}
          >
            <div className="font-bold">
              {lastStep.ok ? "Выполнено" : lastStep.status?.titleRu ?? "Ошибка шага"}
            </div>
            <p className="mt-1">{lastStep.noteRu}</p>
            {secCheck?.engineSyncOk === true && lastStep.step === "security_check" && (
              <p className="mt-1 text-[11px] text-emerald-800">Синхронизация SKC с ЭБУ двигателя (7E0 31 06): OK</p>
            )}
          </div>
        )}

        {rawLogs.length > 0 && (
          <div className="border-t border-gray-100 pt-2">
            <button
              type="button"
              onClick={() => setShowLogs((v) => !v)}
              className="text-xs font-medium text-gray-500 underline hover:text-gray-800"
            >
              {showLogs ? "Скрыть журнал обмена" : `Показать журнал обмена (${rawLogs.length})`}
            </button>
            {showLogs && (
              <pre className="mt-2 max-h-48 overflow-auto rounded-xl bg-gray-950 p-3 font-mono text-[11px] text-gray-200">
                {rawLogs.join("\n")}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

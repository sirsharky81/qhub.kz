"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { formatBleFailure } from "@/lib/obd/ble-error";
import { ObdBleSession } from "@/lib/obd/obd-session";
import {
  joinAssistRoom,
  leaveAssistRoom,
  patchAssistClient,
  pollAssistRoom,
  type AssistSession,
} from "@/lib/subaru-assist/client";
import { assistElmResponse } from "@/lib/subaru-assist/elm-channel";
import { parseAssistFrame } from "@/lib/subaru-assist/protocol";
import { AssistPeer, type AssistLinkState } from "@/lib/subaru-assist/peer";
import { clearAssistRoom, loadAssistRoom, saveAssistRoom } from "@/lib/subaru-assist/persist";
import { ASSIST_ROOM_TTL_MS } from "@/lib/subaru-assist/room-clock";
import {
  assistStatusText,
  assistStatusTone,
  isAssistStatusCode,
  type AssistStatusCode,
} from "@/lib/subaru-assist/status";
import { AssistRoomClock } from "@/app/tools/subaru-coding/AssistRoomClock";

type Step = "code" | "ignition" | "adapter" | "live";

interface LogLine {
  at: number;
  code: AssistStatusCode;
}

export function MitsubishiKeyRoomClient() {
  const searchParams = useSearchParams();
  const initialCode = (searchParams.get("code") ?? "").toUpperCase().replace(/[^A-Z0-9-]/g, "");

  const [step, setStep] = useState<Step>("code");
  const [code, setCode] = useState(initialCode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<AssistSession | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [link, setLink] = useState<AssistLinkState>("idle");
  const [ignitionOn, setIgnitionOn] = useState(false);
  const peerRef = useRef<AssistPeer | null>(null);
  const obdRef = useRef<ObdBleSession | null>(null);
  const seen = useRef(new Set<string>());
  const sawDropRef = useRef(false);

  const pushCode = (status: AssistStatusCode, at = Date.now()) => {
    const key = `${status}:${at}`;
    if (seen.current.has(key)) return;
    seen.current.add(key);
    setLogs((prev) => [...prev, { at, code: status }].slice(-30));
  };

  const forgetRoom = (message: string | null) => {
    peerRef.current?.close();
    peerRef.current = null;
    void obdRef.current?.disconnect();
    obdRef.current = null;
    clearAssistRoom("client", "mitsubishi");
    setSession(null);
    setExpiresAt(null);
    setStep("code");
    setBusy(false);
    setError(message);
  };

  const startPeer = async (next: AssistSession, expiry: number) => {
    peerRef.current?.close();
    setSession(next);
    setExpiresAt(expiry);
    saveAssistRoom("client", { session: next, expiresAt: expiry }, "mitsubishi");
    const peer = new AssistPeer(next, (state) => {
      setLink(state);
      if (state === "reconnecting" && !sawDropRef.current) {
        sawDropRef.current = true;
        pushCode("link_lost");
      }
      if (state === "connected" && sawDropRef.current) {
        sawDropRef.current = false;
        pushCode("link_back");
      }
    });
    peer.onMessage((raw) => {
      const frame = parseAssistFrame(raw);
      if (!frame) return;
      if (frame.t === "status" && isAssistStatusCode(frame.code)) {
        pushCode(frame.code);
        return;
      }
      if (frame.t !== "elm") return;
      const elm = obdRef.current?.getElm();
      if (!elm) {
        peer.send(assistElmResponse(frame.id, false, undefined, "Адаптер не подключён"));
        return;
      }
      void elm
        .sendCommand(frame.command, frame.timeoutMs)
        .then((rawResponse) => peer.send(assistElmResponse(frame.id, true, rawResponse)))
        .catch((err: unknown) =>
          peer.send(
            assistElmResponse(frame.id, false, undefined, err instanceof Error ? err.message : "Ошибка адаптера"),
          ),
        );
    });
    peerRef.current = peer;
    await peer.start();
  };

  useEffect(() => {
    const stored = loadAssistRoom("client", "mitsubishi");
    if (stored) {
      void Promise.resolve()
        .then(() => startPeer(stored.session, stored.expiresAt))
        .then(() => {
          setIgnitionOn(true);
          setStep("adapter");
          setError("Комната восстановлена — подключите vLinker ещё раз. Зажигание не выключайте.");
        })
        .catch(() => {
          forgetRoom("Не удалось вернуться в комнату. Попросите новый код.");
        });
    }
    return () => {
      peerRef.current?.close();
      void obdRef.current?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session) return;
    const onShow = () => {
      if (document.visibilityState === "visible") peerRef.current?.ensureConnected();
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("pageshow", onShow);
    };
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let stop = false;
    const tick = async () => {
      try {
        const snapshot = await pollAssistRoom(session, 0);
        if (stop) return;
        if (snapshot.expiresAt) {
          setExpiresAt(snapshot.expiresAt);
          saveAssistRoom("client", { session, expiresAt: snapshot.expiresAt }, "mitsubishi");
          if (snapshot.closed || snapshot.expiresAt <= Date.now()) {
            forgetRoom("Час комнаты истёк.");
            return;
          }
        }
        if (snapshot.state.ignition) setIgnitionOn(true);
        for (const item of snapshot.state.statuses) {
          pushCode(item.code, item.at);
        }
      } catch (err) {
        if (stop) return;
        const message = err instanceof Error ? err.message : "";
        if (/истекл|закрыт|не найден/i.test(message)) forgetRoom("Комната закрыта. Попросите новый код.");
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 1200);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [session]);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const joined = await joinAssistRoom(code);
      await startPeer(joined, Date.now() + ASSIST_ROOM_TTL_MS);
      setStep("ignition");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось войти");
    } finally {
      setBusy(false);
    }
  };

  const confirmIgnition = async () => {
    if (!session) return;
    setBusy(true);
    try {
      await patchAssistClient(session, { ignition: true });
      setIgnitionOn(true);
      pushCode("ignition_on");
      setStep("adapter");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось подтвердить зажигание");
    } finally {
      setBusy(false);
    }
  };

  const connectAdapter = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const obd = obdRef.current ?? new ObdBleSession();
      obdRef.current = obd;
      await obd.connectAdapter();
      try {
        await obd.linkVehicle();
      } catch {
        /* KWP/UDS идёт напрямую через уже открытый адаптер */
      }
      await patchAssistClient(session, { adapter: "online" });
      pushCode("adapter_online");
      setStep("live");
    } catch (err) {
      setError(formatBleFailure(err));
    } finally {
      setBusy(false);
    }
  };

  const leaveRoom = async () => {
    if (!session) return;
    if (!window.confirm("Выйти из комнаты? vLinker отключится, код мастера перестанет действовать.")) return;
    setBusy(true);
    setError(null);
    try {
      await obdRef.current?.disconnect();
      obdRef.current = null;
      await patchAssistClient(session, { adapter: "offline" }).catch(() => undefined);
      await leaveAssistRoom(session);
      forgetRoom(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выйти из комнаты");
      setBusy(false);
    }
  };

  const disconnectAdapter = async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      await obdRef.current?.disconnect();
      obdRef.current = null;
      await patchAssistClient(session, { adapter: "offline" });
      setStep("adapter");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось отключить vLinker");
    } finally {
      setBusy(false);
    }
  };

  const latestStatus = logs.length > 0 ? logs[logs.length - 1] : null;

  return (
    <div className="mx-auto min-h-[100dvh] max-w-md space-y-3 p-4 pb-8">
      <header className="space-y-1">
        <div className="text-[11px] uppercase tracking-wider text-gray-500">QHub · Mitsubishi KOS</div>
        <h1 className="text-xl font-bold text-gray-900">Комната прописки ключей</h1>
        <p className="text-sm text-gray-600">
          Удалённая прописка ключа Mitsubishi KOS. На вашем экране только подсказки: что делать с зажиганием и ключом.
          PIN-код и команды остаются у мастера.
        </p>
      </header>

      {session && (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-xl border border-gray-200 bg-white px-3 py-2">
            <AssistRoomClock expiresAt={expiresAt} />
          </div>
          <div className="rounded-xl border border-gray-200 bg-white px-3 py-2">
            <div className="text-gray-500">Канал с мастером</div>
            <div className="font-semibold text-gray-900">
              {link === "connected" ? "есть" : link === "reconnecting" ? "восстанавливается" : "ожидание"}
            </div>
          </div>
        </div>
      )}

      {session && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void leaveRoom()}
          className="w-full rounded-xl border border-red-200 bg-white px-4 py-3 text-sm font-semibold text-red-700 disabled:opacity-40"
        >
          Выйти из комнаты
        </button>
      )}

      {step === "code" && (
        <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
          <div className="text-sm font-semibold text-gray-900">1. Введите код комнаты от мастера</div>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Например: AB12CD"
            maxLength={12}
            className="w-full rounded-xl border border-gray-300 px-3 py-3 text-center font-mono text-lg font-bold tracking-widest uppercase text-gray-900"
          />
          <button
            type="button"
            disabled={busy || code.trim().length < 4}
            onClick={() => void join()}
            className="w-full rounded-xl bg-gray-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? "Подключение…" : "Войти в комнату"}
          </button>
        </div>
      )}

      {step === "ignition" && (
        <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <div className="font-semibold">2. Подготовьте автомобиль Mitsubishi</div>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            <li>Включите зажигание <b>IG-ON</b> (двигатель НЕ заводить, АКПП в положении <b>P</b>).</li>
            <li>В салоне оставьте только <b>один рабочий</b> ключ; новый ключ пока держите в стороне (1–2 м).</li>
            <li>Закройте двери (или оставьте водительскую открытой по команде мастера), проверьте заряд АКБ.</li>
          </ul>
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirmIgnition()}
            className="w-full rounded-xl bg-gray-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? "Сохранение…" : "Зажигание IG-ON включено → далее"}
          </button>
        </div>
      )}

      {step === "adapter" && (
        <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
          <div className="text-sm font-semibold text-gray-900">3. Подключите адаптер vLinker / ELM327</div>
          <p className="text-xs text-gray-600">
            Вставьте vLinker MC+ / FD+ в разъём OBD-II и нажмите кнопку ниже.
            {ignitionOn ? " Зажигание подтверждено." : ""}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void connectAdapter()}
            className="w-full rounded-xl bg-gray-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? "Подключение vLinker…" : "Подключить vLinker"}
          </button>
        </div>
      )}

      {step === "live" && (
        <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-emerald-700">vLinker подключён</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void disconnectAdapter()}
              className="rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600"
            >
              Отключить vLinker
            </button>
          </div>

          {latestStatus && (
            <div
              className={`rounded-xl border px-3 py-3 text-sm font-semibold ${
                assistStatusTone(latestStatus.code) === "warn"
                  ? "border-amber-300 bg-amber-50 text-amber-950"
                  : assistStatusTone(latestStatus.code) === "ok"
                    ? "border-emerald-300 bg-emerald-50 text-emerald-950"
                    : "border-blue-200 bg-blue-50 text-blue-950"
              }`}
            >
              {assistStatusText(latestStatus.code)}
            </div>
          )}

          <div className="rounded-xl border border-gray-100 bg-gray-50 p-3 text-xs text-gray-700">
            <div className="font-semibold text-gray-900">Памятка для вас</div>
            <ul className="mt-1 list-disc space-y-1 pl-4">
              <li>Не выключайте зажигание и не вынимайте vLinker, пока мастер не напишет, что всё завершено.</li>
              <li>Ключ прикладывайте <b>логотипом вплотную к кнопке START</b> (или вставляйте в слот KEY SLOT).</li>
              <li>Когда меняете рабочий ключ на новый — уберите рабочий ключ из салона на 1–2 метра.</li>
            </ul>
          </div>

          {logs.length > 0 && (
            <div className="space-y-1.5 border-t border-gray-100 pt-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Ход работы</div>
              <ul className="max-h-56 space-y-1 overflow-y-auto text-xs">
                {[...logs].reverse().map((item, idx) => (
                  <li key={`${item.code}-${item.at}-${idx}`} className="flex items-start justify-between gap-2">
                    <span className="text-gray-700">{assistStatusText(item.code)}</span>
                    <span className="shrink-0 font-mono text-[10px] text-gray-400">
                      {new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
      )}

      <div className="pt-2 text-center">
        <Link href="/tools/mitsubishi-diag" className="text-xs text-gray-500 underline hover:text-gray-800">
          ← Mitsubishi Diagnostics
        </Link>
      </div>
    </div>
  );
}

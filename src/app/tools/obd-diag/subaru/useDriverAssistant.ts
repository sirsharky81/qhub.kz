"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ObdBleSession } from "@/lib/obd/obd-session";
import { readCurrentCvtTemperature } from "@/lib/obd/subaru-cvt-read";
import { metrics, parseCommand, type Metric } from "@/lib/subaru-voice/commands";
import { Observations, watchLabel } from "@/lib/subaru-voice/observations";

export const ObservationsContext = createContext<Observations | null>(null);
export const useObservations = () => useContext(ObservationsContext);

interface Options {
  session: ObdBleSession;
  reserved: boolean;
  poll: boolean;
  pollingNow: () => boolean;
  showLive: (fullScreen: boolean) => void;
}

const help = "Спросите «Температура двигателя», «Какие ошибки?» или «Что значит P0301?». " +
  "Можно сказать «Открой большой экран», «Предупреди, когда масло достигнет 90 градусов» или «Отключи оповещения».";

export function useDriverAssistant(options: Options) {
  const [notice, setNotice] = useState<{ watchLabel: string | null; alertText: string | null; resetId: number }>({
    watchLabel: null, alertText: null, resetId: 0,
  });
  const [data] = useState(() => new Observations((label, alert, generation) =>
    setNotice({ watchLabel: label, alertText: alert, resetId: generation })));
  const [reading, setReading] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!options.poll && data.watchPid) data.setWatch(null);
  }, [data, options.poll]);

  function ask(input: string, signal: AbortSignal) {
    return handleDriverRequest(options, data, inFlight, setReading, input, signal);
  }

  return { data, reading, panel: { ask, ...notice, stopWatch: () => data.setWatch(null) } };
}

export async function handleDriverRequest(
  { session, reserved, poll, pollingNow, showLive }: Options,
  data: Observations,
  inFlight: { current: boolean },
  setReading: (active: boolean) => void,
  input: string,
  signal: AbortSignal,
) {

  async function read(requested: Metric[]) {
    const missing = requested.filter((metric) => !data.describe(metric));
    const pids = new Set<string>();
    for (const metric of missing) {
      const pid = metrics[metric].pid;
      if (pid) pids.add(pid);
    }
    const wantsCvt = missing.includes("cvt");
    const locked = reserved || poll || pollingNow() || inFlight.current || session.getElm()?.isMonitoring;
    const generation = data.generation;
    const cancelled = () => signal.aborted || generation !== data.generation || session.phase !== "vehicle";
    // Only a one-shot read may acquire an idle link. During a scan, CAN capture or
    // either of the Live loops use their data, never change the active profile.
    if (!locked && !cancelled() && (pids.size || wantsCvt)) {
      inFlight.current = true;
      setReading(true);
      try {
        if (pids.size) {
          const live = await session.readLivePids(pids, true);
          if (!cancelled()) data.live(live, false);
        }
        if (wantsCvt && !cancelled()) {
          const temp = await readCurrentCvtTemperature(session, cancelled);
          if (temp !== null && !cancelled()) data.cvt(temp);
        }
      } catch {
        // Preserve any successful partial readings. Never report a failed read as zero.
      } finally {
        inFlight.current = false;
        setReading(false);
      }
    }
    if (signal.aborted || generation !== data.generation) return "Запрос отменён.";
    const lines = requested.map((metric) => {
      const value = data.describe(metric);
      if (value) return value;
      const label = metrics[metric].label;
      if (session.phase === "idle") return `${label}: подключите vLinker.`;
      if (!metrics[metric].pid && metric !== "cvt") return `${label}: нет свежих данных. Выберите параметр в Data Monitor нужного блока.`;
      if (session.phase !== "vehicle") return `${label}: нет связи с ЭБУ.`;
      if (locked) return `${label}: нет свежих данных. Адаптер занят, опрос не прерываю.`;
      return `${label}: не удалось получить показания.`;
    });
    return lines.join(" ");
  }

  if (signal.aborted) return { answer: "Запрос отменён." };
  const cmd = parseCommand(input);
  const result = (answer: string) => ({ answer });
  const explain = (answer: string, codes: string[]) => ({
    answer,
    cloud: { question: input.trim(), codes: [...new Set(codes.filter((s) => /^[PCBU][0-3][0-9A-F]{3}$/.test(s)))].slice(0, 8) },
  });
  switch (cmd.kind) {
    case "help": return result(help);
    case "message": return result(cmd.answer);
    case "blocked": return result("Помощник не управляет механизмами и не изменяет настройки или ошибки автомобиля.");
    case "report": return result(data.summary());
    case "code": return explain(data.explain(cmd.code), [cmd.code]);
    case "explain": {
      const codes = data.report?.faults.map((f) => f.code) ?? [];
      return explain(codes.length ? `${data.summary()} ${data.explain(codes[0])}` : data.summary(), codes);
    }
    case "unknown": return explain(`Не нашёл такой команды. ${help}`, []);
    case "read": return result(await read(cmd.metrics));
    case "stop":
      data.setWatch(null);
      return result("Оповещения отключены.");
    case "screen":
    case "watch": {
      if (reserved || inFlight.current || session.getElm()?.isMonitoring || (!poll && pollingNow())) {
        return result("Адаптер занят. Текущий режим не меняю.");
      }
      if (session.phase !== "vehicle") return result("Сначала подключите vLinker и автомобиль.");
      if (cmd.kind === "screen") {
        showLive(true);
        return result("Открываю большой экран OBD-II.");
      }
      const metric = cmd.watch.metric;
      if (!data.describe(metric)) {
        const answer = await read([metric]);
        if (signal.aborted || !data.describe(metric)) return result(`${answer} Оповещение не установлено.`);
      }
      data.setWatch(cmd.watch);
      showLive(false);
      return result(`Одно оповещение: ${watchLabel(cmd.watch)}. Оставьте страницу и OBD-II Live открытыми.`);
    }
  }
}

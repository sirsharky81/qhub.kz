import { afterEach, describe, expect, it, vi } from "vitest";
import { handleDriverRequest } from "@/app/tools/obd-diag/subaru/useDriverAssistant";
import type { Elm327Client } from "../obd/elm327";
import { ObdBleSession, type ModuleDtcReport } from "../obd/obd-session";
import { LIVE_PIDS } from "../obd/obd2";
import { readCurrentCvtTemperature } from "../obd/subaru-cvt-read";
import { parseCommand } from "./commands";
import { Observations } from "./observations";

describe("Russian driver commands", () => {
  it.each([
    ["Температура двигателя?", ["coolant"]],
    ["Сколько градусов в вариаторе?", ["cvt"]],
    ["Температура масла в коробке", ["cvt"]],
    ["Покажи обороты и температуру масла", ["rpm", "oil"]],
    ["Какое напряжение?", ["volts"]],
    ["Закрыты ли окна?", ["windows"]],
    ["Включён ли подогрев сидений?", ["seats"]],
    ["Какая температура в салоне?", ["cabin"]],
    ["Какое давление в шинах?", ["tires"]],
  ])("%s", (query, names) => {
    expect(parseCommand(query)).toEqual({ kind: "read", metrics: names });
  });

  it("separates local commands from questions", () => {
    expect(parseCommand("Большой экран")).toEqual({ kind: "screen" });
    expect(parseCommand("Какие ошибки?")).toEqual({ kind: "report" });
    expect(parseCommand("Объясни код Р 0301")).toEqual({ kind: "code", code: "P0301" });
    expect(parseCommand("Что общего у этих ошибок?")).toEqual({ kind: "explain" });
    expect(parseCommand("Отключи оповещения")).toEqual({ kind: "stop" });
    expect(parseCommand("Как дела у машины?").kind).toBe("unknown");
  });

  it.each(["Удали ошибки", "Сбрось P0301", "Выключи подогрев", "Открой окно",
    "Закрой стёкла", "Установи климат на 22", "Запусти двигатель", "Отправь команду CAN"])(
    "blocks %s", (query) => expect(parseCommand(query).kind).toBe("blocked"),
  );
  it.each(["Не включай оповещения", "Не открывай большой экран", "Предупреди, когда температура 80",
    "Предупреди, когда масло 80 или 90", "Предупреди, когда масло 80,5", "Предупреди, когда масло -20",
    "Предупреди, когда масло и антифриз 90", "Предупреди, когда масло 200", "Сколько градусов?"])(
    "clarifies %s", (query) => expect(parseCommand(query).kind).toBe("message"),
  );
  it("uses explicit °C thresholds", () => {
    expect(parseCommand("Предупреди, когда охлаждающая жидкость достигнет 80 градусов")).toEqual({
      kind: "watch", watch: { metric: "coolant", threshold: 80, below: false },
    });
    expect(parseCommand("Сообщи когда температура масла ниже восьмидесяти").kind).toBe("message");
    expect(parseCommand("Напомни, если масло ниже девяносто пять")).toEqual({
      kind: "watch", watch: { metric: "oil", threshold: 95, below: true },
    });
  });
});

const reading = (value: number | null, measuredAt: number) => ({
  def: LIVE_PIDS.find((def) => def.pid === "0105")!, value, measuredAt, raw: "",
});

describe("request arbitration", () => {
  function setup() {
    const data = new Observations(vi.fn());
    const session = new ObdBleSession();
    const obdMode = vi.fn().mockResolvedValue("41 05 7D");
    session.attachRemoteElm({ obdMode } as unknown as Elm327Client);
    const uds = vi.spyOn(session, "sendUds");
    const options = { session, reserved: false, poll: false, pollingNow: () => false, showLive: vi.fn() };
    const controller = new AbortController();
    const lock = { current: false };
    const ask = (text: string) => handleDriverRequest(options, data, lock, vi.fn(), text, controller.signal);
    return { ask, data, controller, options, obdMode, uds };
  }

  it("answers from a live snapshot while the link is reserved", async () => {
    const { data, ask, options, obdMode, uds } = setup();
    data.live([reading(87, Date.now())], true);
    options.reserved = true;
    expect((await ask("Температура двигателя")).answer).toContain("87 °C");
    expect((await ask("Температура вариатора")).answer).toContain("занят");
    await ask("Открой большой экран");
    expect(options.showLive).not.toHaveBeenCalled();
    expect(obdMode).not.toHaveBeenCalled();
    expect(uds).not.toHaveBeenCalled();
  });

  it("keeps cloud requests optional and never writes to the car", async () => {
    const { ask, obdMode, uds } = setup();
    for (const command of ["Сбрось ошибки", "Включи подогрев", "Закрой окно", "Какие ошибки?"]) {
      expect(await ask(command)).not.toHaveProperty("cloud");
    }
    expect(await ask("Что значит P0301?")).toMatchObject({
      cloud: { question: "Что значит P0301?", codes: ["P0301"] },
    });
    expect(obdMode).not.toHaveBeenCalled();
    expect(uds).not.toHaveBeenCalled();
  });

  it("does not arm a cancelled alert, race an outstanding read, or reuse its data", async () => {
    const { data, ask, options, controller, obdMode } = setup();
    const request = ask("Предупреди когда антифриз достигнет 88 градусов");
    expect((await ask("Температура двигателя")).answer).toContain("занят");
    controller.abort();
    await request;
    expect(obdMode).toHaveBeenCalledOnce();
    expect(data.describe("coolant")).toBeNull();
    expect(data.watchPid).toBeNull();
    expect(options.showLive).not.toHaveBeenCalled();
  });
});

describe("observation lifetime", () => {
  afterEach(() => vi.useRealTimers());
  it("does not refresh cached values or trigger on a single or hidden sample", () => {
    vi.useFakeTimers();
    const changes = vi.fn();
    const data = new Observations(changes);
    data.setWatch({ metric: "coolant", threshold: 80, below: false });
    expect(data.watchPid).toBe("0105");
    const sample = reading(81, Date.now());
    data.live([sample], true);
    data.live([sample], true);
    expect(data.describe("coolant")).toContain("81 °C");
    vi.advanceTimersByTime(13000);
    data.live([sample], true);
    expect(data.describe("coolant")).toBeNull();
    data.live([reading(82, Date.now())], false);
    data.live([reading(83, Date.now())], true);
    expect(changes).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(50);
    data.live([reading(84, Date.now())], true);
    expect(changes).toHaveBeenLastCalledWith(null, expect.stringContaining("84 °C"), 0);
    expect(data.watchPid).toBeNull();
    data.live([reading(null, Date.now())], true);
    expect(data.describe("coolant")).toBeNull();
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("does not infer other windows or a clean scan from a partial report", () => {
    const data = new Observations(vi.fn());
    const signal = { id: "pw-pos-status", nameEn: "", unit: "" };
    data.monitor("PWD", signal, "Закрыто");
    expect(data.describe("windows")).toContain("водитель: Закрыто");
    expect(data.describe("windows")).toContain("пассажир: нет свежих данных");
    data.scanned([{ dtcReadStatus: "ok", title: "TCM", dtcReadService: 3,
      dtcs: [{ code: "P0841", description: "Давление" }] } as ModuleDtcReport], 4);
    expect(data.summary()).toContain("1 из 4");
    expect(data.summary()).toContain("Только сохранённые OBD: 1");
    expect(data.explain("P0841")).toContain("TCM: Давление");
    data.reset();
    expect(data.summary()).toContain("Нет отчёта");
    expect(data.describe("windows")).toBeNull();
    expect(data.generation).toBe(1);
  });

  it("does not start a full live sweep for an unavailable voice PID", async () => {
    const session = new ObdBleSession();
    const obdMode = vi.fn().mockResolvedValue("41 05 7D");
    session.attachRemoteElm({ obdMode } as unknown as Elm327Client);
    expect(await session.readLivePids(new Set(["015C"]), true)).toEqual([]);
    expect(obdMode).not.toHaveBeenCalled();
    const [value] = await session.readLivePids(new Set(["0105"]), true);
    expect(value.value).toBe(85);
    expect(value.measuredAt).toBeTypeOf("number");
    expect(obdMode).toHaveBeenCalledTimes(1);
  });

  it("rejects a different DID, reads only CVTF and respects cancellation", async () => {
    const sendUds = vi.fn()
      .mockResolvedValueOnce({ parsed: { kind: "positive", payload: [0x10, 0x3d, 0x77] } })
      .mockResolvedValueOnce({ parsed: { kind: "positive", payload: [0x10, 0xd2, 0x55] } });
    expect(await readCurrentCvtTemperature({ sendUds }, () => true)).toBeNull();
    expect(await readCurrentCvtTemperature({ sendUds }, () => false)).toBe(35);
    expect(sendUds.mock.calls.map((call) => call[3])).toEqual(["22 10 D2", "22 10 D2"]);
  });
});

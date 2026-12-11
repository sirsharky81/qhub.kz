// This is the entire command vocabulary. Cloud text is never parsed as a command.
export const metrics = {
  coolant: { label: "Охлаждающая жидкость", pid: "0105", match: /антифриз|охлаждающ|температур[а-я]* (?:двигател|мотор)|градус[а-я]* (?:в |у )?(?:двигател|мотор)|(?:^| )ож(?: |$)/ },
  oil: { label: "Масло двигателя", pid: "015C", match: /масл[а-я]*/ },
  cvt: { label: "Жидкость вариатора", pid: null, match: /вариатор|коробк|трансмисси|cvt|свт/ },
  rpm: { label: "Обороты", pid: "010C", match: /оборот|rpm/ },
  speed: { label: "Скорость", pid: "010D", match: /скорост/ },
  volts: { label: "Напряжение ЭБУ", pid: "0142", match: /напряжени|вольт/ },
  outside: { label: "Снаружи", pid: "0146", match: /за бортом|снаружи|на улице/ },
  boost: { label: "Расчётный наддув", pid: "01BOOST", match: /наддув|буст|boost/ },
  tires: { label: "Давление в шинах", pid: null, match: /(?:^| )(?:шин[а-я]*|колес[а-я]*|tpms)/ },
  cabin: { label: "Температура в салоне", pid: null, match: /в салоне|температур[а-я]* салон/ },
  climate: { label: "Уставка климата", pid: null, match: /климат|выставлен|установлен[а-я]* температур/ },
  seats: { label: "Подогрев сидений", pid: null, match: /подогрев|обогрев сиден/ },
  windows: { label: "Стёкла", pid: null, match: /(?:^| )(?:окн[а-я]*|окон|стекл[а-я]*)/ },
} as const;

export type Metric = keyof typeof metrics;
export const metricNames = Object.keys(metrics) as Metric[];
export type Watch = { metric: "oil" | "coolant"; threshold: number; below: boolean };
export type VoiceCommand =
  | { kind: "help" | "unknown" | "blocked" | "stop" | "report" | "explain" }
  | { kind: "screen" }
  | { kind: "message"; answer: string }
  | { kind: "code"; code: string }
  | { kind: "read"; metrics: Metric[] }
  | { kind: "watch"; watch: Watch };

const numbers: Record<string, number> = {
  десять: 10, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60,
  семьдесят: 70, восемьдесят: 80, девяносто: 90, сто: 100, один: 1, два: 2,
  три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
};

function temperature(text: string) {
  if (/[+-]\s*\d|\d[.,]\d|минус|фаренгейт|°\s*f|(?:^| )или |(?:^| )от /.test(text)) return null;
  const digits = text.match(/\d+/g);
  const words = text.split(" ").filter((w) => Object.hasOwn(numbers, w)).map((w) => numbers[w]);
  if (digits) return digits.length === 1 && !words.length ? Number(digits[0]) : null;
  if (words.length === 1) return words[0];
  if (words.length === 2 && words[0] >= 20 &&
      (words[1] < 10 || (words[0] === 100 && words[1] >= 10))) return words[0] + words[1];
  return null;
}

export function parseCommand(input: string): VoiceCommand {
  const text = input.toLowerCase().replace(/ё/g, "е").replace(/(\d),(\d)/g, "$1.$2")
    .replace(/[!?;,:«»]/g, " ").replace(/\.+$/, "").trim().replace(/\s+/g, " ");
  if (!text || /^(?:помощь|команды|что ты умеешь|помоги|help)$/.test(text)) return { kind: "help" };
  if (/(?:^| )(?:не|нет|кроме|без|никогда)(?: |$)/.test(text)) {
    return { kind: "message", answer: "Ничего не меняю. Скажите одну команду без отрицания." };
  }
  if (/^(?:отключи|выключи|отмени|убери|останови) (?:все )?(?:оповещени[ея]|уведомлени[ея]|предупреждени[ея]|напоминани[ея])$/.test(text)) return { kind: "stop" };
  if (/^(?:(?:открой|покажи|включи) )?(?:большой экран|экран на весь дисплей)$/.test(text)) return { kind: "screen" };
  if (/(?:^| )(?:сотри|стереть|удал|очист|сбро|обнул|откр(?:ой|ыть)|закр(?:ой|ыть)|подними|опусти|поставь|установи |сделай|измени|включи(?:ть)? |выключи(?:ть)? |отключи|запусти|заведи|заглуши|отправь|запиши|закодир|активиру|сотрем|прогрей|clear |reset |write )|(?:can|uds|elm)\b/.test(text)) {
    return { kind: "blocked" };
  }
  const found = metricNames.filter((name) => metrics[name].match.test(text))
    .sort((a, b) => text.search(metrics[a].match) - text.search(metrics[b].match));
  if (found.includes("cvt") && !/масл[а-я]* (?:двигател|мотор)|моторн[а-я]* масл/.test(text)) {
    // «Масло в коробке» is not engine oil PID 015C.
    if (found.includes("oil")) found.splice(found.indexOf("oil"), 1);
  }
  if (/предупреди|сообщи|напомни|скажи когда|уведоми|оповести/.test(text)) {
    const metric = found[0];
    const threshold = temperature(text);
    const below = /ниже|меньше|остын|упад/.test(text);
    if (found.length !== 1 || (metric !== "coolant" && metric !== "oil") ||
      threshold == null || threshold < 10 || threshold > 140 ||
      (below && /выше|больше|нагре/.test(text))) {
      return { kind: "message", answer: "Назовите один порог от 10 до 140 °C. Например: «Предупреди, когда температура масла достигнет 90 градусов»." };
    }
    return { kind: "watch", watch: { metric, threshold, below } };
  }
  const codes = text.toUpperCase().match(/(?:^|\s)[PCBUРСВП]\s*[0-3][0-9A-F]{3}(?=\s|$)/g);
  if (codes?.length === 1) {
    const code = codes[0].replace(/\s/g, "").replace(/^[РП]/, "P").replace(/^С/, "C").replace(/^В/, "B");
    return { kind: "code", code };
  }
  if (/объясни|что знач|расшифруй|что общего|почему|причин|связаны|что делать/.test(text)) return { kind: "explain" };
  if (/ошиб|неисправност|dtc|коды|отчет/.test(text)) return { kind: "report" };
  if (/давлени[а-я]* масла|скорост[а-я]* вентилятор|стеклоомыв|стеклоочист|уров[а-я]* масла/.test(text)) return { kind: "unknown" };
  if (found.length) return { kind: "read", metrics: found };
  if (/температур|градус/.test(text)) return { kind: "message", answer: "Температура двигателя, масла или вариатора?" };
  return { kind: "unknown" };
}

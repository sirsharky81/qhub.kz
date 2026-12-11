import { describeDtcCode } from "../obd/dtc-descriptions";
import type { LivePidReading, ModuleDtcReport } from "../obd/obd-session";
import { formatPidValue } from "../obd/obd2";
import type { Ssm4SignalDef } from "../obd/subaru-ssm4-catalog";
import { metricNames, metrics, type Metric, type Watch } from "./commands";

interface Sample {
  at: number;
  text: string;
  source: string;
}
type Fault = { code: string; description: string; block: string };
type Report = { at: number; scope: string; faults: Fault[] };

const signalMetric: Record<string, Metric> = {
  "eng-uds-coolant": "coolant", "eng-coolant-ssm": "coolant", "eng-coolant-obd": "coolant",
  "eng-uds-rpm": "rpm", "eng-rpm-obd": "rpm", "eng-rpm-ssm": "rpm",
  "eng-uds-veh-speed": "speed", "eng-speed-obd": "speed", "eng-speed-ssm": "speed",
  "eng-uds-oil-temp": "oil", "eng-oil-obd": "oil", "eng-uds-cm-volts": "volts",
  "tcm-cvt-temp-10d2": "cvt", "ac-ambient-temp": "outside", "ac-in-car-temp": "cabin",
};
const windowLabels: Record<string, string> = {
  PWD: "водитель", PWP: "пассажир", PWRR: "сзади справа", PWRL: "сзади слева",
};
const tpmsSlots = ["fl", "fr", "rr", "rl"];
const groupLabels = {
  windows: Object.values(windowLabels),
  tires: tpmsSlots.map((_, i) => `датчик ${i + 1}`),
  seats: ["водитель", "пассажир"],
  climate: ["водитель", "пассажир"],
};
const time = (at: number) => new Date(at).toLocaleTimeString("ru-RU", { hour12: false });
const ttl = (metric: Metric) => metric === "rpm" || metric === "speed" || metric === "boost" ? 3000 : 12000;

export function watchLabel(watch: Watch) {
  return `${metrics[watch.metric].label} ${watch.below ? "≤" : "≥"} ${watch.threshold} °C`;
}

/** Per connection. Stores decoded, allowlisted data only; no transport or write API. */
export class Observations {
  private samples = new Map<string, Sample>();
  report: Report | null = null;
  private watch: Watch | null = null;
  private hitAt = 0;
  generation = 0;

  constructor(private readonly onChange: (label: string | null, alert: string | null, generation: number) => void) {}

  invalidateReport() {
    this.report = null;
  }

  reset() {
    this.generation++;
    this.samples.clear();
    this.report = null;
    this.setWatch(null);
  }

  setWatch(watch: Watch | null) {
    this.watch = watch;
    this.hitAt = 0;
    this.onChange(watch && watchLabel(watch), null, this.generation);
  }

  get watchPid() {
    return this.watch && metrics[this.watch.metric].pid;
  }

  live(readings: readonly LivePidReading[], visible: boolean) {
    for (const { def, value, measuredAt } of readings) {
      const metric = metricNames.find((name) => metrics[name].pid === def.pid);
      if (!metric) continue;
      if (value == null || !Number.isFinite(value) || !measuredAt) {
        this.samples.delete(metric);
        if (this.watch?.metric === metric) this.hitAt = 0;
        continue;
      }
      const text = `${formatPidValue(value, def.digits)} ${def.unit}`;
      this.samples.set(metric, { text, at: measuredAt, source: "OBD-II" });
      if (this.watch?.metric !== metric) continue;
      const { threshold, below } = this.watch;
      const age = Date.now() - measuredAt;
      if (!visible || age < 0 || age > ttl(metric) || (below ? value > threshold : value < threshold)) {
        this.hitAt = 0;
      } else if (this.hitAt && measuredAt > this.hitAt && measuredAt - this.hitAt <= ttl(metric)) {
        this.watch = null;
        this.onChange(null, `${metrics[metric].label}: ${text}. Порог ${threshold} °C достигнут.`, this.generation);
      } else {
        this.hitAt = measuredAt;
      }
    }
  }

  cvt(value: number) {
    this.samples.set("cvt", { at: Date.now(), text: `${value} °C`, source: "TCM" });
  }

  monitor(block: string, signal: Pick<Ssm4SignalDef, "id" | "nameEn" | "unit">, text: string | null) {
    const id = signal.id;
    let key: string | undefined = signalMetric[id];
    if (id === "pw-pos-status" && windowLabels[block]) key = `windows:${windowLabels[block]}`;
    if (id === "vs-heat-drv" || id === "vs-heat-pas") key = `seats:${id.endsWith("drv") ? "водитель" : "пассажир"}`;
    const slot = tpmsSlots.findIndex((s) => id === `tpm-${s}-pressure`);
    if (slot >= 0) key = `tires:${groupLabels.tires[slot]}`;
    if (block === "AC" && /Heater Control Panel Setting Value/i.test(signal.nameEn)) {
      if (/driver/i.test(signal.nameEn)) key = "climate:водитель";
      if (/passenger/i.test(signal.nameEn)) key = "climate:пассажир";
    }
    if (!key) return;
    if (!text || text === "—") {
      this.samples.delete(key);
      return;
    }
    const unit = signal.unit || (key.startsWith("climate:") ? "(шкала не подтверждена)" : "");
    this.samples.set(key, { text: `${text} ${unit}`.trim(), at: Date.now(), source: `SSM ${block}` });
  }

  describe(metric: Metric) {
    const labels = groupLabels[metric as keyof typeof groupLabels] ?? [""];
    let received = false;
    const parts = labels.map((label) => {
      const sample = this.samples.get(label ? `${metric}:${label}` : metric);
      const age = sample && Date.now() - sample.at;
      let value = "нет свежих данных";
      if (sample && age != null && age >= 0 && age <= ttl(metric)) {
        received = true;
        value = `${sample.text} (${sample.source}, ${time(sample.at)})`;
      }
      return label ? `${label}: ${value}` : value;
    });
    return received ? `${metrics[metric].label}: ${parts.join("; ")}.` : null;
  }

  scanned(reports: readonly ModuleDtcReport[], expected: number) {
    const ok = reports.filter((report) => report.dtcReadStatus === "ok");
    const stored = ok.filter((report) => report.dtcReadService === 0x03);
    const scope = `Прочитано адресов: ${ok.length} из ${expected}.` +
      (stored.length ? ` Только сохранённые OBD: ${stored.length}.` : "");
    const faults = ok.flatMap((report) => report.dtcs.map(({ code, description }) => ({
      code, description, block: report.title,
    })));
    this.report = { at: Date.now(), scope, faults };
  }

  summary() {
    if (!this.report) return "Нет отчёта в этом подключении. Сначала прочитайте ошибки в диагностике.";
    const { at, scope, faults } = this.report;
    const first = faults.slice(0, 4).map((item) => `${item.block}: ${item.code}`).join("; ");
    return `Отчёт ${time(at)}. ${scope} Кодов в отчёте: ${faults.length}. ${first}${faults.length > 4 ? "… Остальные на экране диагностики." : ""}`.trim();
  }

  explain(code: string) {
    const matched = this.report?.faults.filter((item) => item.code === code) ?? [];
    if (matched.length) {
      return `${code}. ${matched.slice(0, 3).map((item) => `${item.block}: ${item.description}`).join("; ")}.`;
    }
    const description = describeDtcCode(code);
    return `${code}. ${description.startsWith("Стандартный диагностический") ? "В справочнике нет точной расшифровки." : description}`;
  }
}

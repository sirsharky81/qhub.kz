import type {
  DtcRecord,
  FlatOutline,
  ManualIndex,
  ManualTarget,
  OutlineNode,
  PageSpan,
  PdfRect,
  RefHotspot,
  SearchHit,
  SectionRecord,
  TextRun,
} from "./types";

const CHAPTER_OK =
  /(\(DIAGNOSTICS\)|\bSYSTEM\b|\(H4DOTC\)|\(H4DO\)|WIRING|FUEL |AIRBAG|BRAKE|STEERING|TRANSMISSION|IMMOBILIZER|EYESIGHT|KEYLESS|BODY |COOLING|EXHAUST|INTAKE|IGNITION|STARTING|CHARGING|EMISSION|SEAT|MIRROR|GATE|METER|LAN |WINDOW|SUNROOF|TELEMATICS)/;

/** Diagnostic chapter keywords for a Subaru block abbreviation. */
const MODULE_CHAPTER_HINTS: Record<string, readonly string[]> = {
  EGI: ["ENGINE (DIAGNOSTICS)"],
  PTM: ["ENGINE (DIAGNOSTICS)", "AUTO START STOP"],
  TM: ["TRANSMISSION (DIAGNOSTICS)"],
  TM2: ["TRANSMISSION (DIAGNOSTICS)"],
  SBW: ["TRANSMISSION (DIAGNOSTICS)"],
  BC: ["BRAKE CONTROL (DIAGNOSTICS)"],
  EBB: ["ELECTRIC BRAKE BOOSTER"],
  PS: ["POWER STEERING (DIAGNOSTICS)"],
  SAS: ["STEERING ANGLE SENSOR"],
  TPM: ["TIRE PRESSURE"],
  ES: ["EYESIGHT (DIAGNOSTICS)", "EYESIGHT ASSIST"],
  ES2: ["EYESIGHT (DIAGNOSTICS)"],
  MC: ["WIDE ANGLE MONO CAMERA", "EYESIGHT"],
  RVDR: ["BLIND SPOT"],
  RVDL: ["BLIND SPOT"],
  FCRR: ["EYESIGHT (DIAGNOSTICS)"],
  FCRL: ["EYESIGHT (DIAGNOSTICS)"],
  BIU: ["BODY CONTROL"],
  FRM: ["FRONT RELAY"],
  MET: ["COMBINATION METER"],
  MET2: ["COMBINATION METER"],
  CCU: ["COCKPIT CONTROL"],
  MFD: ["MULTI VIEW MONITOR"],
  AC: ["AIR CONDITIONER"],
  AB: ["AIRBAG"],
  ODS: ["AIRBAG"],
  RAB: ["REVERSE AUTOMATIC BRAKING"],
  FSC: ["WIDE ANGLE", "EYESIGHT"],
  EAM: ["EYESIGHT ASSIST"],
  DMN: ["DRIVER MONITOR"],
  CGTW: ["CENTRAL GATEWAY", "LAN SYSTEM"],
  GW2: ["CENTRAL GATEWAY", "LAN SYSTEM"],
  SMTP: ["AUTO START STOP"],
  SMTC: ["AUTO START STOP"],
  "KEY-D": ["KEYLESS ACCESS"],
  KLE: ["KEYLESS ENTRY"],
  LT: ["HEADLIGHT"],
  LT2: ["HEADLIGHT"],
  PRG: ["POWER REAR GATE"],
  SEAT: ["POWER SEAT"],
  MIRD: ["DOOR MIRROR"],
  MIRP: ["DOOR MIRROR"],
  VS: ["VENTILATION SEAT"],
  TLM: ["TELEMATICS"],
  TLM2: ["TELEMATICS"],
  LRS: ["LAN SYSTEM"],
  ISS: ["IMMOBILIZER"],
  PWD: ["POWER WINDOW"],
  PWP: ["POWER WINDOW"],
  PWRR: ["POWER WINDOW"],
  PWRL: ["POWER WINDOW"],
  PWS: ["POWER WINDOW"],
};

const HEADER_MARK = " > ";
const DTC_PHRASE = "Diagnostic Procedure with Diagnostic Trouble Code (DTC)";

export function normalizeManualKey(value: string): string {
  return value
    .replace(/[\u00a0\u3000]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+\(/g, "(")
    .trim()
    .toUpperCase();
}

const REF_START = /R(?:ef|cf|et)\.?\s*to\s+/gi;

/** "Ref. to … ." through the closing period. A period inside "NO. 1" stays in the path. */
export function findRefSpans(text: string): { target: string; start: number; end: number }[] {
  const found: { target: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(new RegExp(REF_START.source, "gi"))) {
    const from = (match.index ?? 0) + match[0].length;
    let end = -1;
    const limit = Math.min(text.length, from + 320);
    for (let index = from; index < limit; index += 1) {
      if (index > from && /^R(?:ef|cf|et)\.?\s*to\s+/i.test(text.slice(index))) {
        end = index;
        break;
      }
      if (/^\d{1,2}\.\s+[A-Z][a-z]/.test(text.slice(index))) {
        end = index;
        break;
      }
      if (text[index] !== ".") continue;
      const soFar = text.slice(from, index);
      const word = /[A-Za-z]+$/.exec(soFar)?.[0] ?? "";
      const keepsNumber = word.length > 0 && word.length <= 3 && /^\s*\d/.test(text.slice(index + 1));
      if (!soFar.includes(">") || keepsNumber) continue;
      end = index;
      break;
    }
    if (end < 0) {
      const rest = text.slice(from, limit);
      if (!rest.includes(">")) continue;
      const target = rest.replace(/\s+/g, " ").trim();
      if (target.includes(">")) found.push({ target, start: match.index ?? 0, end: from + rest.length });
      continue;
    }
    const target = text.slice(from, end).replace(/\s+/g, " ").trim();
    if (target.includes(">")) found.push({ target, start: match.index ?? 0, end: end + 1 });
  }
  return found;
}

export function stripRefs(text: string): string {
  let result = text;
  for (const span of findRefSpans(text).reverse()) {
    result = `${result.slice(0, span.start)} ${result.slice(span.end)}`;
  }
  return result;
}

export function extractRefTargets(text: string): string[] {
  return findRefSpans(text).map((span) => span.target);
}

function acceptChapter(chapter: string): boolean {
  if (!CHAPTER_OK.test(chapter.toUpperCase())) return false;
  const letters = chapter.match(/[A-Za-z]/g) ?? [];
  if (letters.length < 4) return false;
  if (/\(DIAGNOSTICS\)|\bSYSTEM\b/i.test(chapter)) return true;
  const upper = letters.filter((ch) => ch === ch.toUpperCase()).length;
  return upper / letters.length >= 0.75;
}

function cleanSection(raw: string): string | null {
  let section = raw.replace(/\s+/g, " ").trim();
  section = section.split(/\s+DTC\s+[PCBU][0-9A-F]{4}/i)[0] ?? section;
  const stop = section.search(/\sPROCEDURE\s+\d|\s\d+\.\s/);
  if (stop > 3) section = section.slice(0, stop);
  section = section.replace(/[.\s]+$/, "").trim();
  if (section.length < 3 || section.length > 90) return null;
  if (section.split(" ").length > 14) return null;
  if (/^DTC\s+[PCBU]/i.test(section)) return null;
  return section;
}

function chapterBefore(source: string, markerAt: number): string | null {
  let i = markerAt;
  let start = markerAt;
  let words = 0;
  while (i > 0 && words < 12) {
    while (i > 0 && source[i - 1] === " ") i -= 1;
    if (i <= 0) break;
    const prev = source[i - 1] ?? "";
    if (prev === ")") {
      const open = source.lastIndexOf("(", i - 1);
      if (open < 0 || i - open > 24) break;
      const inside = source.slice(open + 1, i - 1);
      if (!/^[A-Za-z0-9]+$/.test(inside)) break;
      start = open;
      i = open;
      words += 1;
      continue;
    }
    const end = i;
    while (i > 0 && /[A-Za-z0-9&'/-]/.test(source[i - 1] ?? "")) i -= 1;
    const word = source.slice(i, end);
    if (!/^[A-Z][A-Za-z0-9&'/-]{0,40}$/.test(word)) break;
    if (markerAt - i > 90) break;
    start = i;
    words += 1;
    if (i > 0 && source[i - 1] !== " ") break;
  }
  if (words === 0) return null;
  const chapter = source.slice(start, markerAt).replace(/\s+/g, " ").trim();
  return chapter.length >= 4 ? chapter : null;
}

function pushHeader(
  found: { chapter: string; section: string }[],
  seen: Set<string>,
  chapter: string,
  section: string | null,
) {
  if (!section) return;
  const key = `${normalizeManualKey(chapter)}>${normalizeManualKey(section)}`;
  if (seen.has(key)) return;
  seen.add(key);
  found.push({ chapter, section });
}

export function extractHeaders(text: string): { chapter: string; section: string }[] {
  const source = stripRefs(text);
  const found: { chapter: string; section: string }[] = [];
  const seen = new Set<string>();
  let from = 0;
  while (from < source.length) {
    const at = source.indexOf(HEADER_MARK, from);
    if (at < 0) break;
    const chapter = chapterBefore(source, at);
    if (chapter && acceptChapter(chapter)) {
      const rest = source.slice(at + HEADER_MARK.length);
      const next = rest.indexOf(HEADER_MARK);
      if (next >= 0 && next < 90) {
        const first = cleanSection(rest.slice(0, next));
        const second = cleanSection(rest.slice(next + HEADER_MARK.length));
        pushHeader(found, seen, chapter, first);
        if (first && second) pushHeader(found, seen, chapter, `${first} > ${second}`);
      } else {
        pushHeader(found, seen, chapter, cleanSection(rest));
      }
    }
    from = at + HEADER_MARK.length;
  }
  return found;
}

function cleanDtcTitle(raw: string): string {
  let title = raw.replace(/\s+/g, " ").trim();
  const stop = title.search(
    /\s(?:COMPONENT|OUTLINE|Caution|Note|PROCEDURE|EXECUTION|GENERAL|DIAGNOSTIC METHOD|1\.)\b/i,
  );
  if (stop > 8) title = title.slice(0, stop);
  title = title.replace(/\s+DTC detecting condition\b.*$/i, "");
  title = title.replace(/\s+\d+$/, "").trim();
  if (title.length > 110) title = title.slice(0, 110).replace(/\s+\S*$/, "");
  return title.trim();
}

export function extractDtcProcedures(
  text: string,
): { chapter: string; code: string; title: string }[] {
  const source = stripRefs(text);
  const found: { chapter: string; code: string; title: string }[] = [];
  const seen = new Set<string>();
  let from = 0;
  while (from < source.length) {
    const at = source.indexOf(DTC_PHRASE, from);
    if (at < 0) break;
    const marker = source.lastIndexOf(HEADER_MARK, at);
    const chapter = marker >= 0 && at - (marker + HEADER_MARK.length) <= 2 ? chapterBefore(source, marker) : null;
    const after = source.slice(at + DTC_PHRASE.length);
    const codeMatch = /^\s+DTC\s+([PCBU][0-9A-F]{4})\s+([A-Z0-9][A-Z0-9 /,'()-]{3,180})/i.exec(after);
    if (chapter && acceptChapter(chapter) && codeMatch) {
      const code = (codeMatch[1] ?? "").toUpperCase();
      const title = cleanDtcTitle(codeMatch[2] ?? "");
      const key = `${code}|${normalizeManualKey(chapter)}`;
      if (code && title.length >= 3 && !seen.has(key)) {
        seen.add(key);
        found.push({ chapter, code, title });
      }
    }
    from = at + DTC_PHRASE.length;
  }
  return found;
}

export function flattenOutline(nodes: OutlineNode[], crumbs: string[] = []): FlatOutline[] {
  const flat: FlatOutline[] = [];
  for (const node of nodes) {
    const title = node.title.replace(/\s+/g, " ").trim();
    flat.push({ title, page: node.page, crumbs: [...crumbs] });
    if (node.children.length > 0) {
      flat.push(...flattenOutline(node.children, [...crumbs, title]));
    }
  }
  return flat;
}

function chapterMatches(stored: string, wanted: string): boolean {
  if (stored === wanted) return true;
  if (engineMark(stored) && engineMark(wanted) && engineMark(stored) !== engineMark(wanted)) return false;
  if (stored.startsWith(wanted) || wanted.startsWith(stored)) {
    return Math.min(stored.length, wanted.length) >= 8;
  }
  return false;
}

/** Letters that Windows OCR confuses, folded so "INJECTION" matches "lNJECTlON". */
export function skeleton(value: string): string {
  return value
    .replace(/[Аа]/g, "A")
    .replace(/[Вв]/g, "B")
    .replace(/[Ее]/g, "E")
    .replace(/[Кк]/g, "K")
    .replace(/[Мм]/g, "M")
    .replace(/[Нн]/g, "H")
    .replace(/[Оо]/g, "O")
    .replace(/[Рр]/g, "P")
    .replace(/[Сс]/g, "C")
    .replace(/[Тт]/g, "T")
    .replace(/[Хх]/g, "X")
    .replace(/[Уу]/g, "Y")
    .replace(/[Ии]/g, "I")
    .replace(/([A-Za-z])9(?=[A-Za-z])/g, "$1g")
    .replace(/[Il1|!]/g, "I")
    .toUpperCase()
    .replace(/0/g, "O")
    .replace(/[^A-Z0-9]+/g, "");
}

function engineMark(value: string): "H4DOTC" | "H4DO" | "" {
  const key = skeleton(value);
  if (key.includes("H4DOTC")) return "H4DOTC";
  if (key.includes("H4DO")) return "H4DO";
  return "";
}

export function sameChapter(stored: string, wanted: string): boolean {
  const left = skeleton(stored);
  const right = skeleton(wanted);
  if (!left || !right) return false;
  const leftEngine = engineMark(stored);
  const rightEngine = engineMark(wanted);
  if (leftEngine && rightEngine && leftEngine !== rightEngine) return false;
  if (left === right) return true;
  const short = left.length < right.length ? left : right;
  const long = left.length < right.length ? right : left;
  return short.length >= 12 && long.startsWith(short) && short.length / long.length >= 0.72;
}

const HEADER_OPERATIONS =
  /^(REMOVAL|INSTALLATION|INSPECTION|CAUTION|DISASSEMBLY|ASSEMBLY|ADJUSTMENT|PROCEDURE|LOCATION|OPERATION|OVERHAUL|DISPOSAL)$/;

/** A path step that names an operation, not the destination section. */
const GENERIC_SEGMENT =
  /^(REMOVAL|INSTALLATION|INSPECTION|CAUTION|DISASSEMBLY|ASSEMBLY|ADJUSTMENT|PROCEDURE|LOCATION|OPERATION|OVERHAUL|DISPOSAL|NOTE|LIST|DIAGRAM|COMPONENT)$/;

function isGenericSegment(part: string): boolean {
  return GENERIC_SEGMENT.test(skeleton(part));
}

function withinEditDistance(left: string, right: string, max: number): boolean {
  if (Math.abs(left.length - right.length) > max) return false;
  let prev = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    let rowMin = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      const value = Math.min(prev[j]! + 1, next[j - 1]! + 1, prev[j - 1]! + cost);
      next[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return false;
    prev = next;
  }
  return prev[right.length]! <= max;
}

function segmentMatches(stored: string, wanted: string): number {
  const left = skeleton(stored);
  const right = skeleton(wanted);
  if (!left || !right) return 0;
  if (left === right) return 100;
  const short = left.length < right.length ? left : right;
  const long = left.length < right.length ? right : left;
  if (short.length >= 8 && long.startsWith(short) && short.length / long.length >= 0.72) return 80;
  if (short.length >= 8 && (left.includes(right) || right.includes(left))) return 80;
  if (left.length >= 8 && right.length >= 8 && withinEditDistance(left, right, 1)) return 75;
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
  if (prefix >= 8 && withinEditDistance(left, right, 2)) return 75;
  return 0;
}

/** Running header of a scanned page: "CHAPTER > Section" plus an operation line such as REMOVAL. */
export function headerFromOcr(text: string): { section: string; operation: string | null } | null {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  const header = lines.find((line) => line.includes(">"));
  if (!header) return null;
  const section = header
    .split(">")
    .slice(1)
    .join(">")
    .replace(/[^\x00-\x7F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = section.match(/[A-Za-z]/g) ?? [];
  const vowels = section.match(/[AEIOUYaeiouy]/g) ?? [];
  if (section.includes(">") || section.split(" ").length > 8) return null;
  if (section.length < 3 || section.length > 80 || letters.length < 4) return null;
  if (vowels.length / letters.length < 0.25) return null;
  const operationLine = lines.find((line) => HEADER_OPERATIONS.test(line.replace(/[^A-Za-z]/g, "").toUpperCase()));
  const operation = operationLine ? operationLine.replace(/[^A-Za-z]/g, "").toUpperCase() : null;
  return {
    section,
    operation: operation && skeleton(operation) !== skeleton(section) ? operation : null,
  };
}

export function outlineSpans(nodes: OutlineNode[], pageCount: number): PageSpan[] {
  const spans: PageSpan[] = [];
  const walk = (list: OutlineNode[], parentEnd: number, crumbs: string[]) => {
    for (let index = 0; index < list.length; index += 1) {
      const node = list[index];
      if (!node) continue;
      let nextStart = parentEnd + 1;
      for (let sibling = index + 1; sibling < list.length; sibling += 1) {
        const page = list[sibling]?.page;
        if (page != null) {
          nextStart = page;
          break;
        }
      }
      if (node.page == null) {
        walk(node.children, parentEnd, [...crumbs, node.title]);
        continue;
      }
      const end = Math.min(pageCount, Math.max(node.page, nextStart - 1));
      const title = [...crumbs, node.title].filter(Boolean).join(" > ");
      spans.push({ start: node.page, end, title });
      walk(node.children, end, [...crumbs, node.title]);
    }
  };
  walk(nodes, Math.max(1, pageCount), []);
  return spans;
}

export function spanContaining(spans: PageSpan[], page: number): PageSpan | null {
  let best: PageSpan | null = null;
  for (const span of spans) {
    if (page < span.start || page > span.end) continue;
    if (!best || span.end - span.start < best.end - best.start) best = span;
  }
  return best;
}

export function readingSpan(
  outline: OutlineNode[],
  sections: SectionRecord[],
  page: number,
  pageCount: number,
  dtcs: DtcRecord[] = [],
): PageSpan {
  const chapter =
    spanContaining(outlineSpans(outline, pageCount), page) ?? {
      start: page,
      end: page,
      title: "",
    };
  const marks: { page: number; title: string; specific: number }[] = [];
  for (const section of sections) {
    if (section.page < chapter.start || section.page > chapter.end) continue;
    marks.push({ page: section.page, title: `${section.chapter} > ${section.section}`, specific: 1 });
  }
  for (const dtc of dtcs) {
    if (dtc.page < chapter.start || dtc.page > chapter.end) continue;
    marks.push({ page: dtc.page, title: `${dtc.code} ${dtc.title}`, specific: 2 });
  }
  marks.sort((a, b) => a.page - b.page || a.specific - b.specific);
  let current: { page: number; title: string } | null = null;
  for (const mark of marks) {
    if (mark.page <= page) current = mark;
  }
  if (!current) return chapter;
  const next = marks.find((mark) => mark.page > current.page);
  return {
    start: current.page,
    end: Math.min(chapter.end, (next?.page ?? chapter.end + 1) - 1),
    title: current.title,
  };
}

function bestOutlineNode(wanted: string, outline: OutlineNode[]): FlatOutline | null {
  const hits = flattenOutline(outline).filter((node) => node.page && sameChapter(node.title, wanted));
  hits.sort((left, right) => {
    const leftExact = skeleton(left.title) === skeleton(wanted) ? 1 : 0;
    const rightExact = skeleton(right.title) === skeleton(wanted) ? 1 : 0;
    if (leftExact !== rightExact) return rightExact - leftExact;
    return skeleton(right.title).length - skeleton(left.title).length || (left.page ?? 0) - (right.page ?? 0);
  });
  return hits[0] ?? null;
}

function resolveSectionPath(parts: string[], sections: SectionRecord[]): ManualTarget | null {
  const chapterName = parts[0] ?? "";
  const rest = parts.slice(1);
  const specific = rest.filter((part) => !isGenericSegment(part));
  const pathOperation = [...rest].reverse().find((part) => isGenericSegment(part)) ?? "";
  const glued: string[] = [];
  if (specific.length === 0 && pathOperation) {
    const words = chapterName.split(/\s+/).filter(Boolean);
    for (let take = Math.min(4, words.length - 1); take >= 1; take -= 1) {
      glued.push(words.slice(-take).join(" "));
    }
  }
  const names = specific.length > 0 ? [...specific].reverse() : glued;
  if (names.length === 0) return null;
  const firstWord = skeleton((chapterName.split(/[^A-Za-z]+/)[0] ?? ""));
  const hints = [chapterName, ...specific].map((part) => skeleton(part)).filter((hint) => hint.length >= 8);

  for (const targetName of names) {
    let best: { page: number; title: string; score: number } | null = null;
    for (const section of sections) {
      const chapterKey = skeleton(section.chapter);
      const chapterOk =
        sameChapter(section.chapter, chapterName) ||
        (firstWord.length >= 5 && chapterKey.includes(firstWord)) ||
        hints.some((hint) => chapterKey.includes(hint) || (hint.includes(chapterKey) && chapterKey.length >= 8));
      if (!chapterOk) continue;
      const [name, operation] = section.section.split(">").map((part) => part.trim());
      const scoreBase = Math.max(segmentMatches(name ?? "", targetName), segmentMatches(section.section, targetName));
      if (scoreBase === 0) continue;
      let score = scoreBase;
      if (pathOperation) {
        if (operation && skeleton(operation) === skeleton(pathOperation)) score += 25;
        else if (!operation) score += 8;
        else score -= 20;
      } else if (operation) {
        score -= 12;
      }
      if (!sameChapter(section.chapter, chapterName)) score -= 5;
      const title = `${section.chapter} > ${section.section}`;
      if (!best || score > best.score || (score === best.score && section.page < best.page)) {
        best = { page: section.page, title, score };
      }
    }
    if (best && best.score >= 70) return { page: best.page, title: best.title };
  }
  return null;
}

function serviceOutline(parts: string[], sections: SectionRecord[], outline: OutlineNode[]): FlatOutline | null {
  const hits = flattenOutline(outline).filter((node) => node.page && sameChapter(node.title, parts[0] ?? ""));
  if (hits.length === 0) return null;
  const specific = parts.slice(1).filter((part) => !isGenericSegment(part));
  if (specific.length === 0) return bestOutlineNode(parts[0] ?? "", outline);
  const spans = outlineSpans(outline, 100000);
  const scored = hits.map((node) => {
    const own = spans.find((span) => span.start === node.page && span.title.endsWith(node.title));
    const end = own?.end ?? node.page ?? 0;
    const inside = spans.filter((span) => span.start >= (node.page ?? 0) && span.end <= end);
    let score = (node.page ?? 0) >= 181 ? 2 : 0;
    if (/Getting Started/i.test(node.crumbs.join(" "))) score -= 3;
    if (/Repair Manual|WIRING SYSTEM|DIAGNOSTICS/.test(node.crumbs.join(" "))) score += 3;
    for (const part of specific) {
      if (inside.some((span) => segmentMatches(span.title.split(">").at(-1) ?? "", part) >= 80)) score += 15;
      if (
        sections.some(
          (section) =>
            section.page >= (node.page ?? 0) &&
            section.page <= end &&
            segmentMatches(section.section.split(">")[0] ?? "", part) >= 80,
        )
      ) {
        score += 20;
      }
    }
    return { node, score };
  });
  scored.sort((left, right) => right.score - left.score || (left.node.page ?? 0) - (right.node.page ?? 0));
  return scored[0]?.node ?? null;
}

export function resolveManualTarget(
  rawTarget: string,
  sections: SectionRecord[],
  outline: OutlineNode[],
  dtcs: DtcRecord[] = [],
): ManualTarget | null {
  const parts = rawTarget
    .split(">")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const wantedChapter = normalizeManualKey(parts[0] ?? "");
  const code = /\b([PCBU][0-9A-F]{4})\b/i.exec(rawTarget)?.[1]?.toUpperCase();
  if (code) {
    const hit = rankDtcHits(dtcs, { code }).find((item) => sameChapter(item.chapter, parts[0] ?? ""));
    if (hit) return { page: hit.page, title: `${hit.chapter} > ${hit.code} ${hit.title}` };
  }

  const sectionHit = resolveSectionPath(parts, sections);
  if (sectionHit) return sectionHit;

  const last = normalizeManualKey(parts.at(-1) ?? "");
  if (last && !isGenericSegment(parts.at(-1) ?? "")) {
    let outlineHit: ManualTarget | null = null;
    for (const node of flattenOutline(outline)) {
      if (!node.page) continue;
      if (skeleton(node.title) !== skeleton(parts.at(-1) ?? "")) continue;
      const crumbs = node.crumbs.map((crumb) => normalizeManualKey(crumb));
      const chapterOk =
        parts.length === 1 ||
        crumbs.some((crumb) => chapterMatches(crumb, wantedChapter) || sameChapter(crumb, parts[0] ?? "")) ||
        sameChapter(node.title, parts[0] ?? "");
      if (!chapterOk) continue;
      if (!outlineHit || node.page < outlineHit.page) {
        outlineHit = { page: node.page, title: [...node.crumbs, node.title].join(" > ") };
      }
    }
    if (outlineHit) return outlineHit;
  }

  const chapter = serviceOutline(parts, sections, outline);
  if (chapter?.page) {
    return { page: chapter.page, title: [...chapter.crumbs, chapter.title].join(" > ") };
  }
  return null;
}

export function engineFamilyFromVin(vin: string | null | undefined): "H4DOTC" | "H4DO" | null {
  if (!vin) return null;
  const clean = vin.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length < 8) return null;
  // Outback Wilderness VDS BTGUD in this manual set is FA24 2.4T.
  if (clean.slice(3, 8) === "BTGUD") return "H4DOTC";
  return null;
}

function chapterEngine(chapter: string): "H4DOTC" | "H4DO" | null {
  const upper = chapter.toUpperCase();
  if (upper.includes("H4DOTC")) return "H4DOTC";
  if (upper.includes("H4DO")) return "H4DO";
  return null;
}

function scoreDtc(hit: DtcRecord, hints: readonly string[], family: "H4DOTC" | "H4DO" | null): number {
  const chapter = hit.chapter.toUpperCase();
  let score = 0;
  if (hints.some((hint) => chapter.includes(hint))) score += 100;
  const engine = chapterEngine(hit.chapter);
  if (family && engine === family) score += 40;
  if (family && engine && engine !== family) score -= 30;
  return score;
}

export function rankDtcHits(
  hits: DtcRecord[],
  query: { code: string; module?: string | null; vin?: string | null },
): DtcRecord[] {
  const code = query.code.toUpperCase().replace(/\s+/g, "");
  const hints = MODULE_CHAPTER_HINTS[query.module?.toUpperCase() ?? ""] ?? [];
  const family = engineFamilyFromVin(query.vin);
  return hits
    .filter((hit) => hit.code.toUpperCase() === code)
    .map((hit) => ({ hit, score: scoreDtc(hit, hints, family) }))
    .sort((a, b) => b.score - a.score || a.hit.page - b.hit.page)
    .map((entry) => entry.hit);
}

interface ProcedureRule {
  match: RegExp;
  modules?: readonly string[];
  chapterHints: readonly string[];
  sectionHints: readonly string[];
}

/**
 * Curated SSM4 Work Support / Active Test -> Subaru Service Manual section rules.
 * Keeps links resilient across manual PDFs without hardcoding page numbers.
 */
const PROCEDURE_RULES: readonly ProcedureRule[] = [
  {
    match: /\b(?:AT\s+learning|Clear\s+AT\s+learning|learning\s+mode|learning\s+value)\b/i,
    modules: ["TM", "TM2", "SBW"],
    chapterHints: ["TRANSMISSION (DIAGNOSTICS)", "CONTINUOUSLY VARIABLE TRANSMISSION"],
    sectionHints: ["LEARNING CONTROL", "WORK SUPPORT"],
  },
  {
    match: /\bAWD\s*ON\/OFF\b/i,
    modules: ["TM", "TM2"],
    chapterHints: ["CONTINUOUSLY VARIABLE TRANSMISSION", "TRANSMISSION (DIAGNOSTICS)"],
    sectionHints: ["AWD ON/OFF SWITCHING MODE"],
  },
  {
    match: /\b(?:Clear\s+Memory|Clear\s+Learning\s+Value|EGR\s+Dirt\s+Learning)\b/i,
    modules: ["EGI", "PTM"],
    chapterHints: ["COMMON (DIAGNOSTICS)", "ENGINE (DIAGNOSTICS)"],
    sectionHints: ["CLEAR MEMORY", "WORK SUPPORT"],
  },
  {
    match: /\b(?:Air\s+Bleeding|Forced\s+Pressor)\b/i,
    modules: ["BC", "EBB"],
    chapterHints: ["BRAKE", "BRAKE CONTROL (DIAGNOSTICS)", "ELECTRIC BRAKE BOOSTER"],
    sectionHints: ["AIR BLEEDING", "WORK SUPPORT"],
  },
  {
    match: /\b(?:Brake\s+Maintenance|Compulsion\s+Release|VSC\(VDC\)\s*Centering|Zero\s+setting|Midpoint|VDC\s+Check|ABS\s+Sequence)\b/i,
    modules: ["BC", "EBB"],
    chapterHints: ["BRAKE CONTROL (DIAGNOSTICS)", "ELECTRIC BRAKE BOOSTER"],
    sectionHints: ["WORK SUPPORT"],
  },
  {
    match: /\b(?:Optical\s+Axis|Stereo|Camera|Adjustment|Target|All\s+Initialization|Clear\s+adjustment)\b/i,
    modules: ["ES", "ES2", "MC", "FSC"],
    chapterHints: ["EYESIGHT", "WIDE ANGLE MONO CAMERA"],
    sectionHints: ["STEREO ADJUSTMENT", "STEREO CAMERA ADJUSTMENT", "WORK SUPPORT"],
  },
  {
    match: /\b(?:Headlight|Leveler|Aiming|Optical)\b/i,
    modules: ["LT", "LT2"],
    chapterHints: ["LIGHTING SYSTEM", "HEADLIGHT"],
    sectionHints: ["AUTO HEADLIGHT LEVELER SYSTEM", "WORK SUPPORT"],
  },
  {
    match: /\b(?:Rezero|Occupant|ODS)\b/i,
    modules: ["AB", "ODS"],
    chapterHints: ["AIRBAG(DIAGNOSTICS)", "AIRBAG SYSTEM"],
    sectionHints: ["REZERO", "WORK SUPPORT"],
  },
];

function transmissionFromEngine(family: "H4DO" | "H4DOTC" | null): "TR580" | "TR690" | null {
  if (family === "H4DO") return "TR580";
  if (family === "H4DOTC") return "TR690";
  return null;
}

function procedureTokens(text: string): string[] {
  const stop = new Set(["mode", "value", "system", "control", "check", "test", "clear", "reset", "of", "the", "and", "for", "on", "off"]);
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 3 && !stop.has(t));
}

export function rankProcedureHits(
  index: Pick<ManualIndex, "sections" | "outline">,
  query: {
    procedure: string;
    kind?: "work-support" | "active-test" | "cancel-code" | null;
    module?: string | null;
    vin?: string | null;
  },
  limit = 12,
): SearchHit[] {
  const proc = query.procedure.trim();
  const mod = query.module?.trim().toUpperCase() ?? "";
  const kind = query.kind ?? "work-support";
  const moduleHints = MODULE_CHAPTER_HINTS[mod] ?? [];
  const family = engineFamilyFromVin(query.vin);
  const trans = transmissionFromEngine(family);
  const tokens = procedureTokens(proc);

  const matchedRule = PROCEDURE_RULES.find(
    (rule) => (!rule.modules || !mod || rule.modules.includes(mod)) && rule.match.test(proc),
  );

  const scored: Array<{ hit: SearchHit; score: number }> = [];

  for (const sec of index.sections) {
    const chUp = sec.chapter.toUpperCase();
    const secUp = sec.section.toUpperCase();
    let score = 0;

    // 1. Curated rule match (exact target section ranks above generic Work Support)
    if (matchedRule) {
      const chMatch = matchedRule.chapterHints.some((h) => chUp.includes(h));
      const secMatchIdx = matchedRule.sectionHints.findIndex((h) => secUp.includes(h));
      if (chMatch && secMatchIdx === 0) {
        score += 500;
      } else if (chMatch && secMatchIdx > 0) {
        score += 240 - secMatchIdx * 20;
      } else if (secMatchIdx === 0) {
        score += 180;
      }
    }

    // 2. Module diagnostic chapter match
    const inModuleChapter = moduleHints.some((h) => chUp.includes(h));
    if (inModuleChapter) {
      score += 80;
      if (kind === "active-test" && secUp.includes("ACTIVE TEST")) score += 160;
      else if (kind === "work-support" && secUp.includes("WORK SUPPORT")) score += 160;
      else if (kind === "cancel-code" && (secUp.includes("CANCEL") || secUp.includes("WORK SUPPORT"))) score += 140;
      else if (secUp.includes("SUBARU SELECT MONITOR")) score += 60;
      else if (secUp.includes("BASIC DIAGNOSTIC PROCEDURE")) score += 30;
    }

    // 3. Direct token overlap with procedure name
    if (tokens.length > 0) {
      let tokenHits = 0;
      for (const t of tokens) {
        if (secUp.includes(t.toUpperCase())) tokenHits++;
      }
      if (tokenHits > 0) {
        score += tokenHits * 35 + (inModuleChapter ? 40 : 0);
      }
    }

    // 4. Prefer parent section over sub-heading (e.g. "Work Support" before "Work Support > OPERATION")
    if (score > 0 && !sec.section.includes(" > ")) score += 8;

    // 5. Engine / CVT variant alignment by VIN
    if (score > 0 && family) {
      const chEng = chapterEngine(sec.chapter);
      if (chEng === family) score += 35;
      else if (chEng && chEng !== family) score -= 25;
      if (trans && chUp.includes(trans)) score += 30;
      else if (trans && (chUp.includes("TR580") || chUp.includes("TR690")) && !chUp.includes(trans)) score -= 20;
    }

    // 6. Last-resort COMMON > Work Support fallback
    if (score === 0 && chUp.includes("COMMON (DIAGNOSTICS)") && secUp.includes("WORK SUPPORT")) {
      score = 10;
    }

    if (score > 0) {
      scored.push({
        score,
        hit: {
          kind: "section",
          title: sec.section,
          subtitle: sec.chapter,
          page: sec.page,
        },
      });
    }
  }

  // Also check outline top-level chapters as fallback if no sections matched (e.g. before headers finish)
  if (scored.length === 0 && moduleHints.length > 0) {
    for (const node of flattenOutline(index.outline)) {
      if (!node.page) continue;
      const tUp = node.title.toUpperCase();
      if (moduleHints.some((h) => tUp.includes(h))) {
        let score = 50;
        const chEng = chapterEngine(node.title);
        if (family && chEng === family) score += 35;
        scored.push({
          score,
          hit: {
            kind: "outline",
            title: node.title,
            subtitle: node.crumbs.join(" · "),
            page: node.page,
          },
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || a.hit.page - b.hit.page);
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const { hit } of scored) {
    const key = `${hit.page}|${normalizeManualKey(hit.title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

export function searchManual(
  index: Pick<ManualIndex, "dtcs" | "sections" | "outline">,
  query: string,
  limit = 40,
): SearchHit[] {
  const q = query.trim();
  if (q.length < 2) return [];
  const qLower = q.toLowerCase();
  const code = q.toUpperCase().replace(/\s+/g, "");
  const exactCode = /^[PCBU][0-9A-F]{4}$/.test(code);
  const hits: SearchHit[] = [];

  const dtcPool = exactCode ? rankDtcHits(index.dtcs, { code }) : index.dtcs;
  for (const dtc of dtcPool) {
    const blob = `${dtc.code} ${dtc.title} ${dtc.chapter}`.toLowerCase();
    if (!exactCode && !dtc.code.includes(code) && !blob.includes(qLower)) continue;
    hits.push({
      kind: "dtc",
      title: `${dtc.code} · ${dtc.title}`,
      subtitle: dtc.chapter,
      page: dtc.page,
      code: dtc.code,
    });
  }

  for (const section of index.sections) {
    const blob = `${section.chapter} ${section.section}`.toLowerCase();
    if (!blob.includes(qLower)) continue;
    hits.push({
      kind: "section",
      title: section.section,
      subtitle: section.chapter,
      page: section.page,
    });
  }

  for (const node of flattenOutline(index.outline)) {
    if (!node.page) continue;
    if (!node.title.toLowerCase().includes(qLower)) continue;
    hits.push({
      kind: "outline",
      title: node.title,
      subtitle: node.crumbs.join(" · "),
      page: node.page,
    });
  }

  const seen = new Set<string>();
  const unique: SearchHit[] = [];
  for (const hit of hits) {
    const key = `${hit.kind}|${hit.page}|${normalizeManualKey(hit.title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(hit);
    if (unique.length >= limit) break;
  }
  return unique;
}

function runsOverlapping(text: string, spans: { start: number; end: number; index: number }[], from: number, to: number): number[] {
  const indexes: number[] = [];
  for (const span of spans) {
    if (span.end <= from || span.start >= to) continue;
    indexes.push(span.index);
  }
  return indexes;
}

function lineRects(runs: TextRun[]): PdfRect[] {
  const groups: TextRun[][] = [];
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  for (const run of sorted) {
    const group = groups.find((items) => Math.abs(items[0]!.y - run.y) < 3);
    if (group) group.push(run);
    else groups.push([run]);
  }
  return groups.map((group) => {
    const x = Math.min(...group.map((item) => item.x));
    const y = Math.min(...group.map((item) => item.y));
    const right = Math.max(...group.map((item) => item.x + item.w));
    const top = Math.max(...group.map((item) => item.y + item.h));
    return { x, y, w: Math.max(4, right - x), h: Math.max(4, top - y) };
  });
}

export function refHotspots(runs: TextRun[], resolve: (target: string) => ManualTarget | null): RefHotspot[] {
  const ordered = runs
    .map((run, index) => ({ run, index }))
    .filter((item) => item.run.str)
    .sort((a, b) => b.run.y - a.run.y || a.run.x - b.run.x);
  const groups: { run: TextRun; index: number }[][] = [];
  for (const item of ordered) {
    const group = groups.find((items) => Math.abs(items[0]!.run.y - item.run.y) < 4);
    if (group) group.push(item);
    else groups.push([item]);
  }
  let text = "";
  const spans: { start: number; end: number; index: number }[] = [];
  for (const group of groups) {
    for (const item of [...group].sort((a, b) => a.run.x - b.run.x)) {
      if (text.length > 0) text += " ";
      const start = text.length;
      text += item.run.str;
      spans.push({ start, end: text.length, index: item.index });
    }
  }

  const hotspots: RefHotspot[] = [];
  for (const match of findRefSpans(text)) {
    const resolved = resolve(match.target);
    if (!resolved) continue;
    const indexes = runsOverlapping(text, spans, match.start, match.end);
    const used = indexes.map((index) => runs[index]).filter((run): run is TextRun => Boolean(run));
    if (used.length === 0) continue;
    hotspots.push({
      target: match.target,
      title: resolved.title,
      page: resolved.page,
      rects: lineRects(used),
    });
  }
  return hotspots;
}

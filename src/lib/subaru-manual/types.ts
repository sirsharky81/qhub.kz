export type OutlineNode = {
  title: string;
  page: number | null;
  children: OutlineNode[];
};

export type SectionRecord = {
  chapter: string;
  section: string;
  page: number;
};

export type DtcRecord = {
  code: string;
  title: string;
  chapter: string;
  page: number;
};

export type ManualIndex = {
  version: 1;
  sourceName: string;
  pageCount: number;
  pdfBytes: number;
  pdfMtimeMs: number;
  builtAt: string;
  outline: OutlineNode[];
  sections: SectionRecord[];
  dtcs: DtcRecord[];
};

export type FlatOutline = {
  title: string;
  page: number | null;
  crumbs: string[];
};

export type SearchHit = {
  kind: "dtc" | "section" | "outline";
  title: string;
  subtitle: string;
  page: number;
  code?: string;
};

export type TextRun = {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type PdfRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type PageSpan = {
  start: number;
  end: number;
  title: string;
};

export type ManualTarget = {
  page: number;
  title: string;
};

export type RefHotspot = {
  target: string;
  title: string;
  page: number;
  rects: PdfRect[];
};

export type ManualIndexStatus =
  | { status: "missing"; path: string }
  | { status: "building"; phase: string; scanned: number; total: number }
  | { status: "ready"; index: ManualIndex }
  | { status: "error"; message: string };

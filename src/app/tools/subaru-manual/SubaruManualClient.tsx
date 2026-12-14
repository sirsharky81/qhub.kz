"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QHubBrandLink from "@/components/QHubBrandLink";
import { initPdfWorker } from "@/app/tools/_pdf-shared/pdfWorker";
import { manualHref, type ManualProcedureKind } from "@/lib/subaru-manual/links";
import { outlineSpans, rankDtcHits, rankProcedureHits, readingSpan, refHotspots, resolveManualTarget, searchManual, spanContaining } from "@/lib/subaru-manual/match";
import type { ManualIndex, ManualIndexStatus, OutlineNode, PageSpan, PdfRect, SectionRecord } from "@/lib/subaru-manual/types";

type DomBox = { left: number; top: number; width: number; height: number };
type PageLink = {
  key: string;
  title: string;
  page?: number;
  href?: string;
  rects: DomBox[];
};

type PdfDoc = {
  numPages: number;
  getPage: (page: number) => Promise<PdfPage>;
  getDestination: (dest: string) => Promise<unknown>;
  getPageIndex: (ref: object) => Promise<number>;
  cleanup: () => Promise<unknown>;
};

type PdfPage = {
  getViewport: (params: { scale: number }) => PdfViewport;
  render: (params: {
    canvas: HTMLCanvasElement;
    viewport: PdfViewport;
    transform?: number[];
  }) => { cancel: () => void; promise: Promise<void> };
  getAnnotations: () => Promise<PdfAnnot[]>;
  getTextContent: () => Promise<{ items: PdfTextItem[] }>;
};

type PdfViewport = {
  width: number;
  height: number;
  convertToViewportRectangle: (rect: number[]) => number[];
};

type PdfAnnot = {
  subtype?: string;
  url?: string | null;
  dest?: unknown;
  rect?: number[];
};

type PdfTextItem = {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
};

function toDom(viewport: PdfViewport, x: number, y: number, w: number, h: number): DomBox | null {
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([x, y, x + w, y + h]);
  const left = Math.min(x1 ?? 0, x2 ?? 0);
  const top = Math.min(y1 ?? 0, y2 ?? 0);
  const width = Math.abs((x2 ?? 0) - (x1 ?? 0));
  const height = Math.abs((y2 ?? 0) - (y1 ?? 0));
  if (width < 2 || height < 2 || width > 4000 || height > 4000) return null;
  return { left, top, width, height };
}

async function destinationPage(pdf: PdfDoc, dest: unknown): Promise<number | null> {
  try {
    let explicit = dest;
    if (typeof dest === "string") explicit = await pdf.getDestination(dest);
    if (!Array.isArray(explicit) || !explicit[0] || typeof explicit[0] !== "object") return null;
    const index = await pdf.getPageIndex(explicit[0] as object);
    return index + 1;
  } catch {
    return null;
  }
}

async function collectPageLinks(
  pdf: PdfDoc,
  page: PdfPage,
  viewport: PdfViewport,
  index: ManualIndex,
): Promise<{ links: PageLink[]; textLength: number }> {
  const links: PageLink[] = [];
  const annotations = await page.getAnnotations();
  for (let i = 0; i < annotations.length; i += 1) {
    const annot = annotations[i];
    if (!annot || annot.subtype !== "Link" || !annot.rect || annot.rect.length < 4) continue;
    const box = toDom(
      viewport,
      Math.min(annot.rect[0]!, annot.rect[2]!),
      Math.min(annot.rect[1]!, annot.rect[3]!),
      Math.abs(annot.rect[2]! - annot.rect[0]!),
      Math.abs(annot.rect[3]! - annot.rect[1]!),
    );
    if (!box) continue;
    if (annot.url && /^https?:\/\//i.test(annot.url)) {
      links.push({ key: `url-${i}`, title: annot.url, href: annot.url, rects: [box] });
      continue;
    }
    if (!annot.dest) continue;
    const target = await destinationPage(pdf, annot.dest);
    if (!target) continue;
    links.push({ key: `annot-${i}`, title: `Страница ${target}`, page: target, rects: [box] });
  }

  const text = await page.getTextContent();
  const runs = text.items.flatMap((item) => {
    if (!item.str || !item.transform) return [];
    const height = item.height || 8;
    return [
      {
        str: item.str,
        x: item.transform[4] ?? 0,
        y: (item.transform[5] ?? 0) - height * 0.2,
        w: item.width || 0,
        h: height * 1.05,
      },
    ];
  });
  const textLength = runs.reduce((sum, run) => sum + run.str.length, 0);
  const refs = refHotspots(runs, (target) => resolveManualTarget(target, index.sections, index.outline, index.dtcs));
  refs.forEach((ref, refIndex) => {
    const rects = ref.rects
      .map((rect) => toDom(viewport, rect.x, rect.y, rect.w, rect.h))
      .filter((rect): rect is DomBox => Boolean(rect));
    if (rects.length === 0) return;
    links.push({
      key: `ref-${refIndex}`,
      title: ref.title,
      page: ref.page,
      rects,
    });
  });
  return { links, textLength };
}

/** Keep Next's history record. Replacing it with null makes the browser Back button open a blank page. */
function rememberPage(page: number, mode: "push" | "replace") {
  const url = new URL(window.location.href);
  if (url.searchParams.get("page") === String(page)) return;
  url.searchParams.set("page", String(page));
  const next = `${url.pathname}${url.search}${url.hash}`;
  const state = window.history.state;
  if (mode === "push") window.history.pushState(state, "", next);
  else window.history.replaceState(state, "", next);
}

function boxesFromPdf(viewport: PdfViewport, rects: PdfRect[]): DomBox[] {
  return rects
    .map((rect) => toDom(viewport, rect.x, rect.y, rect.w, rect.h))
    .filter((rect): rect is DomBox => Boolean(rect));
}

async function drawnRefLinks(pageNumber: number, viewport: PdfViewport, index: ManualIndex): Promise<PageLink[]> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(`/api/subaru-manual/page-refs?page=${pageNumber}`);
    if (!response.ok) return [];
    const body = (await response.json()) as {
      status?: string;
      refs?: { target: string; rects: PdfRect[] }[];
    };
    if (body.status === "pending" && attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      continue;
    }
    const links: PageLink[] = [];
    for (const [refIndex, ref] of (body.refs ?? []).entries()) {
      const resolved = resolveManualTarget(ref.target, index.sections, index.outline, index.dtcs);
      const rects = boxesFromPdf(viewport, ref.rects ?? []);
      if (!resolved || rects.length === 0) continue;
      links.push({ key: `drawn-${refIndex}`, title: resolved.title, page: resolved.page, rects });
    }
    return links;
  }
  return [];
}

function TocNode({
  node,
  nextPage,
  page,
  pageCount,
  path,
  onOpen,
  stayCollapsed = false,
}: {
  node: OutlineNode;
  nextPage: number | null;
  page: number;
  pageCount: number;
  path: string;
  onOpen: (span: PageSpan) => void;
  stayCollapsed?: boolean;
}) {
  const contains =
    node.page != null && page >= node.page && (nextPage == null || page < nextPage);
  const [forced, setForced] = useState<boolean | null>(stayCollapsed ? false : null);
  const expanded = stayCollapsed ? forced === true : (forced ?? (contains && node.children.length > 0));
  const current = node.page === page;

  useEffect(() => {
    if (stayCollapsed || !contains) return;
    setForced(null);
  }, [contains, stayCollapsed]);

  return (
    <li>
      <div className="flex items-start gap-1">
        {node.children.length > 0 ? (
          <button
            type="button"
            aria-label={expanded ? "Свернуть" : "Развернуть"}
            onClick={() => setForced(!expanded)}
            className="mt-0.5 w-4 shrink-0 text-[10px] text-gray-400"
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <button
          type="button"
          data-current={current ? "true" : undefined}
          disabled={node.page == null}
          onClick={() =>
            node.page &&
            onOpen({
              start: node.page,
              end: Math.max(node.page, (nextPage ?? pageCount + 1) - 1),
              title: node.title,
            })
          }
          className={`min-w-0 flex-1 rounded px-1 py-0.5 text-left text-xs leading-snug ${
            current
              ? "bg-blue-50 font-semibold text-blue-900"
              : contains
                ? "font-medium text-gray-900"
                : "text-gray-700 hover:bg-gray-50"
          } disabled:text-gray-400`}
        >
          {node.title}
          {node.page ? <span className="ml-1 font-mono text-[10px] text-gray-400">{node.page}</span> : null}
        </button>
      </div>
      {expanded && node.children.length > 0 ? (
        <ul className="ml-3 border-l border-gray-100 pl-1">
          {node.children.map((child, index) => {
            const sibling = node.children.slice(index + 1).find((item) => item.page != null)?.page ?? nextPage;
            return (
                <TocNode
                key={`${path}/${index}`}
                node={child}
                nextPage={sibling ?? null}
                page={page}
                pageCount={pageCount}
                path={`${path}/${index}`}
                onOpen={onOpen}
              />
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function LinkLayer({ links, onOpen }: { links: PageLink[]; onOpen: (page: number) => void }) {
  return (
    <>
      {links.map((link) =>
        link.rects.map((rect, rectIndex) =>
          link.href ? (
            <a
              key={`${link.key}-${rectIndex}`}
              href={link.href}
              target="_blank"
              rel="noreferrer"
              title={link.title}
              className="absolute z-10 touch-manipulation rounded-sm bg-blue-500/10 hover:bg-blue-500/25"
              style={rect}
            />
          ) : (
            <button
              key={`${link.key}-${rectIndex}`}
              type="button"
              title={link.title}
              onClick={() => link.page && onOpen(link.page)}
              className="absolute z-10 touch-manipulation rounded-sm bg-blue-500/10 hover:bg-blue-500/25"
              style={rect}
            />
          ),
        ),
      )}
    </>
  );
}

function ManualPageView({
  pdf,
  pageNumber,
  width,
  index,
  onOpen,
  sharp,
}: {
  pdf: PdfDoc;
  pageNumber: number;
  width: number;
  index: ManualIndex;
  onOpen: (page: number) => void;
  sharp: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<PdfViewport | null>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [links, setLinks] = useState<PageLink[]>([]);
  const [painted, setPainted] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    (async () => {
      const pdfPage = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({ scale: width / base.width });
      const pixels = window.devicePixelRatio || 1;
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      const dpr = sharp ? Math.min(pixels, 3) : coarse ? 1 : Math.min(pixels, 1.5);
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      viewportRef.current = viewport;
      setFrame({ width: viewport.width, height: viewport.height });
      renderTask = pdfPage.render({
        canvas,
        viewport,
        transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
      });
      await renderTask.promise;
      if (!cancelled) setPainted((value) => value + 1);
    })().catch((error: unknown) => {
      const name = error instanceof Error ? error.name : "";
      if (!cancelled && name !== "RenderingCancelledException") setLinks([]);
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdf, pageNumber, sharp, width]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || painted === 0) return;
    let cancelled = false;
    (async () => {
      const pdfPage = await pdf.getPage(pageNumber);
      const collected = await collectPageLinks(pdf, pdfPage, viewport, index);
      const drawn = collected.textLength < 40 ? await drawnRefLinks(pageNumber, viewport, index) : [];
      if (!cancelled) setLinks([...collected.links, ...drawn]);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pdf, pageNumber, index, painted]);

  return (
    <div
      className="relative bg-white shadow-sm"
      data-page={pageNumber}
      style={{ width: frame?.width ?? width, height: frame?.height ?? Math.round(width * 1.414) }}
    >
      <canvas ref={canvasRef} className="block" />
      <LinkLayer links={links} onOpen={onOpen} />
    </div>
  );
}

function ChapterView({
  pdf,
  span,
  page,
  scrollKey,
  index,
  onPage,
  onOpen,
}: {
  pdf: PdfDoc;
  span: PageSpan;
  page: number;
  scrollKey: number;
  index: ManualIndex;
  onPage: (page: number) => void;
  onOpen: (page: number) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [windowRange, setWindowRange] = useState({ from: 0, to: 2 });
  const [reading, setReading] = useState(page);
  const pageWidth = Math.max(280, Math.min(width - 24, 820));
  const stride = Math.round(pageWidth * (841.92 / 595.32)) + 16;
  const count = span.end - span.start + 1;

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => setWidth(scroller.clientWidth));
    observer.observe(scroller);
    setWidth(scroller.clientWidth);
    return () => observer.disconnect();
  }, []);

  const reveal = useCallback(
    (scroller: HTMLDivElement) => {
      const phone = scroller.clientWidth < 800;
      const first = Math.max(0, Math.floor(scroller.scrollTop / stride) - (phone ? 0 : 1));
      const visible = Math.ceil(scroller.clientHeight / stride) + (phone ? 1 : 2);
      const from = first;
      const to = Math.min(count - 1, first + visible);
      setWindowRange((current) => (current.from === from && current.to === to ? current : { from, to }));
      const next = span.start + Math.min(count - 1, Math.max(0, Math.round(scroller.scrollTop / stride)));
      onPage(next);
    },
    [count, onPage, span.start, stride],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => setReading(page), 450);
    return () => window.clearTimeout(timer);
  }, [page]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || width === 0) return;
    scroller.scrollTop = (page - span.start) * stride;
    reveal(scroller);
  }, [scrollKey, span.start, span.end, stride, width]);

  const pages: number[] = [];
  for (let indexInSpan = windowRange.from; indexInSpan <= windowRange.to; indexInSpan += 1) {
    pages.push(span.start + indexInSpan);
  }

  return (
    <div
      ref={scrollerRef}
      className="min-h-0 flex-1 touch-pan-y overflow-auto overscroll-contain bg-gray-100"
      onScroll={(event) => reveal(event.currentTarget)}
    >
      <div className="relative" style={{ height: count * stride }}>
        {width > 0
          ? pages.map((pageNumber) => (
              <div
                key={pageNumber}
                className="absolute left-0 right-0 flex justify-center pt-3"
                style={{ top: (pageNumber - span.start) * stride }}
              >
                <ManualPageView
                  pdf={pdf}
                  pageNumber={pageNumber}
                  width={pageWidth}
                  index={index}
                  onOpen={onOpen}
                  sharp={pageNumber === reading}
                />
              </div>
            ))
          : null}
      </div>
    </div>
  );
}

export function SubaruManualClient() {
  const searchParams = useSearchParams();
  const dtcParam = (searchParams.get("dtc") || "").toUpperCase();
  const procedureParam = (searchParams.get("procedure") || "").trim();
  const rawKind = searchParams.get("kind");
  const kindParam: ManualProcedureKind | null =
    rawKind === "work-support" || rawKind === "active-test" || rawKind === "cancel-code" ? rawKind : null;
  const moduleParam = searchParams.get("module");
  const vinParam = searchParams.get("vin");

  const [status, setStatus] = useState<ManualIndexStatus | null>(null);
  const [index, setIndex] = useState<ManualIndex | null>(null);
  const [headerSections, setHeaderSections] = useState<SectionRecord[]>([]);
  const [headersLoaded, setHeadersLoaded] = useState(false);
  const [headerNote, setHeaderNote] = useState("");
  const [query, setQuery] = useState("");
  const [tocOpen, setTocOpen] = useState(false);
  const [bannerExpanded, setBannerExpanded] = useState(false);
  const [bannerHidden, setBannerHidden] = useState(false);
  const [pdfReady, setPdfReady] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const [nav, setNav] = useState<{ span: PageSpan; page: number; key: number } | null>(null);
  const pdfRef = useRef<PdfDoc | null>(null);
  const jumpedRef = useRef(false);
  const historyLock = useRef(false);
  const pageTimer = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const pull = async () => {
      const response = await fetch("/api/subaru-manual/index", { cache: "no-store" });
      const body = (await response.json()) as ManualIndexStatus;
      if (cancelled) return;
      setStatus(body);
      if (body.status === "ready") {
        setIndex(body.index);
        return;
      }
      timer = window.setTimeout(() => void pull(), 1200);
    };
    void pull();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!index) return;
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    (async () => {
      await initPdfWorker();
      const pdfjs = await import("pdfjs-dist");
      const head = await fetch("/api/subaru-manual/pdf", { method: "HEAD", cache: "no-store" });
      if (!head.ok) throw new Error("Нет доступа к страницам мануала");
      const length = Number(head.headers.get("Content-Length"));
      if (!Number.isFinite(length) || length < 1) throw new Error("Не удалось узнать размер мануала");
      const transport = new pdfjs.PDFDataRangeTransport(length, null);
      let inFlight = 0;
      const pendingRanges: Array<[number, number]> = [];
      const pullRange = (begin: number, end: number, attempt = 0) => {
        inFlight += 1;
        void fetch("/api/subaru-manual/pdf", {
          headers: { Range: `bytes=${begin}-${end - 1}` },
          credentials: "same-origin",
        })
          .then(async (response) => {
            if (!response.ok) throw new Error("chunk");
            transport.onDataRange(begin, new Uint8Array(await response.arrayBuffer()));
            if (!cancelled) setViewError(null);
          })
          .catch(() => {
            if (cancelled) return;
            if (attempt < 1) {
              window.setTimeout(() => pullRange(begin, end, attempt + 1), 300);
              return;
            }
            if (!pdfRef.current) setViewError("Страница главы недоступна");
          })
          .finally(() => {
            inFlight -= 1;
            const next = pendingRanges.shift();
            if (next) pullRange(next[0], next[1]);
          });
      };
      transport.requestDataRange = (begin, end) => {
        if (inFlight >= 2) pendingRanges.push([begin, end]);
        else pullRange(begin, end);
      };
      const loading = pdfjs.getDocument({
        range: transport,
        disableAutoFetch: true,
        disableStream: true,
        disableFontFace: true,
        rangeChunkSize: 65536,
      });
      task = loading;
      const pdf = (await loading.promise) as unknown as PdfDoc;
      if (cancelled) {
        await task.destroy();
        return;
      }
      pdfRef.current = pdf;
      setPdfReady(true);
      setViewError(null);
    })().catch((error: unknown) => {
      if (!cancelled) setViewError(error instanceof Error ? error.message : "Не удалось открыть PDF");
    });
    return () => {
      cancelled = true;
      pdfRef.current = null;
      void task?.destroy();
    };
  }, [index]);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const pull = async () => {
      const response = await fetch("/api/subaru-manual/headers", { cache: "no-store" });
      const body = (await response.json()) as {
        status?: string;
        scanned?: number;
        total?: number;
        sections?: SectionRecord[];
      };
      if (cancelled) return;
      const next = body.sections ?? [];
      setHeaderSections((prev) => {
        if (prev.length === next.length && prev.at(-1)?.page === next.at(-1)?.page && prev[0]?.page === next[0]?.page) {
          return prev;
        }
        return next;
      });
      setHeadersLoaded(true);
      if (body.status === "building") {
        setHeaderNote(body.total ? `Разделы ${body.scanned ?? 0}/${body.total}` : "Читаю разделы мануала");
        timer = window.setTimeout(() => void pull(), 3000);
        return;
      }
      setHeaderNote("");
    };
    void pull();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const viewIndex = useMemo(() => {
    if (!index) return null;
    if (headerSections.length === 0) return index;
    const merged = new Map<string, SectionRecord>();
    for (const section of [...index.sections, ...headerSections]) {
      const key = `${section.chapter}\u0000${section.section}`.toUpperCase();
      const prev = merged.get(key);
      if (!prev || section.page < prev.page) merged.set(key, section);
    }
    return { ...index, sections: [...merged.values()].sort((a, b) => a.page - b.page) };
  }, [index, headerSections]);

  const spans = useMemo(
    () => (viewIndex ? outlineSpans(viewIndex.outline, viewIndex.pageCount) : []),
    [viewIndex],
  );

  const show = useCallback((span: PageSpan, at: number, closeToc = false, mode: "push" | "replace" = "replace") => {
    const total = viewIndex?.pageCount ?? at;
    const start = Math.min(Math.max(1, span.start), total);
    const end = Math.min(Math.max(start, span.end), total);
    const page = Math.min(Math.max(start, at), end);
    setNav((current) => ({ span: { start, end, title: span.title }, page, key: (current?.key ?? 0) + 1 }));
    if (closeToc) setTocOpen(false);
    if (!historyLock.current) rememberPage(page, mode);
  }, [viewIndex?.pageCount]);

  const openChapter = useCallback((span: PageSpan) => show(span, span.start, true, "push"), [show]);

  const openPlace = useCallback((at: number) => {
    if (!viewIndex) return;
    const place = readingSpan(viewIndex.outline, viewIndex.sections, at, viewIndex.pageCount, viewIndex.dtcs);
    show(place, at, true, "push");
  }, [show, viewIndex]);

  const goTo = useCallback((at: number) => {
    if (!viewIndex || !nav) return;
    if (at >= nav.span.start && at <= nav.span.end) {
      show(nav.span, at);
      return;
    }
    const chapter = spanContaining(spans, at) ?? { start: at, end: at, title: "" };
    show(chapter, at);
  }, [nav, show, spans, viewIndex]);

  const notePage = useCallback((at: number) => {
    setNav((current) => (current && current.page !== at ? { ...current, page: at } : current));
    window.clearTimeout(pageTimer.current);
    pageTimer.current = window.setTimeout(() => rememberPage(at, "replace"), 400);
  }, []);

  useEffect(() => {
    if (dtcParam) setQuery(dtcParam);
  }, [dtcParam]);

  useEffect(() => {
    if (!viewIndex || jumpedRef.current) return;
    if (procedureParam && !dtcParam && !headersLoaded) return;
    if (dtcParam) {
      const hits = rankDtcHits(viewIndex.dtcs, { code: dtcParam, module: moduleParam, vin: vinParam });
      if (hits[0]) openPlace(hits[0].page);
    } else if (procedureParam) {
      const hits = rankProcedureHits(viewIndex, {
        procedure: procedureParam,
        kind: kindParam,
        module: moduleParam,
        vin: vinParam,
      });
      if (hits[0]) {
        if (hits[0].kind === "outline") {
          const chapter = spanContaining(spans, hits[0].page) ?? { start: hits[0].page, end: hits[0].page, title: hits[0].title };
          show(chapter, hits[0].page);
        } else {
          openPlace(hits[0].page);
        }
      } else {
        const chapter = spanContaining(spans, 1) ?? { start: 1, end: 1, title: "" };
        show(chapter, 1);
      }
    } else {
      const requested = Number(searchParams.get("page") || "1");
      const page = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1;
      const chapter = spanContaining(spans, page) ?? { start: page, end: page, title: "" };
      show(chapter, page);
    }
    jumpedRef.current = true;
  }, [viewIndex, spans, dtcParam, procedureParam, kindParam, headersLoaded, moduleParam, vinParam, searchParams, openPlace, show]);

  useEffect(() => {
    if (!viewIndex) return;
    const onPop = () => {
      const requested = Number(new URL(window.location.href).searchParams.get("page") || "1");
      const page = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1;
      const chapter = spanContaining(spans, page) ?? { start: page, end: page, title: "" };
      historyLock.current = true;
      show(chapter, page, false, "replace");
      historyLock.current = false;
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.clearTimeout(pageTimer.current);
    };
  }, [viewIndex, spans, show]);

  const page = nav?.page ?? 1;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (event.key === "ArrowRight") goTo(page + 1);
      if (event.key === "ArrowLeft") goTo(page - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, page]);

  useEffect(() => {
    const current = document.querySelector<HTMLElement>("[data-current='true']");
    current?.scrollIntoView({ block: "nearest" });
  }, [page, index]);

  const dtcHits = useMemo(() => {
    if (!viewIndex || !dtcParam) return [];
    return rankDtcHits(viewIndex.dtcs, { code: dtcParam, module: moduleParam, vin: vinParam });
  }, [viewIndex, dtcParam, moduleParam, vinParam]);

  const procedureHits = useMemo(() => {
    if (!viewIndex || !procedureParam || dtcParam) return [];
    return rankProcedureHits(viewIndex, {
      procedure: procedureParam,
      kind: kindParam,
      module: moduleParam,
      vin: vinParam,
    });
  }, [viewIndex, procedureParam, dtcParam, kindParam, moduleParam, vinParam]);

  const results = useMemo(() => (viewIndex ? searchManual(viewIndex, query) : []), [viewIndex, query]);

  const diagHref = "/tools/obd-diag";

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-11 sm:h-14 shrink-0 items-center gap-2 sm:gap-3 border-b border-gray-200 bg-white px-2.5 sm:px-4">
        <QHubBrandLink />
        <div className="min-w-0">
          <div className="truncate text-xs sm:text-sm font-semibold">Мануал Outback 2024</div>
          <div className="hidden sm:block truncate text-[11px] text-gray-500">repair + wiring</div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-semibold text-gray-800 lg:hidden"
            onClick={() => setTocOpen((open) => !open)}
          >
            Оглавление
          </button>
          <Link
            href={diagHref}
            className="rounded-lg border border-gray-900 bg-gray-900 px-2.5 py-1 text-xs font-semibold text-white"
          >
            Диагностика
          </Link>
        </div>
      </header>

      {!index ? (
        <StatusPanel status={status} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside
            className={`${tocOpen ? "absolute inset-x-0 bottom-0 top-14 z-20 flex" : "hidden"} w-full flex-col border-r border-gray-200 bg-white lg:static lg:flex lg:w-80`}
          >
            <div className="border-b border-gray-100 p-3">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Код DTC или раздел"
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-gray-400"
              />
              <p className="mt-2 text-[11px] text-gray-500">
                {index.dtcs.length} процедур DTC · {viewIndex?.sections.length ?? index.sections.length} разделов
                {headerNote ? ` · ${headerNote}` : ""}
              </p>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-2">
              {query.trim().length >= 2 ? (
                <ul className="space-y-1">
                  {results.length === 0 ? (
                    <li className="px-2 py-3 text-xs text-gray-500">Ничего не найдено</li>
                  ) : (
                    results.map((hit) => (
                      <li key={`${hit.kind}-${hit.page}-${hit.title}`}>
                        <button
                          type="button"
                          onClick={() => (hit.kind === "outline" ? goTo(hit.page) : openPlace(hit.page))}
                          className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-gray-50"
                        >
                          <div className="text-xs font-medium text-gray-900">{hit.title}</div>
                          <div className="text-[11px] text-gray-500">
                            стр. {hit.page}
                            {hit.subtitle ? ` · ${hit.subtitle}` : ""}
                          </div>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              ) : (
                <ul className="space-y-1">
                  {index.outline.map((node, indexInRoot) => {
                    const next = index.outline.slice(indexInRoot + 1).find((item) => item.page != null)?.page ?? null;
                    return (
                      <TocNode
                        key={`${node.title}-${indexInRoot}`}
                        node={node}
                        nextPage={next}
                        page={page}
                        pageCount={index.pageCount}
                        path={String(indexInRoot)}
                        onOpen={openChapter}
                        stayCollapsed={/getting started/i.test(node.title)}
                      />
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>

          <main className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-1.5 sm:gap-2 border-b border-gray-200 bg-white px-2.5 sm:px-3 py-1.5">
              <button type="button" onClick={() => goTo(page - 1)} className="shrink-0 rounded-lg border border-gray-200 px-2 sm:px-2.5 py-1 text-xs font-semibold">
                ←
              </button>
              <form
                className="flex shrink-0 items-center gap-1 text-xs"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  goTo(Number(data.get("page") || page));
                }}
              >
                <input
                  name="page"
                  key={page}
                  defaultValue={page}
                  inputMode="numeric"
                  className="w-14 sm:w-16 rounded-lg border border-gray-200 px-1.5 sm:px-2 py-1 text-center font-mono"
                />
                <span className="text-gray-500">/ {index.pageCount}</span>
              </form>
              <button type="button" onClick={() => goTo(page + 1)} className="shrink-0 rounded-lg border border-gray-200 px-2 sm:px-2.5 py-1 text-xs font-semibold">
                →
              </button>
              <span className="min-w-0 flex-1 truncate text-[11px] text-gray-500">
                {nav ? `${nav.span.title} · стр. ${nav.span.start}–${nav.span.end}` : "Открываю главу"}
              </span>
              {viewError ? <span className="shrink-0 text-[11px] text-red-700">{viewError}</span> : null}
            </div>

            {dtcParam && !bannerHidden ? (
              <div className="shrink-0 border-b border-blue-100 bg-blue-50 px-2.5 sm:px-3 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate text-xs font-semibold text-blue-950">
                    Код {dtcParam}
                    {moduleParam ? ` · ${moduleParam}` : ""}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {dtcHits.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => setBannerExpanded((v) => !v)}
                        className="rounded-md border border-blue-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-blue-900"
                      >
                        {bannerExpanded ? "Скрыть ▴" : `Разделы (${Math.min(dtcHits.length, 6)}) ▾`}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label="Закрыть панель кода"
                      onClick={() => setBannerHidden(true)}
                      className="rounded-md px-1.5 py-0.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {dtcHits.length === 0 ? (
                  <p className="mt-1 text-[11px] text-blue-900">
                    В указателе мануала нет отдельной процедуры для этого кода. Поиск по оглавлению слева.
                  </p>
                ) : bannerExpanded ? (
                  <div className="mt-1.5 max-h-44 overflow-y-auto flex flex-col sm:flex-row sm:flex-wrap gap-1">
                    {dtcHits.slice(0, 6).map((hit) => (
                      <button
                        key={`${hit.chapter}-${hit.page}`}
                        type="button"
                        onClick={() => {
                          openPlace(hit.page);
                          setBannerExpanded(false);
                        }}
                        className={`rounded-md border px-2 py-1 text-left text-[11px] ${
                          hit.page === page
                            ? "border-blue-700 bg-blue-700 text-white"
                            : "border-blue-200 bg-white text-blue-900"
                        }`}
                      >
                        <span className="font-semibold">{hit.chapter}</span>
                        <span className="mt-0.5 block">{hit.title} · стр. {hit.page}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {!dtcParam && procedureParam && !bannerHidden ? (
              <div className="shrink-0 border-b border-emerald-100 bg-emerald-50 px-2.5 sm:px-3 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate text-xs font-semibold text-emerald-950">
                    {procedureParam}
                    {moduleParam ? ` · ${moduleParam}` : ""}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {procedureHits.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => setBannerExpanded((v) => !v)}
                        className="rounded-md border border-emerald-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-950"
                      >
                        {bannerExpanded ? "Скрыть ▴" : `Разделы (${Math.min(procedureHits.length, 6)}) ▾`}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label="Закрыть панель процедуры"
                      onClick={() => setBannerHidden(true)}
                      className="rounded-md px-1.5 py-0.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {procedureHits.length === 0 ? (
                  <p className="mt-1 text-[11px] text-emerald-900">
                    В указателе мануала не найден точный раздел для этой процедуры. Используйте поиск слева.
                  </p>
                ) : bannerExpanded ? (
                  <div className="mt-1.5 max-h-44 overflow-y-auto flex flex-col sm:flex-row sm:flex-wrap gap-1">
                    {procedureHits.slice(0, 6).map((hit) => (
                      <button
                        key={`${hit.kind}-${hit.page}-${hit.title}`}
                        type="button"
                        onClick={() => {
                          if (hit.kind === "outline") goTo(hit.page);
                          else openPlace(hit.page);
                          setBannerExpanded(false);
                        }}
                        className={`rounded-md border px-2 py-1 text-left text-[11px] ${
                          hit.page === page
                            ? "border-emerald-700 bg-emerald-700 text-white"
                            : "border-emerald-200 bg-white text-emerald-950 hover:bg-emerald-100/60"
                        }`}
                      >
                        <span className="font-semibold">{hit.subtitle || hit.title}</span>
                        <span className="mt-0.5 block">
                          {hit.title} · стр. {hit.page}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {pdfReady && pdfRef.current && nav && viewIndex ? (
              <ChapterView
                pdf={pdfRef.current}
                span={nav.span}
                page={nav.page}
                scrollKey={nav.key}
                index={viewIndex}
                onPage={notePage}
                onOpen={openPlace}
              />
            ) : (
              <div className="grid flex-1 place-items-center text-sm text-gray-500">Открываю страницы главы…</div>
            )}
          </main>
        </div>
      )}
    </div>
  );
}

function StatusPanel({ status }: { status: ManualIndexStatus | null }) {
  const phase = status?.status === "building" ? status : null;
  const percent = phase && phase.total > 0 ? Math.round((phase.scanned / phase.total) * 100) : 0;
  return (
    <div className="mx-auto max-w-lg px-4 py-16">
      <h1 className="text-lg font-semibold">Мануал Outback 2024</h1>
      {status?.status === "missing" ? (
        <p className="mt-3 text-sm text-gray-600">
          PDF не найден по пути {status.path}. Положите файл на место или укажите путь в переменной SUBARU_MANUAL_PDF.
        </p>
      ) : status?.status === "error" ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-red-700">{status.message}</p>
          <button
            type="button"
            onClick={() => {
              window.location.href = manualHref();
              void fetch("/api/subaru-manual/index?rebuild=1");
            }}
            className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white"
          >
            Повторить
          </button>
        </div>
      ) : (
        <div className="mt-4">
          <p className="text-sm text-gray-600">
            Собираю оглавление и процедуры DTC, чтобы ссылки в тексте открывали нужный раздел.
            {phase ? ` ${phase.scanned} / ${phase.total || "…"}` : ""}
          </p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-gray-200">
            <div className="h-full bg-blue-600" style={{ width: `${percent}%` }} />
          </div>
        </div>
      )}
      <Link href="/tools/obd-diag" className="mt-6 inline-block text-sm font-medium text-blue-800">
        ← К диагностике
      </Link>
    </div>
  );
}

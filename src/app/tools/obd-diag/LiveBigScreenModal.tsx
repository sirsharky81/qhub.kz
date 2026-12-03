"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useScreenWakeLock } from "@/lib/obd/use-screen-wake-lock";
import type { LiveMetricCard } from "./LiveMetricCards";

interface LiveBigScreenModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string | null;
  items: LiveMetricCard[];
  liveActive: boolean;
  canToggleLive?: boolean;
  onToggleLive?: () => void;
  /** Optional quick filter toggle (e.g. ★ pinned vs All in OBD2 Live). */
  filterToggle?: {
    active: boolean;
    labelActive: string;
    labelInactive: string;
    onToggle: () => void;
  } | null;
}

function isCompactNumericValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "—" || trimmed === "-") return true;
  return /^[-+]?\d+(?:[.,]\d+)?$/.test(trimmed);
}

function gridLayoutForCount(count: number): {
  gridClass: string;
  fillViewport: boolean;
  labelClass: string;
  unitClass: string;
  cardPadding: string;
} {
  if (count <= 2) {
    return {
      gridClass: "grid-cols-1 sm:grid-cols-2",
      fillViewport: true,
      labelClass: "text-sm sm:text-base",
      unitClass: "text-lg sm:text-2xl",
      cardPadding: "p-4 sm:p-6",
    };
  }
  if (count <= 4) {
    return {
      gridClass: "grid-cols-2",
      fillViewport: true,
      labelClass: "text-xs sm:text-sm",
      unitClass: "text-sm sm:text-xl",
      cardPadding: "p-3.5 sm:p-5",
    };
  }
  if (count <= 6) {
    return {
      gridClass: "grid-cols-2 sm:grid-cols-3",
      fillViewport: true,
      labelClass: "text-xs sm:text-sm",
      unitClass: "text-xs sm:text-lg",
      cardPadding: "p-3 sm:p-4",
    };
  }
  return {
    gridClass: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4",
    fillViewport: false,
    labelClass: "text-[11px] sm:text-xs",
    unitClass: "text-xs sm:text-sm",
    cardPadding: "p-3 sm:p-3.5",
  };
}

function valueSizeClass(value: string, count: number): string {
  const trimmed = value.trim();
  const numeric = isCompactNumericValue(trimmed);
  if (!numeric) {
    if (trimmed.length > 16) return "text-sm sm:text-base leading-snug break-words";
    return "text-base sm:text-xl leading-snug break-words";
  }
  if (trimmed.length >= 8) {
    return count <= 4 ? "text-2xl sm:text-4xl" : "text-xl sm:text-2xl";
  }
  if (count <= 2) return "text-5xl sm:text-7xl lg:text-8xl";
  if (count <= 4) return "text-3xl sm:text-5xl lg:text-6xl";
  if (count <= 6) return "text-2xl sm:text-4xl lg:text-5xl";
  return "text-2xl sm:text-3xl lg:text-4xl";
}

export function LiveBigScreenModal({
  open,
  onClose,
  title,
  subtitle,
  items,
  liveActive,
  canToggleLive = false,
  onToggleLive,
  filterToggle,
}: LiveBigScreenModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [isBrowserFs, setIsBrowserFs] = useState(false);
  const [fsSupported, setFsSupported] = useState(false);

  useScreenWakeLock(open);

  useEffect(() => {
    setMounted(true);
    if (typeof document === "undefined") return;
    setFsSupported(Boolean(document.fullscreenEnabled));
    const onFsChange = () => {
      setIsBrowserFs(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.fullscreenElement) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, [open, onClose]);

  if (!open || !mounted || typeof document === "undefined") return null;

  const toggleBrowserFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      }
    } catch {
      /* Overlay remains full-viewport even if Fullscreen API is unavailable */
    }
  };

  const handleClose = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    onClose();
  };

  const layout = gridLayoutForCount(items.length);

  return createPortal(
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[9999] flex h-[100dvh] max-h-[100dvh] w-screen flex-col overflow-hidden bg-slate-950 text-white select-none"
      style={{
        paddingTop: "env(safe-area-inset-top)",
      }}
    >
      {/* Compact top cockpit bar */}
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-3 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
              liveActive
                ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                : "bg-slate-800 text-slate-400"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                liveActive ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
              }`}
            />
            {liveActive ? "LIVE" : "ПАУЗА"}
          </span>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold text-white sm:text-base">{title}</div>
            {subtitle ? (
              <div className="hidden truncate text-[11px] text-slate-400 sm:block">{subtitle}</div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:gap-2">
          {filterToggle ? (
            <button
              type="button"
              onClick={filterToggle.onToggle}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                filterToggle.active
                  ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200"
                  : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
              }`}
            >
              {filterToggle.active ? filterToggle.labelActive : filterToggle.labelInactive}
            </button>
          ) : null}

          {onToggleLive ? (
            <button
              type="button"
              disabled={!canToggleLive && !liveActive}
              onClick={onToggleLive}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold text-white transition disabled:opacity-40 ${
                liveActive
                  ? "bg-amber-600 hover:bg-amber-500"
                  : "bg-emerald-600 hover:bg-emerald-500"
              }`}
            >
              {liveActive ? "Стоп" : "Старт"}
            </button>
          ) : null}

          {fsSupported ? (
            <button
              type="button"
              onClick={() => void toggleBrowserFullscreen()}
              className="hidden rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 sm:inline-flex"
            >
              {isBrowserFs ? "Окно" : "⛶ Экран"}
            </button>
          ) : null}

          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
          >
            ✕ Закрыть
          </button>
        </div>
      </header>

      {/* Scrollable gauge viewport: fits up to 6 cards cleanly in view, scrolls vertically when more */}
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y px-3 py-3 sm:px-5 sm:py-4"
        style={{
          WebkitOverflowScrolling: "touch",
          paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
          paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
          paddingRight: "max(0.75rem, env(safe-area-inset-right))",
        }}
      >
        {items.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">
            Нет выбранных параметров для отображения.
          </div>
        ) : (
          <ul
            className={`grid gap-2.5 sm:gap-3.5 ${layout.gridClass} ${
              layout.fillViewport ? "min-h-full auto-rows-fr" : "auto-rows-auto"
            }`}
          >
            {items.map((item) => (
              <li
                key={item.id}
                onClick={item.onToggleSelect}
                className={`flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border ${layout.cardPadding} ${
                  item.onToggleSelect ? "cursor-pointer" : ""
                } ${
                  item.selected
                    ? "border-emerald-500/60 bg-slate-900/95 ring-1 ring-emerald-500/30"
                    : "border-slate-800 bg-slate-900/80"
                }`}
              >
                <div className="flex min-w-0 items-start justify-between gap-1.5">
                  <span
                    className={`min-w-0 line-clamp-2 font-medium leading-snug text-slate-300 ${layout.labelClass}`}
                  >
                    {item.label}
                  </span>
                  {item.selected ? (
                    <span className="shrink-0 text-xs text-emerald-400">★</span>
                  ) : null}
                </div>

                <div className="my-1.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 sm:my-2">
                  <span
                    className={`min-w-0 font-bold tracking-tight tabular-nums text-white ${valueSizeClass(
                      item.value,
                      items.length,
                    )}`}
                  >
                    {item.value}
                  </span>
                  {item.unit ? (
                    <span className={`shrink-0 font-medium text-emerald-400 ${layout.unitClass}`}>
                      {item.unit}
                    </span>
                  ) : null}
                </div>

                <div className="min-h-[1rem] truncate font-mono text-[11px] tabular-nums text-slate-400 sm:text-xs">
                  {item.minText != null &&
                  item.maxText != null &&
                  item.minText !== item.maxText
                    ? `мин ${item.minText} · макс ${item.maxText}`
                    : ""}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>,
    document.body,
  );
}

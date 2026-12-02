"use client";

import { useEffect } from "react";

/**
 * Tiny 1-frame silent MP4 fallback for iOS WKWebView browsers (such as Bluefy)
 * where `navigator.wakeLock` may be unavailable or blocked.
 */
const SILENT_VIDEO_DATA_URI =
  "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAAu1tZGF0AAACrgYF//+q3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE0OCByMjc5NSA2YThhOWI2IC0gSC4yNjQvTVBFRy00 AVCIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDE3IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhtZSBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OHZjPTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz02IGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBubj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0yNSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfTG9va2FoZWFkPTQwIHJjPWcrfG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAD2WIhAA7//728P4FNjuZ5AAAAM5tbm92AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAABAEAAAE _______________8BAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAA7h0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAABAAAAAAAAAAAAAAAAAAAAQAAAAAABAAABAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAAD6AAAAAAAAAABAAAAAiaFtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAACgAAAAEAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAATcbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHNlZgAAAAAAAAABAAAADHVybCAAAAABAAADnHN0YmwAAACcc3RzZAAAAAAAAAABAAAAjGF2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABj//AAAALmF2Y0MBZAAK/+EAGGdkAAqs2UCQEmhAAAADAEAAAAoDxYtlgAEABGjLg8sgAAAAFHBhc3AAAABBAAAAMAAAABhzdHRzAAAAAAAAAAEAAAABAAAD6AAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAABAAAAAQAAABRzdHN6AAAAAAAAAAMcAAAAAQAAABRzdGNvAAAAAAAAAAEAAAAwAAAAGHVkdGEAAAAQbWV0YQAAAAAAAAAB";

/**
 * Keeps the mobile/desktop screen awake while live OBD-II or ECU Data Monitor
 * polling is active. Automatically re-acquires the Wake Lock when returning to the tab.
 */
export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    let cancelled = false;
    let sentinel: WakeLockSentinel | null = null;
    let fallbackVideo: HTMLVideoElement | null = null;

    const stopFallbackVideo = () => {
      if (!fallbackVideo) return;
      try {
        fallbackVideo.pause();
        fallbackVideo.removeAttribute("src");
        fallbackVideo.load();
        fallbackVideo.remove();
      } catch {
        /* ignore */
      }
      fallbackVideo = null;
    };

    const startFallbackVideo = () => {
      if (cancelled || fallbackVideo || typeof document === "undefined") return;
      try {
        const video = document.createElement("video");
        video.setAttribute("playsinline", "");
        video.setAttribute("muted", "");
        video.muted = true;
        video.loop = true;
        video.src = SILENT_VIDEO_DATA_URI;
        video.style.position = "fixed";
        video.style.width = "1px";
        video.style.height = "1px";
        video.style.opacity = "0";
        video.style.pointerEvents = "none";
        video.style.bottom = "0";
        video.style.right = "0";
        document.body.appendChild(video);
        fallbackVideo = video;
        void video.play().catch(() => {
          stopFallbackVideo();
        });
      } catch {
        stopFallbackVideo();
      }
    };

    const acquire = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if ("wakeLock" in navigator && navigator.wakeLock?.request) {
        try {
          await sentinel?.release().catch(() => {});
          if (cancelled) return;
          const next = await navigator.wakeLock.request("screen");
          if (cancelled) {
            void next.release().catch(() => {});
            return;
          }
          sentinel = next;
          next.addEventListener("release", () => {
            if (!cancelled && document.visibilityState === "visible") {
              void acquire();
            }
          });
          return;
        } catch {
          /* Fall back to inline muted video on restricted WebViews (e.g. Bluefy iOS) */
        }
      }
      startFallbackVideo();
    };

    const onVisibilityChange = () => {
      if (!cancelled && document.visibilityState === "visible") {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
      stopFallbackVideo();
    };
  }, [active]);
}

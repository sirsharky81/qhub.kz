"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { fetchAccessCheck } from "@/lib/messenger/client";
import { maskPhone } from "@/lib/messenger/phone-format";

export function ManualAccessGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [phase, setPhase] = useState<"checking" | "login" | "denied" | "ready">("checking");
  const [phone, setPhone] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchAccessCheck()
      .then(async (session) => {
        if (!active) return;
        if (!session.messengerLoggedIn || !session.phone) {
          setPhone(null);
          setPhase("login");
          return;
        }
        setPhone(session.phone);
        const access = await fetch("/api/subaru-manual/access", { cache: "no-store" });
        if (!active) return;
        setPhase(access.ok ? "ready" : "denied");
      })
      .catch(() => {
        if (!active) return;
        setPhone(null);
        setPhase("login");
      });
    return () => {
      active = false;
    };
  }, []);

  if (phase === "checking") {
    return (
      <div className="flex min-h-[60dvh] items-center justify-center text-sm text-gray-500">
        Проверка входа по номеру телефона…
      </div>
    );
  }

  if (phase === "denied") {
    return (
      <div className="flex min-h-[70dvh] items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm">
          <div className="inline-flex rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">
            Нет доступа
          </div>
          <h1 className="text-lg font-bold text-gray-900">Мануал закрыт для этого номера</h1>
          <p className="text-sm leading-relaxed text-gray-600">
            Вы вошли как <span className="font-mono font-semibold">{phone ? maskPhone(phone) : ""}</span>, но
            этого номера нет в списке допуска. Администратор добавляет телефон на вкладке «Мануал».
          </p>
          <Link href="/tools/obd-diag" className="inline-block text-sm font-medium text-blue-800">
            ← К диагностике
          </Link>
        </div>
      </div>
    );
  }

  if (phase === "login") {
    return (
      <div className="flex min-h-[70dvh] items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-gray-200 bg-white p-6 text-center shadow-sm">
          <div className="inline-flex rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">
            Защищённый сервис QHub
          </div>
          <h1 className="text-lg font-bold text-gray-900">Subaru Repair Manual</h1>
          <p className="text-sm leading-relaxed text-gray-600">
            Мануал открывается по главам. Войти можно по номеру телефона, который администратор добавил в
            доступ.
          </p>
          <button
            type="button"
            onClick={() => {
              const next = `${window.location.pathname}${window.location.search}`;
              router.push(`/tools/messenger/login?next=${encodeURIComponent(next)}`);
            }}
            className="w-full rounded-xl bg-gray-900 px-4 py-3 text-sm font-semibold text-white transition hover:bg-gray-800"
          >
            Войти по номеру телефона
          </button>
          <Link href="/tools/obd-diag" className="inline-block text-sm font-medium text-blue-800">
            ← К диагностике
          </Link>
        </div>
      </div>
    );
  }

  return children;
}

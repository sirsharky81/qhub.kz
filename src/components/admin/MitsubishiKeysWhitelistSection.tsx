"use client";

import { useCallback, useEffect, useState } from "react";
import type { MitsubishiKeysAccessStatus, MitsubishiKeysWhitelistEntry } from "@/lib/mitsubishi-keys/access";

function maskPhone(phone: string): string {
  if (phone.length < 7) return phone;
  return `${phone.slice(0, 5)} *** ${phone.slice(-4)}`;
}

export function MitsubishiKeysWhitelistSection() {
  const [entries, setEntries] = useState<MitsubishiKeysWhitelistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (withSpinner = true) => {
    if (withSpinner) setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/mitsubishi-keys/whitelist", { cache: "no-store" });
      if (!res.ok) throw new Error("Не удалось загрузить список");
      const data = (await res.json()) as { entries: MitsubishiKeysWhitelistEntry[] };
      setEntries(data.entries ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка загрузки");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetch("/api/admin/mitsubishi-keys/whitelist", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error("Не удалось загрузить список");
        return (await res.json()) as { entries: MitsubishiKeysWhitelistEntry[] };
      })
      .then((data) => {
        if (active) setEntries(data.entries ?? []);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Ошибка загрузки");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/admin/mitsubishi-keys/whitelist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, note }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? "Не удалось добавить номер");
      return;
    }
    setPhone("");
    setNote("");
    setNotice("Номер добавлен в доступ Mitsubishi Ключи (KOS)");
    await load();
  };

  const setStatus = async (targetPhone: string, status: MitsubishiKeysAccessStatus) => {
    setError(null);
    setNotice(null);
    const res = await fetch("/api/admin/mitsubishi-keys/whitelist", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: targetPhone, status }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? "Не удалось изменить статус");
      return;
    }
    setNotice(status === "active" ? "Доступ включён" : "Доступ заблокирован");
    await load();
  };

  const handleDelete = async (targetPhone: string) => {
    setError(null);
    setNotice(null);
    const res = await fetch("/api/admin/mitsubishi-keys/whitelist", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: targetPhone }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? "Не удалось удалить");
      return;
    }
    setNotice("Номер удалён");
    await load();
  };

  return (
    <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4">
      <div>
        <h2 className="text-sm font-semibold text-gray-900">Доступ к прописке ключей Mitsubishi (KOS)</h2>
        <p className="mt-1 text-xs text-gray-500">
          Вкладка «Ключи (KOS)» в Mitsubishi Diagnostics и создание удалённых комнат открываются только авторизованным в
          Messenger номерам из этого списка. Клиент входит в удалённую комнату по коду без номера мастера.
        </p>
      </div>

      {error && (
        <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>
      )}
      {notice && (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {notice}
        </p>
      )}

      <form onSubmit={handleAdd} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex-1 text-xs text-gray-600">
          Номер телефона
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+7 701 000 00 00"
            className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900"
            required
          />
        </label>
        <label className="flex-1 text-xs text-gray-600">
          Заметка
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Мастер, город"
            maxLength={120}
            className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900"
          />
        </label>
        <button
          type="submit"
          className="rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
        >
          Добавить
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-gray-500">Загрузка…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-amber-800">
          Список пуст — вкладка «Ключи (KOS)» сейчас закрыта для всех пользователей.
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-100">
          {entries.map((entry) => (
            <li key={entry.phone} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm font-semibold text-gray-900">{maskPhone(entry.phone)}</p>
                <p className="truncate text-xs text-gray-500">
                  {entry.note || "без заметки"} · {entry.status === "active" ? "допущен" : "заблокирован"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {entry.status === "active" ? (
                  <button
                    type="button"
                    onClick={() => void setStatus(entry.phone, "blocked")}
                    className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900"
                  >
                    Заблокировать
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void setStatus(entry.phone, "active")}
                    className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-900"
                  >
                    Допустить
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDelete(entry.phone)}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-700"
                >
                  Удалить
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

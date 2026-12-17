import type { Metadata } from "next";
import { Suspense } from "react";
import { MitsubishiKeyRoomClient } from "./MitsubishiKeyRoomClient";

export const metadata: Metadata = {
  title: "Комната ключей Mitsubishi — QHub",
  description: "Вход в комнату удалённой прописки ключей Mitsubishi KOS по коду мастера.",
};

export default function MitsubishiKeyRoomPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-md p-6 text-sm text-gray-500">Загрузка комнаты…</div>}>
      <MitsubishiKeyRoomClient />
    </Suspense>
  );
}

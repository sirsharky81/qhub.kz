import type { Metadata } from "next";
import { Suspense } from "react";
import ObdDiagClient from "./ObdDiagClient";

export const metadata: Metadata = {
  title: "Subaru Diagnostics — блоки управления, OBD2 Live и CAN/UDS | QHub",
  description:
    "Диагностика Subaru через vLinker BLE: чтение и сброс ошибок по 40 блокам управления, Data Monitor, сервисные калибровки, OBD2 Live и CAN/UDS.",
  openGraph: {
    title: "Subaru Diagnostics | QHub",
    url: "https://qhub.kz/tools/obd-diag",
    siteName: "QHub",
    locale: "ru_KZ",
    type: "website",
  },
};

export default function ObdDiagPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-gray-50" />}>
      <ObdDiagClient mode="subaru" />
    </Suspense>
  );
}

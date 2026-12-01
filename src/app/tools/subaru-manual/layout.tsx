import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Subaru Repair Manual | QHub",
  description:
    "Мануал Outback 2024: оглавление, схемы и процедуры DTC. Ссылки Ref. to открывают нужный раздел.",
};

export default function SubaruManualLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-dvh bg-gray-50 text-gray-900">{children}</div>;
}

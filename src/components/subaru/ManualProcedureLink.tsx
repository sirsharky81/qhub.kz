import Link from "next/link";
import { manualHref, type ManualProcedureKind } from "@/lib/subaru-manual/links";

export function ManualProcedureLink({
  procedure,
  kind = "work-support",
  module,
  vin,
  label = "Инструкция в мануале (условия и порядок) ↗",
  compact = false,
}: {
  procedure: string;
  kind?: ManualProcedureKind;
  module?: string | null;
  vin?: string | null;
  label?: string;
  compact?: boolean;
}) {
  return (
    <Link
      href={manualHref({ procedure, kind, module, vin })}
      target="_blank"
      rel="noopener noreferrer"
      className={
        compact
          ? "inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-800 hover:bg-blue-100"
          : "inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-900 hover:bg-blue-100"
      }
    >
      {label}
    </Link>
  );
}

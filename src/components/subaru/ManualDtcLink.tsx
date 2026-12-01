import Link from "next/link";
import { manualHref } from "@/lib/subaru-manual/links";

export function ManualDtcLink({
  code,
  module,
  vin,
}: {
  code: string;
  module?: string | null;
  vin?: string | null;
}) {
  return (
    <Link
      href={manualHref({ dtc: code, module, vin })}
      className="inline-flex items-center rounded-md border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800 hover:bg-blue-100"
    >
      Мануал
    </Link>
  );
}

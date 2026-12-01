import { Suspense } from "react";
import { ManualAccessGate } from "./ManualAccessGate";
import { SubaruManualClient } from "./SubaruManualClient";

export default function SubaruManualPage() {
  return (
    <ManualAccessGate>
      <Suspense fallback={<div className="min-h-dvh bg-gray-50" />}>
        <SubaruManualClient />
      </Suspense>
    </ManualAccessGate>
  );
}

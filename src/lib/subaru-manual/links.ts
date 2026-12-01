export function manualHref(options?: {
  dtc?: string | null;
  module?: string | null;
  vin?: string | null;
  page?: number | null;
}): string {
  const params = new URLSearchParams();
  const code = options?.dtc?.trim().toUpperCase();
  if (code) params.set("dtc", code);
  const moduleId = options?.module?.trim();
  if (moduleId) params.set("module", moduleId);
  const vin = options?.vin?.trim().toUpperCase();
  if (vin && vin.length === 17) params.set("vin", vin);
  if (options?.page && options.page > 0) params.set("page", String(options.page));
  const query = params.toString();
  return query ? `/tools/subaru-manual?${query}` : "/tools/subaru-manual";
}

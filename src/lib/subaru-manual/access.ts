import { isValidKzPhone, normalizeKzPhone } from "@/lib/messenger/phone";
import { redisDel, redisGetJson, redisSet } from "@/lib/messenger/redis";

export const SUBARU_MANUAL_WHITELIST_KEY = "qhub:subaru-manual:whitelist";

export type SubaruManualAccessStatus = "active" | "blocked";

export interface SubaruManualWhitelistEntry {
  phone: string;
  addedBy: string;
  addedAt: number;
  status: SubaruManualAccessStatus;
  note: string;
}

const CACHE_TTL_MS = 15_000;
let cache: { at: number; data: Record<string, SubaruManualWhitelistEntry> } | null = null;

export function clearSubaruManualWhitelistCache(): void {
  cache = null;
}

export async function loadSubaruManualWhitelist(): Promise<Record<string, SubaruManualWhitelistEntry>> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
  const data = await redisGetJson<Record<string, SubaruManualWhitelistEntry>>(SUBARU_MANUAL_WHITELIST_KEY);
  const next = data ?? {};
  cache = { at: Date.now(), data: next };
  return next;
}

export async function saveSubaruManualWhitelist(
  data: Record<string, SubaruManualWhitelistEntry>,
): Promise<void> {
  await redisSet(SUBARU_MANUAL_WHITELIST_KEY, JSON.stringify(data));
  cache = { at: Date.now(), data };
}

export async function removeSubaruManualWhitelistEntry(phone: string): Promise<boolean> {
  const all = await loadSubaruManualWhitelist();
  if (!all[phone]) return false;
  delete all[phone];
  if (Object.keys(all).length === 0) {
    await redisDel(SUBARU_MANUAL_WHITELIST_KEY);
    cache = { at: Date.now(), data: {} };
    return true;
  }
  await saveSubaruManualWhitelist(all);
  return true;
}

/** Active whitelist entry only. An empty list or a blocked number is denied. */
export async function isSubaruManualPhoneAllowed(rawPhone: string): Promise<boolean> {
  const phone = normalizeKzPhone(rawPhone);
  if (!isValidKzPhone(phone)) return false;
  const entry = (await loadSubaruManualWhitelist())[phone];
  return entry?.status === "active";
}

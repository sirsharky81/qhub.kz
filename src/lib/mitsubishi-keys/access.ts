import { isValidKzPhone, normalizeKzPhone } from "@/lib/messenger/phone";
import { redisDel, redisGetJson, redisSet } from "@/lib/messenger/redis";

export const MITSUBISHI_KEYS_WHITELIST_KEY = "qhub:mitsubishi-keys:whitelist";

export type MitsubishiKeysAccessStatus = "active" | "blocked";

export interface MitsubishiKeysWhitelistEntry {
  phone: string;
  addedBy: string;
  addedAt: number;
  status: MitsubishiKeysAccessStatus;
  note: string;
}

const CACHE_TTL_MS = 15_000;
let cache: { at: number; data: Record<string, MitsubishiKeysWhitelistEntry> } | null = null;

export function clearMitsubishiKeysWhitelistCache(): void {
  cache = null;
}

export async function loadMitsubishiKeysWhitelist(): Promise<Record<string, MitsubishiKeysWhitelistEntry>> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
  const data = await redisGetJson<Record<string, MitsubishiKeysWhitelistEntry>>(MITSUBISHI_KEYS_WHITELIST_KEY);
  const next = data ?? {};
  cache = { at: Date.now(), data: next };
  return next;
}

export async function saveMitsubishiKeysWhitelist(
  data: Record<string, MitsubishiKeysWhitelistEntry>,
): Promise<void> {
  await redisSet(MITSUBISHI_KEYS_WHITELIST_KEY, JSON.stringify(data));
  cache = { at: Date.now(), data };
}

export async function removeMitsubishiKeysWhitelistEntry(phone: string): Promise<boolean> {
  const all = await loadMitsubishiKeysWhitelist();
  if (!all[phone]) return false;
  delete all[phone];
  if (Object.keys(all).length === 0) {
    await redisDel(MITSUBISHI_KEYS_WHITELIST_KEY);
    cache = { at: Date.now(), data: {} };
    return true;
  }
  await saveMitsubishiKeysWhitelist(all);
  return true;
}

/** Active whitelist entry only. An empty list or a blocked number is denied. */
export async function isMitsubishiKeysPhoneAllowed(rawPhone: string): Promise<boolean> {
  const phone = normalizeKzPhone(rawPhone);
  if (!isValidKzPhone(phone)) return false;
  const entry = (await loadMitsubishiKeysWhitelist())[phone];
  return entry?.status === "active";
}

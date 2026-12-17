import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.mock("@/lib/messenger/redis", () => ({
  redisGetJson: vi.fn(async (key: string) => {
    const raw = store.get(key);
    return raw ? JSON.parse(raw) : null;
  }),
  redisSet: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
  redisDel: vi.fn(async (key: string) => {
    store.delete(key);
  }),
}));

import {
  clearMitsubishiKeysWhitelistCache,
  isMitsubishiKeysPhoneAllowed,
  removeMitsubishiKeysWhitelistEntry,
  saveMitsubishiKeysWhitelist,
} from "../access";

describe("mitsubishi-keys whitelist access", () => {
  beforeEach(() => {
    store.clear();
    clearMitsubishiKeysWhitelistCache();
  });

  it("denies everyone when whitelist is empty", async () => {
    expect(await isMitsubishiKeysPhoneAllowed("+77011234567")).toBe(false);
  });

  it("allows active normalized KZ phone and blocks blocked/removed entries", async () => {
    await saveMitsubishiKeysWhitelist({
      "+77011234567": {
        phone: "+77011234567",
        addedBy: "admin@qhub.kz",
        addedAt: Date.now(),
        status: "active",
        note: "Мастер Алматы",
      },
      "+77029998877": {
        phone: "+77029998877",
        addedBy: "admin@qhub.kz",
        addedAt: Date.now(),
        status: "blocked",
        note: "Blocked",
      },
    });

    expect(await isMitsubishiKeysPhoneAllowed("8 (701) 123-45-67")).toBe(true);
    expect(await isMitsubishiKeysPhoneAllowed("+77029998877")).toBe(false);
    expect(await isMitsubishiKeysPhoneAllowed("invalid")).toBe(false);

    expect(await removeMitsubishiKeysWhitelistEntry("+77011234567")).toBe(true);
    expect(await isMitsubishiKeysPhoneAllowed("+77011234567")).toBe(false);
  });
});

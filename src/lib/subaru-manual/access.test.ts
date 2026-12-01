import { afterEach, describe, expect, it } from "vitest";
import { redisDel } from "@/lib/messenger/redis";
import {
  SUBARU_MANUAL_WHITELIST_KEY,
  clearSubaruManualWhitelistCache,
  isSubaruManualPhoneAllowed,
  loadSubaruManualWhitelist,
  saveSubaruManualWhitelist,
} from "./access";

const phone = "+77071234567";

afterEach(async () => {
  clearSubaruManualWhitelistCache();
  await redisDel(SUBARU_MANUAL_WHITELIST_KEY);
  clearSubaruManualWhitelistCache();
});

describe("subaru manual phone whitelist", () => {
  it("denies every number while the list is empty", async () => {
    expect(await isSubaruManualPhoneAllowed(phone)).toBe(false);
    expect(await isSubaruManualPhoneAllowed("+77070000000")).toBe(false);
  });

  it("allows only an active entry and keeps blocked numbers out", async () => {
    await saveSubaruManualWhitelist({
      [phone]: {
        phone,
        addedBy: "admin@qhub.kz",
        addedAt: 1,
        status: "active",
        note: "мастер",
      },
    });
    expect(await isSubaruManualPhoneAllowed("8 707 123 45 67")).toBe(true);
    expect(await isSubaruManualPhoneAllowed("+77070000000")).toBe(false);

    const all = await loadSubaruManualWhitelist();
    all[phone] = { ...all[phone]!, status: "blocked" };
    await saveSubaruManualWhitelist(all);
    expect(await isSubaruManualPhoneAllowed(phone)).toBe(false);
  });
});

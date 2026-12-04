import { describe, expect, it } from "vitest";
import {
  clearFirstSuccessfulSubaruDtcTarget,
  type SubaruDtcClearSession,
} from "../subaru-clear-dtc";

describe("clearFirstSuccessfulSubaruDtcTarget", () => {
  it("stops after the first successful physical target clear", async () => {
    const calls: Array<{ txHex: string; rxHex: string }> = [];
    const session: SubaruDtcClearSession = {
      async clearModuleDtcsSafe(_protocol, txHex, rxHex) {
        calls.push({ txHex, rxHex });
        return `cleared ${txHex}`;
      },
    };

    const result = await clearFirstSuccessfulSubaruDtcTarget(session, "6", [
      { txHex: "7A3", rxHex: "7AB" },
      { txHex: "7E1", rxHex: "7E9" },
    ]);

    expect(result.target).toEqual({ txHex: "7A3", rxHex: "7AB" });
    expect(calls).toEqual([{ txHex: "7A3", rxHex: "7AB" }]);
  });

  it("falls back to the next candidate only when the first target fails", async () => {
    const calls: string[] = [];
    const session: SubaruDtcClearSession = {
      async clearModuleDtcsSafe(_protocol, txHex) {
        calls.push(txHex);
        if (txHex === "7A3") throw new Error("no response");
        return `cleared ${txHex}`;
      },
    };

    const result = await clearFirstSuccessfulSubaruDtcTarget(session, "6", [
      { txHex: "7A3", rxHex: "7AB" },
      { txHex: "7E1", rxHex: "7E9" },
    ]);

    expect(result.target.txHex).toBe("7E1");
    expect(calls).toEqual(["7A3", "7E1"]);
  });

  it("throws the last target error when every clear attempt fails", async () => {
    const session: SubaruDtcClearSession = {
      async clearModuleDtcsSafe(_protocol, txHex) {
        throw new Error(`failed ${txHex}`);
      },
    };

    await expect(
      clearFirstSuccessfulSubaruDtcTarget(session, "6", [
        { txHex: "7A3", rxHex: "7AB" },
        { txHex: "7E1", rxHex: "7E9" },
      ]),
    ).rejects.toThrow("failed 7E1");
  });
});

import { describe, expect, it } from "vitest";
import {
  decodeFcmAlignment2107,
  FCM_CALIBRATION_MODES,
} from "../mitsubishi-fcm-calibration";

function float32Bytes(value: number): number[] {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, value, false);
  return [...new Uint8Array(buf)];
}

describe("Mitsubishi ACC / FCM Radar Calibration (MSB-16X35-001)", () => {
  it("uses exact MUT-III SE Mode 1/2/3 commands from ACCSFCM_4B080002.exdf", () => {
    expect(FCM_CALIBRATION_MODES.map((m) => [m.mode, m.commandHex])).toEqual([
      [1, "30 01 07 20"],
      [2, "30 01 07 10"],
      [3, "30 01 07 08"],
    ]);
  });

  it("decodes 21 07 completed calibration (0.00 / 0.00 OK)", () => {
    // payload[0]=0x07, [1..4]=vertDeg, [5..8]=horizDeg, [9]=32 (0.00), [10]=32 (0.00), [11]=0x1E (complete + M1 + M2 + M3)
    const payload = [0x07, ...float32Bytes(0.15), ...float32Bytes(-0.25), 32, 32, 0x1e];
    const status = decodeFcmAlignment2107(payload);
    expect(status).not.toBeNull();
    expect(status!.complete).toBe(true);
    expect(status!.mode1Done).toBe(true);
    expect(status!.mode2Done).toBe(true);
    expect(status!.mode3Done).toBe(true);
    expect(status!.verticalScrewTurns).toBe(0);
    expect(status!.horizontalScrewTurns).toBe(0);
    expect(status!.verticalMeasuredDeg).toBe(0.15);
    expect(status!.horizontalMeasuredDeg).toBe(-0.25);
    expect(status!.outcome).toBe("ok");
  });

  it("decodes screw turn adjustment and 8.00 failure state per MSB-16X35-001", () => {
    // vert=36 (+1.00), horiz=28 (-1.00), all 3 modes done (0x0E)
    const adjust = decodeFcmAlignment2107([0x07, ...float32Bytes(1.2), ...float32Bytes(-0.8), 36, 28, 0x0e]);
    expect(adjust?.outcome).toBe("adjust_screws");
    expect(adjust?.verticalScrewTurns).toBe(1);
    expect(adjust?.horizontalScrewTurns).toBe(-1);

    // 64 * 0.25 - 8 = 8.00 -> failed_8
    const failed = decodeFcmAlignment2107([0x07, 0, 0, 0, 0, 0, 0, 0, 0, 64, 64, 0x0e]);
    expect(failed?.outcome).toBe("failed_8");
    expect(failed?.verticalScrewTurns).toBe(8);
    expect(failed?.horizontalScrewTurns).toBe(8);
  });
});

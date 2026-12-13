import { describe, expect, it } from "vitest";
import type { CatalogSignal } from "@/lib/etacs-coding/diag-catalog";
import {
  buildKwpFreezeFrameRequests,
  buildUdsSnapshotRequest,
  decodeKwpFreezeFramePayload,
  decodeUdsSnapshotPayload,
  encodeDtcToTwoBytes,
} from "../mitsubishi-freeze-frame";

describe("Mitsubishi Freeze Frame encoding & decoding", () => {
  it("encodes P/C/B/U DTC codes to 2-byte ISO format and builds KWP/UDS requests", () => {
    expect(encodeDtcToTwoBytes("P0171")).toEqual([0x01, 0x71]);
    expect(encodeDtcToTwoBytes("C121D")).toEqual([0x52, 0x1d]);
    expect(encodeDtcToTwoBytes("B1001")).toEqual([0x90, 0x01]);
    expect(encodeDtcToTwoBytes("U0100")).toEqual([0xc1, 0x00]);
    expect(encodeDtcToTwoBytes("INVALID")).toBeNull();

    expect(buildKwpFreezeFrameRequests("P0171")).toEqual([
      "12 01 04 01 71",
      "12 00 04 01 71",
      "12 01 00",
      "12 00 00",
    ]);
    expect(buildUdsSnapshotRequest("U0100", 0x87)).toBe("19 04 C1 00 87 FF");
  });

  it("decodes classic MMC KWP Service 12 Freeze Frame payload (fid=402)", () => {
    const signals: CatalogSignal[] = [
      {
        id: "30024501-ff-10",
        nameEn: "Odometer",
        nameRu: "Одометр",
        unit: "км",
        service: 0x12,
        localId: 0x00,
        bytePos: 5,
        byteLen: 2,
        byteOrder: 2,
        bitPos: -1,
        bitLen: -1,
        signed: false,
        factor: 6.4,
        offset: 0,
        decimals: 0,
      },
      {
        id: "30024501-ff-80",
        nameEn: "ATF temp (pan)",
        nameRu: "Темп. масла АКП",
        unit: "°C",
        service: 0x12,
        localId: 0x00,
        bytePos: 7,
        byteLen: 1,
        byteOrder: 2,
        bitPos: -1,
        bitLen: -1,
        signed: false,
        factor: 1,
        offset: -50,
        decimals: 0,
      },
    ];
    // Bytes after positive 0x52: [frame=01, rec=04, dtcHi=01, dtcLo=71, odoHi=27, odoLo=10 (10000*6.4=64000), atf=0x78 (120-50=70)]
    const payload = [0x01, 0x04, 0x01, 0x71, 0x27, 0x10, 0x78];
    const readings = decodeKwpFreezeFramePayload(payload, signals);
    expect(readings).toEqual([
      { id: "30024501-ff-10", nameRu: "Одометр", nameEn: "Odometer", value: "64000", unit: "км" },
      { id: "30024501-ff-80", nameRu: "Темп. масла АКП", nameEn: "ATF temp (pan)", value: "70", unit: "°C" },
    ]);
  });

  it("decodes UDS 19 04 Snapshot DID records (fid=902)", () => {
    const signals: CatalogSignal[] = [
      {
        id: "5150001-ff-10",
        nameEn: "Mileage",
        nameRu: "Пробег",
        unit: "км",
        service: 0x19,
        localId: 0xf0d0,
        bytePos: 2,
        byteLen: 3,
        byteOrder: 2,
        bitPos: -1,
        bitLen: -1,
        signed: false,
        factor: 1,
        offset: 0,
        decimals: 0,
      },
      {
        id: "5160001-ff-20",
        nameEn: "Battery voltage",
        nameRu: "Напряжение АКБ",
        unit: "V",
        service: 0x19,
        localId: 0x8000,
        bytePos: 2,
        byteLen: 2,
        byteOrder: 2,
        bitPos: -1,
        bitLen: -1,
        signed: false,
        factor: 0.01,
        offset: 0,
        decimals: 2,
      },
    ];
    // Bytes after 0x59: [0x04, dtc3(3), status(1), recNum=01, numDids=02, F0 D0, 01 48 20 (=84000), 80 00, 05 8C (=1420 -> 14.20V)]
    const payload = [0x04, 0xc1, 0x00, 0x87, 0x09, 0x01, 0x02, 0xf0, 0xd0, 0x01, 0x48, 0x20, 0x80, 0x00, 0x05, 0x8c];
    const readings = decodeUdsSnapshotPayload(payload, signals);
    expect(readings).toEqual([
      { id: "5150001-ff-10", nameRu: "Пробег", nameEn: "Mileage", value: "84000", unit: "км" },
      { id: "5160001-ff-20", nameRu: "Напряжение АКБ", nameEn: "Battery voltage", value: "14.20", unit: "V" },
    ]);
  });
});

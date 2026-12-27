import { describe, test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
const { parseFiscalPeriod } = await import("../src/services/filing.service.js");

describe("会計期の読み取り", () => {
  test("年度と四半期を読む", () => {
    const expected = { fiscalYear: 2026, quarter: 2 };
    for (const raw of ["FY2026 Q2", "fy 2026 q2", "Q2 FY2026"]) {
      assert.deepEqual(parseFiscalPeriod(raw), expected, raw);
    }
  });

  test("四半期や年度がなければ null（NaN にしない）", () => {
    for (const raw of [null, undefined, "", "FY2026", "Q2", "FY2026 Q5", 2026]) {
      assert.equal(parseFiscalPeriod(raw), null, String(raw));
    }
  });
});

// 決算の保存の統合テスト。実際の PostgreSQL を使う。準備と環境変数は rls.test.ts と同じ
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const OWNER_URL = process.env.RLS_TEST_MIGRATION_DATABASE_URL;
const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const skip =
  !OWNER_URL || !APP_URL
    ? "RLS_TEST_MIGRATION_DATABASE_URL / RLS_TEST_DATABASE_URL が未設定"
    : false;

describe("決算の保存", { skip }, () => {
  let filing: typeof import("../src/services/filing.service.js");
  let prismaMod: typeof import("../src/lib/prisma.js");
  let owner: pg.Client;
  const companyId = randomUUID();
  const input = (accessionNumber: string, revenue: number) => ({
    companyId,
    accessionNumber,
    fileUrl: "https://example.test/ex991.htm",
    bodyHtml: "<p>body</p>",
    fiscalYear: 2026,
    quarter: 1,
    revenue,
    netIncomeGaap: null,
    netIncomeNonGaap: null,
  });
  const count = async (table: "Document" | "Financial") =>
    Number(
      (await owner.query(`SELECT count(*) FROM "${table}" WHERE "companyId" = $1`, [companyId]))
        .rows[0].count,
    );

  before(async () => {
    process.env.DATABASE_URL = APP_URL;
    prismaMod = await import("../src/lib/prisma.js");
    filing = await import("../src/services/filing.service.js");
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    await owner.query(
      `INSERT INTO "Company" (id, cik, name, ticker, market) VALUES ($1, $2, 'filing test', 'FILT', 'US')`,
      [companyId, `CIK-FILING-${companyId}`],
    );
  });

  after(async () => {
    if (owner) {
      await owner.query(`DELETE FROM "Financial" WHERE "companyId" = $1`, [companyId]);
      await owner.query(
        `DELETE FROM "DocumentContent" WHERE "documentId" IN (SELECT id FROM "Document" WHERE "companyId" = $1)`,
        [companyId],
      );
      await owner.query(`DELETE FROM "Document" WHERE "companyId" = $1`, [companyId]);
      await owner.query(`DELETE FROM "Company" WHERE id = $1`, [companyId]);
      await owner.end();
    }
    await prismaMod?.prisma.$disconnect();
  });

  test("数値の保存に失敗したら Document も残らない", async () => {
    const bad = { ...input("acc-bad", 1), revenue: "abc" as unknown as number };
    await assert.rejects(filing.saveFiling(bad));
    assert.equal(await count("Document"), 0);
    assert.equal(await filing.isFilingSaved(companyId, "acc-bad"), false);
  });

  test("同じ会計期の 2 件目は本文だけを保存し、先の数値を残す", async () => {
    assert.deepEqual(await filing.saveFiling(input("acc-1", 100)), { financialSaved: true });
    assert.deepEqual(await filing.saveFiling(input("acc-2", 200)), { financialSaved: false });
    assert.equal(await count("Document"), 2);
    assert.equal(await count("Financial"), 1);
    const { rows } = await owner.query(
      `SELECT revenue FROM "Financial" WHERE "companyId" = $1`,
      [companyId],
    );
    assert.equal(rows[0].revenue, 100);
    assert.equal(await filing.isFilingSaved(companyId, "acc-2"), true);
  });
});

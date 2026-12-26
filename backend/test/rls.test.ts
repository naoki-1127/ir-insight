// Watchlist と ApiKey の Row Level Security の統合テスト（ADR 0005）。実際の PostgreSQL を使う。
//
//   RLS_TEST_MIGRATION_DATABASE_URL=postgresql://<所有者>@localhost:5432/<テスト用 DB> \
//   RLS_TEST_DATABASE_URL=postgresql://<アプリ用ロール>@localhost:5432/<テスト用 DB> \
//   npm test
//
// テスト用 DB には先に `prisma migrate deploy` と `npm run db:app-role` を済ませておく。
// 環境変数がなければスキップする（DB なしの `npm test` はそのまま通る）。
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

describe("RLS（Watchlist / ApiKey）", { skip }, () => {
  // 読み込み時に DATABASE_URL を読むモジュールがあるので、設定してから import する
  let prismaMod: typeof import("../src/lib/prisma.js");
  let apiKeys: typeof import("../src/services/apiKey.service.js");
  let companies: typeof import("../src/services/company.service.js");
  let owner: pg.Client;

  const run = randomUUID().slice(0, 8);
  const userA = { userId: randomUUID(), scopes: ["companies:read", "companies:write"] };
  const userB = { userId: randomUUID(), scopes: ["companies:read", "companies:write"] };
  const companyA = randomUUID();
  const companyB = randomUUID();
  const keyA = `iri_rls-test-a-${run}`;
  const keyB = `iri_rls-test-b-${run}`;
  let keyBId: string;

  before(async () => {
    process.env.DATABASE_URL = APP_URL;
    process.env.REDIS_HOST ??= "localhost";
    process.env.SEC_USER_AGENT ??= "IRInsightTest test@example.com";
    prismaMod = await import("../src/lib/prisma.js");
    apiKeys = await import("../src/services/apiKey.service.js");
    companies = await import("../src/services/company.service.js");

    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    for (const u of [userA, userB]) {
      await owner.query(
        `INSERT INTO "User" (id, email, password) VALUES ($1, $2, 'x')`,
        [u.userId, `rls-${run}-${u.userId}@example.test`],
      );
    }
    for (const [id, ticker] of [
      [companyA, "RLSA"],
      [companyB, "RLSB"],
    ]) {
      await owner.query(
        `INSERT INTO "Company" (id, cik, name, ticker, market) VALUES ($1, $2, $3, $4, 'US')`,
        [id, `CIK-RLS-${run}-${ticker}`, `RLS test ${ticker}`, ticker],
      );
    }
    await owner.query(
      `INSERT INTO "Watchlist" (id, "userId", "companyId") VALUES ($1, $2, $3), ($4, $5, $6)`,
      [randomUUID(), userA.userId, companyA, randomUUID(), userB.userId, companyB],
    );
    keyBId = randomUUID();
    await owner.query(
      `INSERT INTO "ApiKey" (id, "userId", name, prefix, "keyHash", scopes)
       VALUES ($1, $2, 'a', 'iri_a', $3, $4), ($5, $6, 'b', 'iri_b', $7, $8)`,
      [
        randomUUID(), userA.userId, apiKeys.hashApiKey(keyA), userA.scopes,
        keyBId, userB.userId, apiKeys.hashApiKey(keyB), userB.scopes,
      ],
    );
  });

  after(async () => {
    if (owner) {
      // User を消すと Watchlist / ApiKey も消える（onDelete: Cascade）
      await owner.query(`DELETE FROM "User" WHERE id = ANY($1)`, [[userA.userId, userB.userId]]);
      await owner.query(`DELETE FROM "Company" WHERE id = ANY($1)`, [[companyA, companyB]]);
      await owner.end();
    }
    await prismaMod?.prisma.$disconnect();
    // company.service が読み込む Redis と BullMQ のキューを閉じる（開いたままだとテストが終わらない）
    const { redis } = await import("../src/lib/redis.js");
    const { earningsQueue } = await import("../src/queues/earningsQueue.js");
    await earningsQueue.close();
    redis.disconnect();
  });

  test("アプリ用ロールは RLS をバイパスできない", async () => {
    await prismaMod.assertRlsEnforced();
  });

  test("ユーザを設定しなければ、Watchlist も ApiKey も 1 行も見えない", async () => {
    const { prisma } = prismaMod;
    assert.deepEqual(await prisma.watchlist.findMany(), []);
    assert.deepEqual(await prisma.apiKey.findMany(), []);
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM "Watchlist" WHERE "userId" = ANY($1)`, [[userA.userId, userB.userId]]);
    assert.equal(rows[0].n, 2, "所有者からは見える（データはある）");
  });

  test("ユーザ A の中では、条件を付けなくても A の行しか見えない", async () => {
    const rows = await prismaMod.prisma.$withUser(userA, (tx) => tx.watchlist.findMany());
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((r) => r.userId === userA.userId));
    const keys = await prismaMod.prisma.$withUser(userA, (tx) => tx.apiKey.findMany());
    assert.ok(keys.every((k) => k.userId === userA.userId));
  });

  test("ユーザ A の中で B を名指ししても、B の行は見えない", async () => {
    const rows = await prismaMod.prisma.$withUser(userA, (tx) =>
      tx.watchlist.findMany({ where: { userId: userB.userId } }),
    );
    assert.deepEqual(rows, []);
  });

  test("ユーザ A の中で、B のウォッチを作れない（WITH CHECK）", async () => {
    await assert.rejects(
      prismaMod.prisma.$withUser(userA, (tx) =>
        tx.watchlist.create({ data: { userId: userB.userId, companyId: companyA } }),
      ),
    );
  });

  test("ユーザ A の中で、B のウォッチを更新できない", async () => {
    const { count } = await prismaMod.prisma.$withUser(userA, (tx) =>
      tx.watchlist.updateMany({ where: { userId: userB.userId }, data: { archivedAt: new Date() } }),
    );
    assert.equal(count, 0);
    const { rows } = await owner.query(`SELECT "archivedAt" FROM "Watchlist" WHERE "userId" = $1`, [userB.userId]);
    assert.equal(rows[0].archivedAt, null);
  });

  test("$withUser の設定はトランザクションの外に漏れない", async () => {
    await prismaMod.prisma.$withUser(userA, (tx) => tx.watchlist.findMany());
    assert.deepEqual(await prismaMod.prisma.watchlist.findMany(), []);
  });

  test("getCompaniesWithDocument はそのユーザのウォッチだけを返す", async () => {
    const a = await companies.getCompaniesWithDocument(userA as never);
    const ids = a.map((c) => c.id);
    assert.ok(ids.includes(companyA));
    assert.ok(!ids.includes(companyB));
  });

  test("API キーの照合は、ユーザが決まる前でも関数経由で行える", async () => {
    const p = await apiKeys.verifyApiKey(keyA);
    assert.equal(p?.userId, userA.userId);
    assert.equal(await apiKeys.verifyApiKey(`iri_unknown-${run}`), null);
    const { rows } = await owner.query(`SELECT "lastUsedAt" FROM "ApiKey" WHERE "userId" = $1`, [userA.userId]);
    assert.ok(rows[0].lastUsedAt, "lastUsedAt が更新される");
  });

  test("一覧と失効は自分のキーだけが対象になる", async () => {
    const list = await apiKeys.listApiKeys(userA as never);
    assert.ok(list.length >= 1);
    assert.ok(list.every((k) => k.prefix === "iri_a"));
    assert.equal(await apiKeys.revokeApiKey(userA as never, keyBId), false);
    const { rows } = await owner.query(`SELECT "revokedAt" FROM "ApiKey" WHERE id = $1`, [keyBId]);
    assert.equal(rows[0].revokedAt, null);
  });

  test("watched_company_ids はユーザをまたいで銘柄 ID だけを返す", async () => {
    const rows = await prismaMod.prisma.$queryRaw<{ companyId: string }[]>`
      SELECT "companyId" FROM watched_company_ids()`;
    const ids = rows.map((r) => r.companyId);
    assert.ok(ids.includes(companyA) && ids.includes(companyB));
  });
});

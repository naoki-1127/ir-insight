// 8-K 取得ジョブ（BullMQ の "earnings" キュー）を確認・再実行する CLI（ADR 0003）。
//
//   npm run jobs -- failed                 失敗したジョブの一覧
//   npm run jobs -- retry [--id <jobId>]   失敗したジョブを再実行する（--id 省略時はすべて）
//   npm run jobs -- backfill --ticker <T>  過去 2 年分の 8-K を取得し直す（登録時の初回取得と同じ）
//
// 再実行はジョブを積み直すだけで、処理するのは backend 内のワーカー。backend が動いている必要がある。
import "dotenv/config";
import { parseArgs } from "node:util";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";
import { earningsQueue } from "../queues/earningsQueue.js";
import { enqueue8KJobs } from "../services/earnings.service.js";
import { asCompanyId } from "../types/branded.js";

const usage = `usage:
  jobs failed
  jobs retry [--id <jobId>]
  jobs backfill --ticker <ticker>`;

class UsageError extends Error {}

const tickersById = async (companyIds: string[]) => {
  const companies = await prisma.company.findMany({
    where: { id: { in: companyIds } },
    select: { id: true, ticker: true },
  });
  return new Map(companies.map((c) => [c.id, c.ticker]));
};

const listFailed = async () => {
  const jobs = await earningsQueue.getFailed();
  if (jobs.length === 0) {
    console.log("失敗したジョブはありません");
    return;
  }
  const tickers = await tickersById([
    // 古い形式のジョブには companyId がない
    ...new Set(jobs.map((j) => j.data.companyId).filter(Boolean)),
  ]);
  console.table(
    jobs.map((j) => ({
      id: j.id,
      ticker: tickers.get(j.data.companyId) ?? "?",
      accession: j.data.accessionNumber,
      failedAt: j.finishedOn ? new Date(j.finishedOn).toISOString() : "",
      reason: (j.failedReason ?? "").slice(0, 80),
    })),
  );
  console.log(`${jobs.length} 件`);
};

const retry = async (id: string | undefined) => {
  if (id) {
    const job = await earningsQueue.getJob(id);
    if (!job) throw new UsageError(`ジョブが見つかりません: ${id}`);
    if (!(await job.isFailed())) {
      throw new UsageError(`失敗したジョブではありません: ${id}`);
    }
    await job.retry("failed");
    console.log(`再実行します: ${id}`);
    return;
  }
  const jobs = await earningsQueue.getFailed();
  for (const job of jobs) await job.retry("failed");
  console.log(`再実行します: ${jobs.length} 件`);
};

const backfill = async (ticker: string | undefined) => {
  if (!ticker) throw new UsageError("--ticker は必須です");
  // ticker は一意ではない（変更・再利用がある）ため、複数あれば止める
  const companies = await prisma.company.findMany({
    where: { ticker: ticker.toUpperCase() },
  });
  if (companies.length === 0) {
    throw new UsageError(`マスタにない銘柄です: ${ticker}（先にウォッチ登録してください）`);
  }
  if (companies.length > 1) {
    throw new UsageError(
      `同じ ticker の銘柄が複数あります: ${companies.map((c) => c.cik).join(", ")}`,
    );
  }
  const company = companies[0];
  // 取得済みの 8-K はワーカーがスキップするので、何度実行しても重複しない
  const result = await enqueue8KJobs(asCompanyId(company.id), company.cik);
  console.log(`${company.ticker}: ${result?.enqueued ?? 0} 件をキューに積みました`);
};

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { id: { type: "string" }, ticker: { type: "string" } },
  });
  switch (positionals[0]) {
    case "failed":
      return listFailed();
    case "retry":
      return retry(values.id);
    case "backfill":
      return backfill(values.ticker);
    default:
      throw new UsageError(usage);
  }
};

main()
  .catch((err) => {
    console.error(err instanceof UsageError ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await earningsQueue.close();
    redis.disconnect();
    await prisma.$disconnect();
  });

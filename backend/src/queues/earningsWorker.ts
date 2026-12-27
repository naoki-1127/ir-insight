import { Worker, Job } from "bullmq";
import { get8KPressReleaseHtml } from "../services/edgar.service.js";
import { summarizeIR } from "../services/ai.service.js";
import * as cheerio from "cheerio";
import {
  isFilingSaved,
  parseFiscalPeriod,
  saveFiling,
} from "../services/filing.service.js";
import { redis } from "../lib/redis.js";

export type EarningsJobData = {
  companyId: string;
  cik: string;
  accessionNumber: string;
};

export const earningsWorker = new Worker<EarningsJobData>(
  "earnings",
  async (job: Job<EarningsJobData>) => {
    const { companyId, cik, accessionNumber } = job.data;
    console.log(`[worker] processing: ${accessionNumber}`);

    // companyId のない古い形式のジョブ。Prisma は undefined の条件を無視して
    // 別の銘柄に一致させてしまうので、ここで止める
    if (!companyId) throw new Error("companyId がないジョブです（古い形式）");

    // 既存チェック（重複スキップ）
    if (await isFilingSaved(companyId, accessionNumber)) {
      console.log(`[worker] skip (already exists): ${accessionNumber}`);
      return;
    }

    // HTML取得 → テキスト抽出
    const { ex991Html, ex991Url } = await get8KPressReleaseHtml(
      cik,
      accessionNumber,
    );
    const $ = cheerio.load(ex991Html);
    const textForAI = $("body").text().replace(/\s+/g, " ").trim();
    const bodyHtml = $("body").html() ?? "";

    // OpenAI解析
    const summary = await summarizeIR(textForAI);
    if (!summary.success) {
      // 例外にして BullMQ に failed として記録させる。自動の再試行はしない（ADR 0003）。
      // 原因（キー切れ、レート制限など）を直してから `npm run jobs -- retry` で再実行する
      throw new Error(`summarize failed: ${summary.error}`);
    }
    const period = parseFiscalPeriod(summary.data.fiscal_period);
    if (!period) {
      throw new Error(`会計期を読み取れません: ${summary.data.fiscal_period}`);
    }

    const { financialSaved } = await saveFiling({
      ...period,
      companyId,
      accessionNumber,
      fileUrl: ex991Url,
      bodyHtml,
      revenue: summary.data.revenue,
      netIncomeGaap: summary.data.net_income_gaap,
      netIncomeNonGaap: summary.data.net_income_non_gaap,
    });
    if (!financialSaved) {
      console.log(
        `[worker] 同じ会計期の数値があるため本文だけ保存: ${accessionNumber}`,
      );
    }

    console.log(`[worker] done: ${accessionNumber}`);
  },
  {
    connection: redis,
    concurrency: 1, // OpenAIのレートリミット対策で直列処理
  },
);

earningsWorker.on("failed", (job, err) => {
  console.error(
    `[worker] failed: job=${job?.id} accession=${job?.data.accessionNumber} ${err.message}`,
  );
});

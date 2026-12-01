import { Queue } from "bullmq";
import { redis } from "../lib/redis.js";
import { CompanyId } from "../types/branded.js";

const connection = redis;
export type EarningsJobData = {
  companyId: CompanyId;
  cik: string;
  accessionNumber: string;
  ticker?: string;
};

// 失敗したジョブは自動で再試行せず、failed のまま残す（ADR 0003）。
// レート制限やキー切れは原因を直さないと再試行しても失敗するため、
// `npm run jobs -- failed` で確認し、`npm run jobs -- retry` で再実行する
export const earningsQueue = new Queue<EarningsJobData>("earnings", {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnFail: false,
  },
});

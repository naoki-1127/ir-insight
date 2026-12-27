import cron from "node-cron";
import "dotenv/config";

// 必須の設定がなければ起動しない（空文字も未設定とみなす）
const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`[batch] ${name} is not set`);
    process.exit(1);
  }
  return value;
};

const backendUrl = required("BACKEND_URL");
const schedule = required("CRON_SCHEDULE");
const batchSecret = required("BATCH_SECRET");

if (!cron.validate(schedule)) {
  console.error(`[batch] CRON_SCHEDULE is invalid: ${schedule}`);
  process.exit(1);
}

const checkAll = async () => {
  const res = await fetch(`${backendUrl}/api/companies/check-all`, {
    method: "POST",
    headers: { "x-batch-secret": batchSecret },
  });
  // fetch は 401 や 500 でも例外を投げないので、ここで失敗にする
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`check-all returned ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
};

console.log(`[batch] starting cron: ${schedule}`);

cron.schedule(schedule, async () => {
  console.log(`[batch] started at ${new Date().toISOString()}`);
  try {
    console.log("[batch] done:", await checkAll());
  } catch (err) {
    // 次の実行は続ける。Error をそのまま渡し、接続エラーの原因（cause）もログに出す
    console.error("[batch] failed:", err);
  }
});

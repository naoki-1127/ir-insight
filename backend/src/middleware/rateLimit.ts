import type { NextFunction, Request, Response } from "express";
import { redis } from "../lib/redis.js";
import { requirePrincipal } from "./auth.js";

// 固定ウィンドウのレート制限（ADR 0007）。回数は Redis に持つので、backend を再起動しても消えない
type Hit = { count: number; retryAfterSec: number };
export type HitCounter = (key: string, windowSec: number) => Promise<Hit>;

// 期限を付けたキーを作ってから数える。MULTI で行い、期限のないキーが残らないようにする
export const redisCounter: HitCounter = async (key, windowSec) => {
  const results = await redis
    .multi()
    .set(key, 0, "EX", windowSec, "NX")
    .incr(key)
    .ttl(key)
    .exec();
  if (!results) throw new Error("rate limit: redis transaction aborted");
  for (const [err] of results) if (err) throw err;
  return {
    count: Number(results[1][1]),
    retryAfterSec: Math.max(1, Number(results[2][1])),
  };
};

type Options = {
  name: string;
  limit: number;
  windowSec: number;
  keyOf: (req: Request) => string;
  counter?: HitCounter;
};

export const rateLimit =
  ({ name, limit, windowSec, keyOf, counter = redisCounter }: Options) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const hit = await counter(`ratelimit:${name}:${keyOf(req)}`, windowSec);
      if (hit.count <= limit) return next();
      return res
        .status(429)
        .set("Retry-After", String(hit.retryAfterSec))
        .json({
          success: false,
          error: "リクエストが多すぎます。しばらく待ってから再度お試しください。",
        });
    } catch (err) {
      // 数えられないときは通さない（制限なしで OpenAI やログイン試行を受け付けない）
      console.error("[rate-limit]", err);
      return res.status(503).json({ success: false, error: "サーバーエラー" });
    }
  };

const byIp = (req: Request) => req.ip ?? "unknown";
const byUser = (req: Request) => requirePrincipal(req).userId;

// パスワードの総当たり対策。ログイン前なので IP 単位
export const authRateLimit = rateLimit({
  name: "auth",
  limit: 10,
  windowSec: 15 * 60,
  keyOf: byIp,
});

// OpenAI の費用がかかる処理。ユーザ単位（認証ミドルウェアの後に置く）
export const summaryRateLimit = rateLimit({
  name: "summary",
  limit: 30,
  windowSec: 60 * 60,
  keyOf: byUser,
});

// 新しい銘柄は過去 2 年分の要約が走る。Web と MCP で同じ回数を共有する
export const registerCompanyRateLimit = rateLimit({
  name: "register-company",
  limit: 30,
  windowSec: 60 * 60,
  keyOf: byUser,
});

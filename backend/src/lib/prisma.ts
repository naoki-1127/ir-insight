// src/lib/prisma.ts
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Principal } from "../types/principal.js";

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
});

const base = new PrismaClient({ adapter });

export type TxClient = Prisma.TransactionClient;

// ユーザデータ（RLS のあるテーブル：Watchlist、ApiKey）は $withUser の中でだけ読み書きする（ADR 0005）。
// トランザクションの先頭で app.user_id を設定し、RLS のポリシーがそのユーザの行だけを通す。
// set_config の第 3 引数 true でトランザクション内だけに効くので、接続プールで別のリクエストに漏れない。
export const prisma = base.$extends({
  client: {
    $withUser<T>(
      principal: Pick<Principal, "userId">,
      fn: (tx: TxClient) => Promise<T>,
    ): Promise<T> {
      if (!principal.userId) {
        return Promise.reject(new Error("$withUser: userId is required"));
      }
      return base.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${principal.userId}, true)`;
        return fn(tx);
      });
    },
  },
});

// 接続しているロールが RLS をバイパスできないことを確かめる。
// スーパーユーザや BYPASSRLS のロール（テーブル所有者など）で動かすと RLS が効かないため、起動時に落とす。
export const assertRlsEnforced = async () => {
  const [role] = await prisma.$queryRaw<
    { rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]
  >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
  if (!role || role.rolsuper || role.rolbypassrls) {
    throw new Error(
      `DATABASE_URL のロール (${role?.rolname ?? "unknown"}) は RLS をバイパスできます。` +
        "アプリ用のロールを使ってください（npm run db:app-role）",
    );
  }
};

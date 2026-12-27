// ユーザを作る CLI。Web からの登録を閉じている本番で使う（ADR 0007）。
//
//   npm run user -- create --email you@example.com
//
// パスワードは引数では受け取らず（シェルの履歴に残るため）、プロンプトか標準入力から読む。
import "dotenv/config";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { prisma } from "../lib/prisma.js";
import { ConflictError, registerUser } from "../services/auth.service.js";

const MIN_PASSWORD_LENGTH = 12;
const usage = "usage:\n  user create --email <email>";

class UsageError extends Error {}

// 入力した文字は画面に出さない
const readPassword = async (): Promise<string> => {
  const tty = process.stdin.isTTY === true;
  if (tty) process.stdout.write(`パスワード（${MIN_PASSWORD_LENGTH} 文字以上）: `);
  const rl = createInterface({
    input: process.stdin,
    output: new Writable({ write: (_chunk, _enc, done) => done() }),
    terminal: tty,
  });
  try {
    return await new Promise<string>((resolve, reject) => {
      rl.once("line", resolve);
      rl.once("close", () => reject(new UsageError("パスワードが入力されていません")));
    });
  } finally {
    rl.close();
    if (tty) process.stdout.write("\n");
  }
};

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: "string" } },
  });
  if (positionals[0] !== "create") throw new UsageError(usage);
  const email = values.email?.trim();
  if (!email) throw new UsageError("--email は必須です");

  const password = await readPassword();
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new UsageError(`パスワードは ${MIN_PASSWORD_LENGTH} 文字以上にしてください`);
  }
  const user = await registerUser(email, password);
  console.log(`作成しました: ${user.email}`);
};

main()
  .catch((err) => {
    const expected = err instanceof UsageError || err instanceof ConflictError;
    console.error(expected ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

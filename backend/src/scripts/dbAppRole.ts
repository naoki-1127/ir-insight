// アプリ用のログインロール（DATABASE_URL のユーザ）を作る・パスワードを合わせる（ADR 0005）。
//
//   npx prisma migrate deploy   # 先にマイグレーションで ir_app（権限だけを持つロール）を作る
//   npm run db:app-role
//
// MIGRATION_DATABASE_URL（所有者・スーパーユーザ）で接続し、DATABASE_URL のユーザ名とパスワードで
// ログインロールを作って ir_app のメンバーにする。何度実行しても同じ結果になる。
import "dotenv/config";
import pg from "pg";

const APP_GROUP_ROLE = "ir_app";

const required = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

const main = async () => {
  const appUrl = new URL(required("DATABASE_URL"));
  const migrationUrl = new URL(required("MIGRATION_DATABASE_URL"));
  const user = decodeURIComponent(appUrl.username);
  const password = decodeURIComponent(appUrl.password);
  if (!user || !password) {
    throw new Error("DATABASE_URL にユーザ名とパスワードを含めてください");
  }
  if (user === decodeURIComponent(migrationUrl.username)) {
    throw new Error(
      "DATABASE_URL と MIGRATION_DATABASE_URL が同じユーザです。アプリ用には別のユーザを指定してください",
    );
  }

  const client = new pg.Client({ connectionString: migrationUrl.toString() });
  await client.connect();
  try {
    const group = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = $1",
      [APP_GROUP_ROLE],
    );
    if (group.rowCount === 0) {
      throw new Error(
        `${APP_GROUP_ROLE} がありません。先に npx prisma migrate deploy を実行してください`,
      );
    }

    // CREATE/ALTER ROLE はバインド変数を使えないので、識別子とリテラルをエスケープして組み立てる
    const ident = client.escapeIdentifier(user);
    const options = `LOGIN PASSWORD ${client.escapeLiteral(password)} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT`;
    const exists = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = $1",
      [user],
    );
    await client.query("BEGIN");
    if (exists.rowCount === 0) {
      await client.query(`CREATE ROLE ${ident} ${options}`);
    } else {
      await client.query(`ALTER ROLE ${ident} ${options}`);
    }
    await client.query(`GRANT ${client.escapeIdentifier(APP_GROUP_ROLE)} TO ${ident}`);
    await client.query("COMMIT");
    console.log(
      `${exists.rowCount === 0 ? "作成しました" : "更新しました"}: ${user}（${APP_GROUP_ROLE} のメンバー、RLS をバイパスしない）`,
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
};

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

# ADR 0005: Watchlist と ApiKey に Row Level Security を入れる

- ステータス：採択
- 日付：2026-12-02

## 背景

ユーザ間の分離は、backend のサービス関数が `Principal` を必須引数にし、`userId` で絞り込むこと（アプリ層）で行っている。ただしアプリ層だけでは、`WHERE` の書き忘れが 1 か所でもあれば他のユーザのデータが漏れる。ポートフォリオとして公開する前提なので、DB 層でも止めたい（CLAUDE.md「二重の分離」）。

一方で RLS には、ORM や接続プールとの相性、ユーザが決まる前・ユーザをまたぐ処理の例外、デバッグのしにくさといったコストがある。

## 決定

### 対象を Watchlist と ApiKey に絞る

| テーブル | RLS | 理由 |
|---|---|---|
| `Watchlist` | あり | ユーザごとのデータの中心 |
| `ApiKey` | あり | 他人のキーの一覧・失効を防ぐ |
| `User`、`RefreshToken` | なし（今回は見送り） | ログイン・リフレッシュ・登録の処理がユーザの決まる前に読むため、例外の関数が増える。必要になったら追加する |
| `Setting`、`AuditLog` | - | テーブルがまだない。作るときに RLS を付ける |
| `Company`、`Document` など | なし | EDGAR 由来の共有データ |

### ポリシー

```sql
ALTER TABLE "Watchlist" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Watchlist" FORCE ROW LEVEL SECURITY;
CREATE POLICY user_isolation ON "Watchlist"
  USING ("userId" = current_setting('app.user_id', true))
  WITH CHECK ("userId" = current_setting('app.user_id', true));
```

`ApiKey` も同じ。`app.user_id` が設定されていなければどの行にも一致しない（既定で拒否）。設定し忘れはエラーではなく「0 件」になるが、統合テストで検出する。

### ユーザの設定は Prisma Client Extension の `$withUser` にまとめる

```ts
await prisma.$withUser(principal, (tx) => tx.watchlist.findMany(...));
```

- 対話型トランザクションの先頭で `SELECT set_config('app.user_id', $1, true)` を実行し、その `tx` で処理する。第 3 引数 `true` でトランザクション内だけに効くので、接続プールで別のリクエストに設定が漏れない
- RLS のあるテーブルは `$withUser` の中でだけ読み書きする。アプリ層の `userId` の条件は残す（RLS はその書き忘れを止める二重目の防御）
- クエリごとに自動で包む拡張（`$allOperations` を `$transaction` で包む方式）は採らない。複数のクエリを 1 つのトランザクションで行う処理（`registerCompany` など）と組み合わせにくく、どこでユーザが決まっているかもコードから読み取りにくいため

### RLS の例外は SECURITY DEFINER 関数 2 つに閉じ込める

| 関数 | 用途 | 返すもの |
|---|---|---|
| `auth_lookup_api_key(hash)` | API キーの照合（ユーザが決まる前） | `id`、`userId`、`scopes`、`expiresAt`、`revokedAt` の 1 件。`name` などは返さない |
| `watched_company_ids()` | 日次の新着チェック（ユーザをまたぐ） | アーカイブされていないウォッチがある銘柄の ID だけ。誰がウォッチしているかは返さない |

失効・期限の判定と `lastUsedAt` の更新は、ユーザが決まった後に `$withUser` の中で行う。関数は `SET search_path` を固定し、`EXECUTE` は `ir_app` にだけ与える。

### DB ロールを分ける

| ロール | 用途 | 接続先の環境変数 |
|---|---|---|
| 所有者（`POSTGRES_USER`、スーパーユーザ） | マイグレーション、`npm run db:app-role` | `MIGRATION_DATABASE_URL` |
| `ir_app`（NOLOGIN） | アプリ用の権限だけを持つグループロール。マイグレーションで作る | - |
| アプリ用のログインロール | `ir_app` のメンバー。`NOSUPERUSER NOBYPASSRLS` | `DATABASE_URL` |

- `ir_app` には全テーブルの `SELECT/INSERT/UPDATE/DELETE` と、今後作るテーブルへの既定の権限を与える。`_prisma_migrations` には触らせない
- ログインロールは `npm run db:app-role` で作る。`DATABASE_URL` のユーザ名とパスワードを使い、何度実行しても同じ結果になる。パスワードをマイグレーション（git）に書かないため、マイグレーションとは分けた
- マイグレーションを実行するロールがスーパーユーザか `BYPASSRLS` でなければ、マイグレーションを止める。`FORCE ROW LEVEL SECURITY` は所有者にも RLS をかけるため、そうでないと SECURITY DEFINER 関数が他のユーザの行を見られない
- backend は起動時に、接続しているロールが RLS をバイパスできない（スーパーユーザでも `BYPASSRLS` でもない）ことを確かめ、バイパスできれば起動しない

### API キーの CLI

`revoke` にも `--email` を必須にし、そのユーザの Principal で失効させる（ADR 0002 の `revoke --id` を変更する）。CLI もアプリ用のロールで動き、RLS の内側で操作する。

```
npm run apikey -- revoke --email <email> --id <id>
```

## 検討した他の案

### アプリ層だけで分離する

多くの SaaS が採る方法で、コストは最も低い。ただし書き忘れを DB で止められない。利用者が少なく RLS の性能・運用コストは問題にならないこと、分離を二重に保証していることを説明・実証できることから、対象を絞って入れることにした。

### CLI や管理処理は所有者のロールで動かす

`revoke --id` のようにユーザが決まらない操作を簡単に書けるが、RLS の外で動くコードが増える。アプリ用のロールに一本化した。

## 影響

- ローカルも本番も、`DATABASE_URL` をアプリ用のロールに切り替え、`MIGRATION_DATABASE_URL` に所有者を設定する必要がある。手順は `npx prisma migrate deploy` → `npm run db:app-role`
- `prisma.config.ts` は `MIGRATION_DATABASE_URL` を読むので、`prisma generate` を含む CLI の実行時にもこの変数が必要になる
- 統合テスト（`test/rls.test.ts`）は `RLS_TEST_MIGRATION_DATABASE_URL` と `RLS_TEST_DATABASE_URL` があるときだけ動く。テスト用の DB にはマイグレーションとアプリ用ロールの作成を先に済ませておく

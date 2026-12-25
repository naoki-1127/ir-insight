# ADR 0006: Compose をローカル用と本番用に分け、重ねて使わない

- ステータス：採択
- 日付：2026-12-25

## 背景

共通の `docker-compose.yml` に、ローカル用・本番用の override を重ねる構成だった。しかし Compose の重ね合わせは `ports` と `volumes` を**追加**するもので、override に `volumes: []` と書いても消えない。そのため本番の設定に次のものが残っていた。

- DB（5432）、backend（3000）、frontend（5173）のポート公開
- ソースコードのマウント（イメージの中のビルド結果が隠れる）

## 決定

### ファイルを独立させる

| ファイル | 用途 | 起動 |
|---|---|---|
| `docker-compose.yml` | ローカル専用 | `docker compose up -d` |
| `docker-compose.prod.yml` | 本番専用。これだけで完結する | `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d` |

本番はプロジェクト名を `ir-insight-prod` に固定する。同じマシンで両方を動かしても、DB のボリュームやコンテナが混ざらない。

### 本番の Compose の方針

- `ports:` を書いてよいのは caddy だけにする
- 秘密情報はイメージに入れず、`.env.prod` から起動時に渡す。必須の変数は `${VAR:?}` で参照し、未設定なら起動前に止める
- コンテナ間の URL など、環境で変わらない値は Compose に直接書く
- イメージは GHCR から取得する。タグは `IMAGE_TAG` で指定し、`latest` は使わない
- 2GB のインスタンスに同居するため、全サービスに `mem_limit` を設定し、ログをローテーションする

### マイグレーションは `migrate` サービスで行う

`up` のたびに `prisma migrate deploy` と `npm run db:app-role` を 1 回実行し、成功したら backend を起動する。どちらも何度実行しても同じ結果になる。

- アプリ用ロールがないと backend は起動しない（ADR 0005）ので、順番を Compose に持たせて手作業の漏れをなくす
- 所有者の接続情報（`MIGRATION_DATABASE_URL`）は `migrate` にだけ渡し、常時動く backend には渡さない

### frontend は caddy のイメージに入れて配信する

- frontend の Dockerfile の `prod` ステージで、ビルドした静的ファイルを caddy のイメージに入れる。配信専用のコンテナは増やさない
- API の URL は JS に埋め込まれるため、本番の URL ごとにイメージを作る。`VITE_API_BASE_URL` が空ならビルドを止める
- `deploy/Caddyfile` はイメージに入れずマウントする。設定だけの変更でイメージを作り直さずに済む
- `/internal/*` は caddy で 404 にする。backend の内部シークレットの検証と合わせて二重に防ぐ

## 検討した他の案

- **`!reset` / `!override` タグで重ねたまま消す**：動くが、共通側にポートやマウントを足すたびに本番側で消す必要があり、忘れると公開される
- **共通ファイルから `ports` とマウントを除き、ローカル用の override に移す**：重複は減るが、ローカルで毎回 `-f` を 2 つ指定する必要があり、本番の最終形も 1 ファイルで読めない

## 影響

- サービスや環境変数を追加するときは、両方のファイルを直す必要がある
- マイグレーションが失敗すると backend は起動しない。`logs migrate` で確認する
- 後方互換のないマイグレーションでは、適用から backend の入れ替えまでの間、古い backend がエラーになりうる（1 台構成なので許容する）

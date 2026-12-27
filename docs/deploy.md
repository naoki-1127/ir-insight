# 本番デプロイの手順

Lightsail のインスタンス 1 台に、`docker-compose.prod.yml` で全サービスを載せる。
イメージは CI がビルドして GHCR に置いたものを使い、サーバではビルドしない（[ADR 0009](adr/0009-build-images-in-ci.md)）。

例として、ドメインは `example.com`、リージョンは東京（`ap-northeast-1`）とする。自分の値に読み替える。

- [1. AWS の準備](#1-aws-の準備)
- [2. DNS](#2-dns)
- [3. caddy のイメージを作る](#3-caddy-のイメージを作る)
- [4. サーバの初期設定](#4-サーバの初期設定)
- [5. 設定ファイル](#5-設定ファイル)
- [6. 起動](#6-起動)
- [7. ユーザと API キー](#7-ユーザと-api-キー)
- [8. 動作確認](#8-動作確認)
- [9. バックアップ](#9-バックアップ)
- [更新と切り戻し](#更新と切り戻し)
- [復元](#復元)
- [困ったとき](#困ったとき)

## 1. AWS の準備

Lightsail のコンソールで、**すべて同じリージョンに**作る。

1. **インスタンス**：Linux の「OS のみ」で Ubuntu 24.04 LTS を選ぶ。プランはメモリ 2GB 以上（2GB で月 12 ドル。2026-12 時点）
2. **静的 IP**：作成してインスタンスにアタッチする
3. **ファイアウォール**：インスタンスの Networking タブで、次のとおりにする。IPv4 と IPv6 は別々の設定なので、IPv6 を使わないなら無効にする

   | プロトコル | ポート | 送信元 |
   |---|---|---|
   | TCP | 22 | 自分の IP だけ（既定の「すべて」のルールは消す） |
   | TCP | 80 | すべて（証明書の取得と https への転送に使う） |
   | TCP | 443 | すべて |
   | UDP | 443 | すべて（HTTP/3 用。省略してもよい） |

4. **バケット**：Storage から作る（最小プランは 5GB で月 1 ドル）。アクセスは「All objects are private」のままにする。Permissions タブの Resource access で、上のインスタンスをアタッチする
5. **自動スナップショット**：インスタンスの Snapshots タブで有効にする（直近 7 日分が残る。容量に応じて課金される）

## 2. DNS

`app`、`api`、`mcp` の 3 つの A レコードを、静的 IP に向ける。IPv6 を無効にしたら AAAA レコードは作らない。

手元で、3 つとも静的 IP が返ることを確かめてから先に進む。向いていないと証明書を取得できない。

```bash
dig +short app.example.com api.example.com mcp.example.com
```

## 3. caddy のイメージを作る

frontend には API の URL がビルド時に埋め込まれるので、ドメインが決まってから作る。

1. GitHub の Settings → Secrets and variables → Actions → **Variables** に、`API_PUBLIC_URL` = `https://api.example.com` を登録する（末尾に `/` を付けない）
2. Actions で `main` の最新の実行を開き、Re-run all jobs を実行する
3. `images (caddy, ...)` が警告なしで成功したことを確かめる

## 4. サーバの初期設定

SSH でサーバに入って実行する。

### スワップ

メモリ 2GB では、一時的な不足に備えてスワップを作る。

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### Docker

[公式の手順](https://docs.docker.com/engine/install/ubuntu/)に従い、apt のリポジトリから入れる。

```bash
sudo apt update
sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF

sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

一度ログアウトして入り直すと、`sudo` なしで `docker` を使える（`docker` グループは root と同じ権限を持つ）。

### リポジトリ

使うのは `docker-compose.prod.yml` と `deploy/` だけだが、イメージとファイルのコミットを揃えられるように clone する。

```bash
sudo install -d -o "$USER" -g "$USER" /opt/ir-insight
git clone https://github.com/naoki-1127/ir-insight.git /opt/ir-insight
cd /opt/ir-insight
```

## 5. 設定ファイル

`/opt/ir-insight` で実行する。最初の 2 行だけ自分の値に変える。ランダムな値はその場で作る。

```bash
DOMAIN=example.com
BUCKET=my-ir-insight-backup

umask 077
DB_OWNER_PW=$(openssl rand -hex 32)
DB_APP_PW=$(openssl rand -hex 32)
cat > .env.prod <<EOF
IMAGE_TAG=$(git rev-parse HEAD)

FRONTEND_URL=https://app.$DOMAIN
API_PUBLIC_URL=https://api.$DOMAIN
MCP_PUBLIC_URL=https://mcp.$DOMAIN

POSTGRES_USER=ir_owner
POSTGRES_PASSWORD=$DB_OWNER_PW
POSTGRES_DB=app_db
DATABASE_URL=postgresql://ir_app_login:$DB_APP_PW@db:5432/app_db
MIGRATION_DATABASE_URL=postgresql://ir_owner:$DB_OWNER_PW@db:5432/app_db

JWT_SECRET=$(openssl rand -hex 32)
INTERNAL_API_SECRET=$(openssl rand -hex 32)
BATCH_SECRET=$(openssl rand -hex 32)

MCP_AUTH_MODES=apikey
REGISTRATION_ENABLED=false
CRON_SCHEDULE=0 22 * * *

BACKUP_BUCKET=$BUCKET
BACKUP_REGION=ap-northeast-1
BACKUP_KEEP=30

SEC_USER_AGENT=
OPENAI_API_KEY=
EOF
unset DB_OWNER_PW DB_APP_PW
```

残りの 2 つは、シェルの履歴に残らないようにエディタで書く（`nano .env.prod`）。

- `SEC_USER_AGENT`：実在する連絡先（例：`IR Insight you@example.com`）。SEC が必須にしている
- `OPENAI_API_KEY`：OpenAI の API キー

**`.env.prod` の内容は、パスワードマネージャーなどにも保管する。** DB のバックアップには含まれず、なくすと作り直しになる。

> `POSTGRES_USER` と `POSTGRES_PASSWORD` は、DB を最初に作るときだけ使われる。起動後に `.env.prod` だけを変えても反映されない。

## 6. 起動

以降の手順では、次の短縮形を使う。

```bash
echo "alias dc='docker compose -f docker-compose.prod.yml --env-file .env.prod'" >> ~/.bashrc
source ~/.bashrc
```

```bash
cd /opt/ir-insight
dc pull
dc up -d --no-build
dc ps -a
```

- `migrate` は `Exited (0)`、ほかの 7 つが `Up` になれば成功。`db`、`redis`、`backend`、`mcp-server` には `healthy` と出る
- `dc pull` が caddy で失敗するときは、[3](#3-caddy-のイメージを作る) が済んでいるか確かめる
- `--no-build` は、イメージがないときに誤ってサーバでビルドしないために付ける

## 7. ユーザと API キー

Web からの登録は閉じているので、CLI で作る（[ADR 0007](adr/0007-closed-registration-and-rate-limits.md)）。パスワードは 12 文字以上で、プロンプトで入力する。

```bash
dc exec backend node dist/scripts/user.js create --email you@example.com
```

Claude から使う API キーを発行する。**キーは一度しか表示されない。**

```bash
dc exec backend node dist/scripts/apikey.js create --email you@example.com --name claude-code
```

一覧は `apikey.js list --email ...`、失効は `apikey.js revoke --email ... --id ...`。

## 8. 動作確認

手元の端末で実行する。

```bash
DOMAIN=example.com
curl -sS -o /dev/null -w 'app      %{http_code}（200 が正しい）\n' https://app.$DOMAIN/
curl -sS -o /dev/null -w 'api      %{http_code}（401 が正しい）\n' https://api.$DOMAIN/ir/companies
curl -sS -o /dev/null -w 'internal %{http_code}（404 が正しい）\n' https://api.$DOMAIN/internal/companies
curl -sS -i -X POST https://mcp.$DOMAIN/mcp | grep -iE '^(HTTP|www-authenticate)'
curl -sS https://mcp.$DOMAIN/.well-known/oauth-protected-resource
```

MCP は、`401` と `WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"` が返れば正しい。最後のコマンドでは、`resource` が `https://mcp.example.com/mcp` になっていること。

続けて、実際に使ってみる。

1. **Web**：`https://app.example.com` にログインし、銘柄を 1 つ登録して決算が表示されることを確かめる
2. **Claude Code**：手元の端末で登録し、「ウォッチリストの銘柄を見せて」と頼む

   ```bash
   read -rs IRI_KEY   # API キーを貼り付けて Enter（画面と履歴に残さない）
   claude mcp add --transport http ir-insight https://mcp.example.com/mcp --header "Authorization: Bearer $IRI_KEY"
   unset IRI_KEY
   ```

3. **日次の取得**：サーバで、時刻を待たずに batch と同じ呼び出しをする。`200` と確認した銘柄数が出れば正しい

   ```bash
   dc exec batch node -e 'fetch(process.env.BACKEND_URL+"/api/companies/check-all",{method:"POST",headers:{"x-batch-secret":process.env.BATCH_SECRET}}).then(async r=>console.log(r.status,await r.text()))'
   ```

取得や要約の失敗は、`dc exec backend node dist/scripts/jobs.js failed` で確認する（[ADR 0003](adr/0003-earnings-job-failures-manual-rerun.md)）。

## 9. バックアップ

サーバで一度手動で実行し、`saved:` と出ることを確かめる。

```bash
./deploy/backup.sh
./deploy/restore.sh   # 引数なしなら一覧を出すだけ
```

`Unable to locate credentials` や `AccessDenied` になるときは、バケットの Resource access にインスタンスがアタッチされているか、リージョンが同じかを確かめる。

成功したら、日次で実行する（UTC 20:00 = 日本時間 5:00）。

```bash
(crontab -l 2>/dev/null; echo '0 20 * * * cd /opt/ir-insight && ./deploy/backup.sh >> backup.log 2>&1') | crontab -
crontab -l
```

失敗しても通知は来ない。翌日に `backup.log` を確かめ、その後もときどき見る。

## 更新と切り戻し

`main` の CI で `images` がすべて成功してから行う。

```bash
cd /opt/ir-insight
./deploy/backup.sh
git pull --ff-only
sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$(git rev-parse HEAD)/" .env.prod
dc pull && dc up -d --no-build
dc ps -a
```

`.env.example` に新しい必須の変数が増えていたら、先に `.env.prod` に足す。足りなければ起動前にエラーになる。

**切り戻し**は、前のコミットを指定して同じことをする。

```bash
git checkout --detach <前のコミットハッシュ>
sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$(git rev-parse HEAD)/" .env.prod
dc pull && dc up -d --no-build
```

- 元の流れに戻すときは、`git switch main` してから更新の手順を行う
- DB のマイグレーションは戻らない。スキーマの変更を含む更新を戻すときは、更新前のバックアップからの復元も必要になることがある

古いイメージはディスクに残る。ときどき `docker image prune -a` で、使っていないものを消す。

## 復元

```bash
./deploy/restore.sh          # 一覧
./deploy/restore.sh latest   # 最新のものから復元（確認を求められる）
dc up -d --no-build
```

インスタンスごと失ったときは、新しいインスタンスで 1（静的 IP とバケットのアタッチ）と 4 を行い、保管しておいた `.env.prod` を置いてから、上の手順を行う。詳しくは [ADR 0008](adr/0008-daily-db-backup.md)。

## 困ったとき

| 症状 | 確認すること |
|---|---|
| 状況がわからない | `dc ps -a` と `dc logs --tail 100 <サービス名>` |
| `required variable ... is missing` | `.env.prod` に、その変数があり、空でないか |
| https でつながらない | `dc logs caddy`。DNS が静的 IP を向いているか、80 と 443 が開いているか。失敗を繰り返すと Let's Encrypt の回数制限にかかるので、原因を直してから再起動する |
| 画面は出るがログインできない | `.env.prod` の `FRONTEND_URL` と、`API_PUBLIC_URL`（GitHub の変数と同じ値か） |
| batch や mcp-server が再起動を繰り返す | `dc logs <サービス名>` の先頭に、足りない設定の名前が出る |
| メモリ不足 | `free -h` と `docker stats --no-stream`。足りなければ 4GB のプランに移す |

`dc down -v` は、**DB と証明書を消す**ので使わない。止めるだけなら `dc stop`。

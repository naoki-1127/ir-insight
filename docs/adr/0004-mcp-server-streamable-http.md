# ADR 0004: mcp-server を Streamable HTTP のリモートサーバにする

- ステータス：採択
- 日付：2026-12-01

## 背景

mcp-server は stdio で動き、共有キー（`MCP_API_KEY`）で backend の Web 用 API を呼んでいた。Lightsail に載せて Claude Code や Claude アプリから接続するには、HTTP で公開し、利用者ごとに認証する必要がある。ユーザごとの API キーと内部 API は ADR 0002 で用意済み。

## 決定

### 構成

`mcp-server/internal/` を次のパッケージに分ける。

| パッケージ | 役割 |
|---|---|
| `config` | 環境変数 → `Config`。不足・不正なら起動時に終了する |
| `auth` | Bearer トークンの検証、`Principal`、MCP のミドルウェア |
| `backend` | backend 内部 API（`/internal/*`）のクライアント |
| `tools` | MCP のツール定義とハンドラ |
| `server` | HTTP のルーティング |

| パス | 内容 |
|---|---|
| `POST /mcp` | MCP（Streamable HTTP、`Stateless: true`）。Bearer トークン必須 |
| `GET /.well-known/oauth-protected-resource` | PRM（RFC 9728）。`resource` は `<PUBLIC_URL>/mcp` |
| `GET /.well-known/oauth-protected-resource/mcp` | 同上。RFC 9728 §3.1 のパス付きの形でも探しに来るクライアントがあるため |
| `GET /healthz` | 死活監視（Docker の HEALTHCHECK） |

### 認証と Principal

- `/mcp` は SDK の `auth.RequireBearerToken` で保護する。未認証なら 401 と `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource"` を返す
- トークンが `iri_` で始まれば API キーとして backend の `POST /internal/auth/api-key` で照合する。それ以外は backend に問い合わせずに 401 にする（OAuth はフェーズ 4 でここに分岐を足す）
- backend に到達できないなどの照合の失敗は 500 にし、応答の本文には内部の詳細を出さない（ログにだけ残す）
- **`AllowMissingExpiration: true` にする。** API キーは期限なしでも発行でき、期限と失効は backend が照合のたびに判定するため。OAuth の verifier を足すときは、その中で `exp` を必ず検証する
- ステートレスモードでは、ツールのハンドラの `ctx` に HTTP リクエストの値が引き継がれない。そこで MCP の受信ミドルウェア（`auth.MCPMiddleware`）で `req.Extra.TokenInfo` から `Principal` を作って `ctx` に入れ、ハンドラは `auth.PrincipalFrom(ctx)` からのみユーザを取得する
- ツール呼び出しは `user_id`・ツール名・所要時間を付けてログに残す（監査ログの土台）

### ツール

- `register_company`：引数は `ticker` だけ。EDGAR での実在確認は backend が行う（ADR 0001）
- `get_company`：ウォッチ中の銘柄と決算の一覧
- 動作確認用だった `ticker` ツール（固定値を返す）は削除する
- スコープ不足（backend の 403）はツールのエラーとして返す。5xx や通信エラーは汎用の文言にし、詳細はログに残す

### 設定

Compose 用の env では、他のサービスと名前がぶつからないように `MCP_PUBLIC_URL`、`MCP_AUTH_MODES` として定義し、コンテナには `PUBLIC_URL`、`AUTH_MODES` として渡す。本番（`APP_ENV=prod`）では `PUBLIC_URL` の https と、32 文字以上の `INTERNAL_API_SECRET` を必須にする。`AUTH_MODES=oauth` は未実装のため、指定すると起動時に終了する（検証なしで通ってしまうことを防ぐ）。

## 影響

- stdio の mcp-server と、Claude Code の stdio 接続設定は使えなくなる。`http://localhost:8081/mcp` に HTTP で接続し、`Authorization: Bearer <API キー>` を付ける
- backend の `authOrApiKeyMiddleware`（共有キー `MCP_API_KEY`）は mcp-server から使われなくなった。削除は別の変更で行う

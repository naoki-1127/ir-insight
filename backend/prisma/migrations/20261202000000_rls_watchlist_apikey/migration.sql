-- ADR 0005: Watchlist と ApiKey に Row Level Security を入れ、アプリ用のロールを分ける

-- Prisma はマイグレーションをトランザクションに包まないため、明示的に囲む。
BEGIN;

-- マイグレーションを実行するロール（テーブル所有者）は、下の SECURITY DEFINER 関数の所有者になる。
-- FORCE ROW LEVEL SECURITY は所有者にも RLS をかけるので、所有者が RLS をバイパスできないと
-- 関数が自分のユーザの行しか見えなくなる。そうならないよう、ここで確認して止める。
DO $$
BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'migration role % must be superuser or have BYPASSRLS', current_user;
  END IF;
END
$$;

-- アプリ用のグループロール。ログインはできず、権限だけを持つ。
-- ログイン用のロール（DATABASE_URL のユーザ）は `npm run db:app-role` でこのロールのメンバーとして作る。
-- ロールはクラスタ全体で共有されるため、既にあれば作らない。
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ir_app') THEN
    CREATE ROLE ir_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO ir_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ir_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ir_app;
-- マイグレーションの履歴はアプリから触らせない
REVOKE ALL ON "_prisma_migrations" FROM ir_app;
-- 今後のマイグレーションで作るテーブルにも同じ権限を付ける（所有者 = このマイグレーションを実行するロール）
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ir_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ir_app;

-- ユーザデータ：app.user_id（トランザクション内で set_config する）と一致する行だけを読み書きできる。
-- app.user_id が未設定なら current_setting(..., true) は NULL か '' になり、どの行にも一致しない（既定で拒否）。
ALTER TABLE "Watchlist" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Watchlist" FORCE ROW LEVEL SECURITY;
CREATE POLICY user_isolation ON "Watchlist"
  USING ("userId" = current_setting('app.user_id', true))
  WITH CHECK ("userId" = current_setting('app.user_id', true));

ALTER TABLE "ApiKey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ApiKey" FORCE ROW LEVEL SECURITY;
CREATE POLICY user_isolation ON "ApiKey"
  USING ("userId" = current_setting('app.user_id', true))
  WITH CHECK ("userId" = current_setting('app.user_id', true));

-- RLS の例外 1：API キーの照合。ユーザが決まる前に行うため、ハッシュで 1 件だけ引ける関数にする。
-- 判定（失効・期限）は呼び出し側で行う。キーのハッシュ以外の列（name など）は返さない。
CREATE FUNCTION auth_lookup_api_key(p_key_hash text)
RETURNS TABLE ("id" text, "userId" text, "scopes" text[], "expiresAt" timestamp(3), "revokedAt" timestamp(3))
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT k."id", k."userId", k."scopes", k."expiresAt", k."revokedAt"
  FROM "ApiKey" k
  WHERE k."keyHash" = p_key_hash
$$;

-- RLS の例外 2：日次の新着チェック（batch → check-all）。ユーザをまたいで、
-- アーカイブされていないウォッチがある銘柄の ID だけを返す（誰がウォッチしているかは返さない）。
CREATE FUNCTION watched_company_ids()
RETURNS TABLE ("companyId" text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT w."companyId" FROM "Watchlist" w WHERE w."archivedAt" IS NULL
$$;

REVOKE ALL ON FUNCTION auth_lookup_api_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION watched_company_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup_api_key(text) TO ir_app;
GRANT EXECUTE ON FUNCTION watched_company_ids() TO ir_app;

COMMIT;

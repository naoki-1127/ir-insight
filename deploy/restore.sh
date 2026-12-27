#!/usr/bin/env bash
# バックアップから本番の DB を復元する（ADR 0008）。
#
#   ./deploy/restore.sh                             # バックアップの一覧
#   ./deploy/restore.sh latest                      # 最新のものから復元
#   ./deploy/restore.sh db/20270101T180000Z.dump    # 指定したものから復元
#
# 別名の DB に復元し、成功してから今の DB と入れ替える。途中で失敗しても今の DB は変わらない。
# 入れ替える前の DB は、名前を変えて残す。
set -euo pipefail
. "$(dirname "$0")/lib.sh"

backups=$(list_backups) || die "バックアップの一覧を取得できません"
if [ $# -eq 0 ]; then
  printf '%s\n' "$backups"
  exit 0
fi

key=$1
[ "$key" != latest ] || key=$(printf '%s\n' "$backups" | tail -n 1)
[ -n "$key" ] || die "バックアップがありません"
grep -Fxq -- "$key" <<<"$backups" || die "バックアップが見つかりません: $key"

echo "復元するバックアップ: s3://$BACKUP_BUCKET/$key"
echo "今の DB と入れ替えます。backend、mcp-server、batch は停止します。"
read -r -p "続けるには restore と入力してください: " answer || die "中止しました"
[ "$answer" = restore ] || die "中止しました"

dump=$(mktemp)
trap 'rm -f "$dump"' EXIT
aws_cli s3 cp --only-show-errors "s3://$BACKUP_BUCKET/$key" - </dev/null >"$dump" || die "ダウンロードに失敗しました"

compose up -d --wait db
in_db 'pg_restore --list' <"$dump" >/dev/null || die "ダンプを読めません"

# ロールは pg_dump に含まれない。新しいサーバでも権限（GRANT）を復元できるように、先に作っておく
in_db 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d postgres' <<'SQL'
DROP DATABASE IF EXISTS restore_tmp;
CREATE DATABASE restore_tmp TEMPLATE template0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ir_app') THEN
    CREATE ROLE ir_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
SQL
in_db 'pg_restore --exit-on-error --single-transaction --no-owner -U "$POSTGRES_USER" -d restore_tmp' <"$dump" ||
  die "復元に失敗しました（今の DB は変わっていません）"
log "restored into restore_tmp"

compose stop backend mcp-server batch
old=before_restore_$(date -u +%Y%m%d%H%M%S)
in_db "psql -v ON_ERROR_STOP=1 -q -U \"\$POSTGRES_USER\" -d postgres -v db=\"\$POSTGRES_DB\" -v old=$old" <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'db' \g /dev/null
BEGIN;
ALTER DATABASE :"db" RENAME TO :"old";
ALTER DATABASE restore_tmp RENAME TO :"db";
COMMIT;
SQL

log "done: 元の DB は $old という名前で残しました"
cat <<MSG

次のコマンドでアプリを起動してください（アプリ用ロールの作成と、不足しているマイグレーションの適用も行われます）：
  docker compose -f docker-compose.prod.yml --env-file $ENV_FILE up -d

動作を確認できたら、元の DB を消してください：
  docker compose -f docker-compose.prod.yml --env-file $ENV_FILE exec db sh -c 'dropdb -U "\$POSTGRES_USER" $old'
MSG

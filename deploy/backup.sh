#!/usr/bin/env bash
# 本番の DB を pg_dump し、Lightsail のバケットに保存する（ADR 0008）。サーバの cron で 1 日 1 回実行する。
#
#   ./deploy/backup.sh
#
# 古いものは、新しいバックアップの保存に成功したあとで消す。
set -euo pipefail
. "$(dirname "$0")/lib.sh"

BACKUP_KEEP=$(env_value BACKUP_KEEP)
BACKUP_KEEP=${BACKUP_KEEP:-30}
[[ $BACKUP_KEEP =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a positive integer: $BACKUP_KEEP"

dump=$(mktemp)
trap 'rm -f "$dump"' EXIT
key=$BACKUP_PREFIX$(date -u +%Y%m%dT%H%M%SZ).dump

in_db 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >"$dump" || die "pg_dump に失敗しました"
# 壊れたファイルを保存して古いものを消さないように、読めることを確かめる
in_db 'pg_restore --list' <"$dump" >/dev/null || die "作成したダンプを読めません"

aws_cli s3 cp --only-show-errors - "s3://$BACKUP_BUCKET/$key" <"$dump" || die "アップロードに失敗しました"
size=$(wc -c <"$dump" | tr -d ' ')
stored=$(aws_cli s3api head-object --bucket "$BACKUP_BUCKET" --key "$key" --query ContentLength --output text </dev/null)
[ "$size" = "$stored" ] || die "保存したサイズが一致しません（$size / $stored）"
log "saved: s3://$BACKUP_BUCKET/$key ($size bytes)"

# 新しい順に BACKUP_KEEP 個を残す。日付ではなく個数で数えるので、cron が止まっていても最後の世代は消えない
backups=$(list_backups) || die "バックアップの一覧を取得できません"
printf '%s\n' "$backups" | sort -r | tail -n "+$((BACKUP_KEEP + 1))" | while IFS= read -r old; do
  [ -n "$old" ] || continue
  aws_cli s3 rm --only-show-errors "s3://$BACKUP_BUCKET/$old" </dev/null || die "削除に失敗しました: $old"
  log "deleted: $old"
done

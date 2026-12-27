# shellcheck shell=bash
# backup.sh と restore.sh の共通処理（単体では実行しない）

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
umask 077 # ダンプには全ユーザのデータが入るので、自分以外に読ませない

ENV_FILE=${ENV_FILE:-.env.prod}
BACKUP_PREFIX=db/
KEY_PATTERN='^db/[0-9]{8}T[0-9]{6}Z\.dump$'
AWS_CLI_IMAGE=amazon/aws-cli:2.44.8

log() { echo "[$(basename "$0")] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
die() {
  log "ERROR: $*" >&2
  exit 1
}

[ -f "$ENV_FILE" ] || die "$ENV_FILE がありません"

# .env.prod は Compose の書式で、シェルとして読み込むと壊れる値（CRON_SCHEDULE など）がある。必要な値だけを取り出す
env_value() {
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

BACKUP_BUCKET=$(env_value BACKUP_BUCKET)
BACKUP_REGION=$(env_value BACKUP_REGION)
[ -n "$BACKUP_BUCKET" ] || die "BACKUP_BUCKET is not set"
[ -n "$BACKUP_REGION" ] || die "BACKUP_REGION is not set"

compose() {
  docker compose -f docker-compose.prod.yml --env-file "$ENV_FILE" "$@"
}

# db コンテナの中で実行する。接続先のユーザと DB 名は、コンテナの POSTGRES_USER と POSTGRES_DB を使う
in_db() {
  compose exec -T db sh -c "$1"
}

# 認証は、バケットにアタッチしたインスタンスの権限を使う（アクセスキーは置かない）。
# インスタンスのメタデータに届くように --network host で動かす。
# AWS_* は、設定されているときだけコンテナに渡る（ほかの S3 互換ストレージや検証用）
aws_cli() {
  docker run --rm -i --network host \
    -e AWS_REGION="$BACKUP_REGION" \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_ENDPOINT_URL \
    "$AWS_CLI_IMAGE" "$@"
}

# このスクリプトが作ったバックアップのキーを、古い順に出す。
# aws_cli は標準入力を読むので、呼び出し元の入力（restore.sh の確認など）を奪わないように閉じておく
list_backups() {
  local out
  out=$(aws_cli s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix "$BACKUP_PREFIX" \
    --query 'Contents[].[Key]' --output text </dev/null) || return 1
  printf '%s\n' "$out" | grep -E "$KEY_PATTERN" | sort || true
}

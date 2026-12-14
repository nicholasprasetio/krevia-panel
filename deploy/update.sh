#!/usr/bin/env bash
# Update an existing Krevia Panel install in place.
#
#   sudo bash deploy/update.sh [--source <dir>] [--node-major <n>] [--no-restart]
#
# Keeps /etc/krevia (config, KP_SECRET) and /var/lib/krevia (database, data). Backs up the database first,
# then: rsync the new source -> npm ci -> build web -> restart. When the new version does not come up the previous
# code is restored automatically (the database backup stays in /var/backups/krevia/updates).
set -Eeuo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"
LOG_FILE=/var/log/krevia-update.log

SOURCE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"; NODE_MAJOR=""; NO_RESTART=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --source) SOURCE_DIR=$(cd "${2:?}" && pwd); shift 2 ;;
    --node-major) NODE_MAJOR=${2:?}; shift 2 ;;
    --no-restart) NO_RESTART=1; shift ;;
    -h|--help) sed -n '2,9p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) die "Opsi tidak dikenal / unknown option: $1" ;;
  esac
done

need_root
mkdir -p "$(dirname "$LOG_FILE")"; touch "$LOG_FILE"; chmod 0600 "$LOG_FILE"
exec > >(tee -a "$LOG_FILE") 2>&1
trap 'on_error $LINENO "$BASH_COMMAND"' ERR
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
echo "=== Krevia update started $(date -Is) ==="

step "Preflight"
[[ -f $KP_ENV_FILE_PATH && -d $KP_APP_DIR ]] || die "Panel belum terpasang (tidak ada $KP_ENV_FILE_PATH atau $KP_APP_DIR). Jalankan install.sh."
[[ -f $SOURCE_DIR/server/src/main.ts && -f $SOURCE_DIR/package.json ]] || die "--source $SOURCE_DIR bukan repositori Krevia Panel."
[[ $(realpath "$SOURCE_DIR") != "$(realpath "$KP_APP_DIR")" ]] || die "Sumber update tidak boleh sama dengan $KP_APP_DIR."
DATA_DIR=$(kv_get "$KP_ENV_FILE_PATH" KP_DATA_DIR); DATA_DIR=${DATA_DIR:-$KP_DATA_PATH}
INTERNAL_PORT=$(kv_get "$KP_ENV_FILE_PATH" KP_PORT); INTERNAL_PORT=${INTERNAL_PORT:-12087}
# Installs from before KP_PANEL_PORT existed: take the public port from the panel's nginx vhost (the firewall module and mail links need it).
if [[ -z $(kv_get "$KP_ENV_FILE_PATH" KP_PANEL_PORT) ]]; then
  _pp=$(sed -n 's/^[[:space:]]*listen[[:space:]]\+\([0-9]\+\)[[:space:]]\+ssl.*/\1/p' /etc/nginx/conf.d/10-krevia-panel.conf 2>/dev/null | head -n 1)
  [[ $_pp =~ ^[0-9]+$ ]] && kv_set "$KP_ENV_FILE_PATH" KP_PANEL_PORT "$_pp"
fi
OLD_VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$KP_APP_DIR/package.json" | head -n 1)
NEW_VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$SOURCE_DIR/package.json" | head -n 1)
log "versi $OLD_VERSION -> $NEW_VERSION, sumber $SOURCE_DIR"

if [[ -n $NODE_MAJOR ]]; then
  [[ $(node_installed_major) -ge $NODE_MAJOR ]] || install_node "$NODE_MAJOR"
elif [[ $(node_installed_major) -lt 24 ]]; then
  install_node 26
fi

step "Cadangan database sebelum update"
TS=$(date +%Y%m%d-%H%M%S)
BK=/var/backups/krevia/updates/$TS
install -d -m 0700 /var/backups/krevia /var/backups/krevia/updates "$BK"
DB_PATH=$(kv_get "$KP_ENV_FILE_PATH" KP_DB_PATH); DB_PATH=${DB_PATH:-$DATA_DIR/krevia.db}
if [[ -f $DB_PATH ]]; then
  /usr/local/bin/node --input-type=module -e '
    import { DatabaseSync, backup } from "node:sqlite";
    const [src, dest] = process.argv.slice(1);
    const db = new DatabaseSync(src);
    await backup(db, dest);
    db.close();
  ' "$DB_PATH" "$BK/krevia.db"
  chmod 0600 "$BK/krevia.db"
  ok "database -> $BK/krevia.db"
else
  warn "database $DB_PATH tidak ditemukan - tidak ada yang dicadangkan"
fi
cp -a "$KP_ENV_FILE_PATH" "$BK/krevia.env"
# keep the last 10 update backups
ls -1dt /var/backups/krevia/updates/*/ 2>/dev/null | tail -n +11 | xargs -r rm -rf

step "Simpan kode lama untuk rollback"
PREV=/opt/krevia-panel.prev
rm -rf "$PREV"; install -d -m 0700 -o root -g root "$PREV"
# env files stay out of the rollback copy (ENV_EXCLUDES, lib/common.sh): a rollback must never bring back one that
# sync_source removed, because the restored old config.ts would read it
rsync -a --chmod=go-w --exclude=node_modules "${ENV_EXCLUDES[@]}" "$KP_APP_DIR"/ "$PREV"/
chmod 0700 "$PREV"
ok "kode lama -> $PREV"

rollback() {
  warn "update gagal - mengembalikan kode lama"
  rsync -a --delete --exclude=node_modules "${ENV_EXCLUDES[@]}" "$PREV"/ "$KP_APP_DIR"/
  remove_stale_env_files "$KP_APP_DIR"
  harden_file_modes
  if [[ -f $BK/krevia.env ]] && ! grep -q '^KP_SOCKET=' "$BK/krevia.env"; then
    # the old code only knows loopback TCP: restore the pre-update env and the nginx upstream it expects
    cp -a "$BK/krevia.env" "$KP_ENV_FILE_PATH"
    sed -i -E "s|^([[:space:]]*)server unix:[^;]+;|\1server 127.0.0.1:$INTERNAL_PORT;|" /etc/nginx/conf.d/10-krevia-panel.conf 2>/dev/null || true
    rm -f /etc/nginx/conf.d/11-krevia-panel-hooks.conf
    nginx -t >/dev/null 2>&1 && systemctl reload nginx || true
  fi
  (cd "$KP_APP_DIR" && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1) || true
  systemctl restart krevia-panel || true
}

step "Kode baru"
# The subshell's status is read afterwards, never tested directly: bash ignores errexit inside a command whose status
# is tested (if, while, &&, ||), even when the subshell runs `set -e` itself, so a failed rsync, npm ci or web build
# would count as success and the rollback below would never run.
trap - ERR
set +e
( set -e; sync_source "$SOURCE_DIR"; build_panel )
BUILD_RC=$?
set -e
trap 'on_error $LINENO "$BASH_COMMAND"' ERR
if [[ $BUILD_RC -eq 0 ]]; then
  ok "kode baru dibangun"
else
  rollback
  die "build gagal (exit $BUILD_RC); kode lama dipulihkan. Cadangan database: $BK"
fi

if [[ $NO_RESTART -eq 1 ]]; then
  warn "--no-restart: jalankan 'systemctl restart krevia-panel' sendiri"
  exit 0
fi

step "Restart layanan"
# unix socket + loopback-only webhook listener + no-shell sshd group (idempotent migration of older installs)
migrate_panel_socket "$SOURCE_DIR/deploy/nginx" || true
# HTTP/2 syntax for this nginx (1.24 on Ubuntu 24.04 rejects `http2 on;`): env flag for the panel's vhosts + the panel vhost itself
sync_nginx_http2_flag
if nginx_http2_legacy && grep -q 'http2 on;' /etc/nginx/conf.d/10-krevia-panel.conf 2>/dev/null; then
  nginx_http2_filter </etc/nginx/conf.d/10-krevia-panel.conf | put_file /etc/nginx/conf.d/10-krevia-panel.conf 0644
fi
configure_ssh_hosting
fix_template_orphans
ensure_modsecurity_base
sync_noshell_group
harden_file_modes
harden_mail_maps
isolate_webmail
migrate_run_etc
install -d -m 0755 /var/lib/krevia-acme /var/lib/krevia-acme/.well-known /var/lib/krevia-acme/.well-known/acme-challenge   # shared ACME webroot every vhost now points at
[[ -f /etc/ufw/before.rules ]] && configure_smtp_egress
( source "$SCRIPT_DIR/lib/configure.sh" && configure_mail_sender_policy ) || warn "kebijakan pengirim gagal diterapkan / sender policy not applied"
if command -v fail2ban-client >/dev/null 2>&1; then
  if ( source "$SCRIPT_DIR/lib/configure.sh" && configure_panel_jail && fail2ban-client -t >/dev/null 2>&1 && fail2ban-client reload >/dev/null 2>&1 ); then
    ok "fail2ban: jail login panel / panel login jail"
  else
    warn "jail fail2ban panel gagal diperbarui / panel fail2ban jail not updated"
  fi
fi
[[ -f $SCRIPT_DIR/systemd/krevia-panel.service ]] && install -m 0644 "$SCRIPT_DIR/systemd/krevia-panel.service" /etc/systemd/system/krevia-panel.service
systemctl daemon-reload
systemctl restart krevia-panel
if wait_for_panel "$INTERNAL_PORT"; then
  ok "panel $NEW_VERSION berjalan"
else
  journalctl -u krevia-panel -n 30 --no-pager || true
  rollback
  wait_for_panel "$INTERNAL_PORT" || true
  die "panel baru tidak naik; kode lama dipulihkan. Cadangan database: $BK"
fi
nginx -t >/dev/null 2>&1 && systemctl reload nginx || true

# Existing vhosts keep the rendering of the version that wrote them (ACME webroot, PHP socket, headers): re-render every site
# with the new code (same path as the panel; nginx -t + rollback per account).
step "Render ulang vhost nginx semua situs"
if RR_OUT=$(cd "$KP_APP_DIR" && KP_ENV_FILE="$KP_ENV_FILE_PATH" /usr/local/bin/node server/src/cli/rerender-vhosts.ts 2>&1); then
  printf '%s\n' "$RR_OUT" | tail -n 3
  ok "vhost dirender ulang"
else
  printf '%s\n' "$RR_OUT" | tail -n 15
  warn "render ulang vhost ada yang gagal - jalankan manual: cd $KP_APP_DIR && KP_ENV_FILE=$KP_ENV_FILE_PATH /usr/local/bin/node server/src/cli/rerender-vhosts.ts"
fi
echo
echo "Update selesai / update complete: $OLD_VERSION -> $NEW_VERSION"
echo "Cadangan database: $BK   Log: $LOG_FILE"

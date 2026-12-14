#!/usr/bin/env bash
# Krevia Panel (K-Panel) installer for Ubuntu 26.04 LTS and 24.04 LTS (24.04: PHP 8.5, Dovecot 2.4 and acme.sh from
# upstream repositories, see lib/common.sh "Ubuntu releases").
#
#   sudo bash deploy/install.sh --hostname panel.example.com --admin-email you@example.com
#
# Idempotent: it can be re-run safely (KP_SECRET, the database and the admin account are kept).
# Log: /var/log/krevia-install.log     Docs: docs/INSTALL.md
set -Eeuo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"
LOG_FILE=/var/log/krevia-install.log

usage() {
  cat <<'EOF'
Usage: install.sh [options]
  --hostname <fqdn>       server host name (default: the current FQDN, `hostname -f`)
  --admin-email <email>   e-mail of the first super admin (default: admin@<hostname>)
  --admin-user <name>     login of the first super admin (default: admin)
  --panel-port <port>     public HTTPS port of the panel (default: 2087)
  --internal-port <port>  loopback port of the nginx webhook listener (/api/hooks/ only, default: 12087); the panel itself uses a unix socket
  --source <dir>          panel source (default: the repository that contains this script)
  --node-major <n>        Node.js major to install from nodejs.org (default: 26, minimum 24)
  --skip-firewall         do not touch ufw
  --force                 continue on an unsupported Ubuntu release
  -h, --help              this help
EOF
}

HOSTNAME_FQDN=""; ADMIN_EMAIL=""; ADMIN_USER="admin"; PANEL_PORT=2087; INTERNAL_PORT=""
SOURCE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"; NODE_MAJOR=26; SKIP_FIREWALL=0; FORCE=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --hostname) HOSTNAME_FQDN=${2:?}; shift 2 ;;
    --admin-email) ADMIN_EMAIL=${2:?}; shift 2 ;;
    --admin-user) ADMIN_USER=${2:?}; shift 2 ;;
    --panel-port) PANEL_PORT=${2:?}; shift 2 ;;
    --internal-port) INTERNAL_PORT=${2:?}; shift 2 ;;
    --source) SOURCE_DIR=$(cd "${2:?}" && pwd); shift 2 ;;
    --node-major) NODE_MAJOR=${2:?}; shift 2 ;;
    --skip-firewall) SKIP_FIREWALL=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "Opsi tidak dikenal / unknown option: $1" ;;
  esac
done

need_root
mkdir -p "$(dirname "$LOG_FILE")"; touch "$LOG_FILE"; chmod 0600 "$LOG_FILE"
exec 3>&1   # fd 3 = the real terminal: the generated admin password is shown there only, never written to the log
exec > >(tee -a "$LOG_FILE") 2>&1
trap 'on_error $LINENO "$BASH_COMMAND"' ERR
echo "=== Krevia install started $(date -Is) ==="

export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1 LC_ALL=C.UTF-8
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# ------------------------------------------------------------------------------------------------ preflight
step "Preflight"
. /etc/os-release
if [[ ${ID:-} != ubuntu || " ${SUPPORTED_UBUNTU[*]} " != *" ${VERSION_ID:-} "* ]]; then
  [[ $FORCE -eq 1 ]] || die "Hanya Ubuntu ${SUPPORTED_UBUNTU[*]} LTS yang didukung (ini: ${PRETTY_NAME:-?}). Gunakan --force untuk memaksa."
  warn "Rilis tidak didukung (${PRETTY_NAME:-?}) - dilanjutkan karena --force."
fi
[[ -d /run/systemd/system ]] || die "systemd tidak berjalan (PID 1 bukan systemd)."
[[ -f $SOURCE_DIR/server/src/main.ts && -f $SOURCE_DIR/package.json ]] || die "--source $SOURCE_DIR bukan repositori Krevia Panel."
[[ $PANEL_PORT =~ ^[0-9]+$ && $PANEL_PORT -ge 1024 && $PANEL_PORT -le 65535 ]] || die "--panel-port harus 1024-65535."
[[ -n $INTERNAL_PORT ]] || INTERNAL_PORT=$(kv_get "$KP_ENV_FILE_PATH" KP_PORT)
[[ -n $INTERNAL_PORT ]] || INTERNAL_PORT=12087
[[ $INTERNAL_PORT =~ ^[0-9]+$ && $INTERNAL_PORT -ne $PANEL_PORT ]] || die "--internal-port tidak valid atau sama dengan --panel-port."
[[ $NODE_MAJOR =~ ^[0-9]+$ && $NODE_MAJOR -ge 24 ]] || die "--node-major minimal 24."
if [[ -z $HOSTNAME_FQDN ]]; then
  HOSTNAME_FQDN=$(hostname -f 2>/dev/null || hostname)
fi
HOSTNAME_FQDN=$(printf '%s' "$HOSTNAME_FQDN" | tr 'A-Z' 'a-z')
[[ $HOSTNAME_FQDN =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] \
  || die "Nama host '$HOSTNAME_FQDN' bukan FQDN yang valid. Berikan dengan --hostname panel.contoh.com"
HOST_SHORT=${HOSTNAME_FQDN%%.*}
HOST_DOMAIN=${HOSTNAME_FQDN#*.}
[[ -n $ADMIN_EMAIL ]] || ADMIN_EMAIL="admin@$HOSTNAME_FQDN"
[[ $ADMIN_EMAIL =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "--admin-email tidak valid."
SERVER_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src"){print $(i+1); exit}}' || true)
[[ -n $SERVER_IP ]] || SERVER_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
IS_WSL=0; grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null && IS_WSL=1
log "hostname=$HOSTNAME_FQDN ip=${SERVER_IP:-?} panel-port=$PANEL_PORT internal-port=$INTERNAL_PORT source=$SOURCE_DIR wsl=$IS_WSL"
ok "preflight"

# ------------------------------------------------------------------------------------------------ a. packages
step "Paket apt"
echo "postfix postfix/main_mailer_type select Internet Site" | debconf-set-selections
echo "postfix postfix/mailname string $HOSTNAME_FQDN" | debconf-set-selections
echo "postfix postfix/destinations string $HOSTNAME_FQDN, localhost.localdomain, localhost" | debconf-set-selections
echo "roundcube-core roundcube/dbconfig-install boolean true" | debconf-set-selections
echo "roundcube-core roundcube/database-type select sqlite3" | debconf-set-selections
echo "roundcube-core roundcube/reconfigure-webserver multiselect" | debconf-set-selections
echo "pure-ftpd-common pure-ftpd/standalone-or-inetd select standalone" | debconf-set-selections 2>/dev/null || true
echo "iptables-persistent iptables-persistent/autosave_v4 boolean false" | debconf-set-selections 2>/dev/null || true

APT_OPTS=(-o DPkg::Lock::Timeout=900 -o Acquire::Retries=3)
apt-get "${APT_OPTS[@]}" update -qq
if ubuntu_needs_extra_repos; then setup_extra_repos; fi
PACKAGES=(
  # base
  ca-certificates curl wget gnupg openssl rsync xz-utils unzip zip bzip2 tar gzip git cron logrotate rsyslog procps acl
  dnsutils iproute2 openssh-server openssh-client build-essential python3 python3-venv python3-pip apache2-utils
  # web + PHP
  nginx libnginx-mod-http-modsecurity modsecurity-crs
  php8.5-fpm php8.5-cli php8.5-common php8.5-mysql php8.5-pgsql php8.5-sqlite3 php8.5-curl php8.5-mbstring php8.5-xml
  php8.5-zip php8.5-intl php8.5-bcmath php8.5-soap php8.5-readline php8.5-gd php8.5-imagick php8.5-redis
  composer
  # databases
  mariadb-server mariadb-client postgresql postgresql-client
  # DNS
  bind9 bind9-utils bind9-dnsutils
  # mail
  postfix dovecot-core dovecot-imapd dovecot-pop3d dovecot-lmtpd dovecot-sieve rspamd redis-server
  roundcube-core roundcube-sqlite3
  # FTP, quota, security (nftables: fail2ban default banaction calls `nft`; fail2ban only Recommends it)
  pure-ftpd pure-ftpd-common quota ufw nftables fail2ban clamav clamav-freshclam clamav-daemon
)
# TLS issuance (used by the SSL module): a distro package on 26.04, the pinned upstream release on 24.04
if ! ubuntu_needs_extra_repos; then PACKAGES+=(acme.sh); fi
apt-get "${APT_OPTS[@]}" install -y --no-install-recommends "${PACKAGES[@]}"
if ubuntu_needs_extra_repos; then install_acme_sh; fi
# Optional packages (not fatal when missing): cron/unattended upgrades for the Server module
apt-get "${APT_OPTS[@]}" install -y --no-install-recommends unattended-upgrades needrestart 2>/dev/null || warn "unattended-upgrades/needrestart tidak terpasang"
ok "paket terpasang"

# ------------------------------------------------------------------------------------------------ b. Node.js
step "Node.js >= 24 (nodejs.org, checksum SHA-256)"
if [[ $(node_installed_major) -ge $NODE_MAJOR ]]; then
  ok "Node.js $(/usr/local/bin/node -v) sudah terpasang"
else
  install_node "$NODE_MAJOR"
  ok "Node.js $(/usr/local/bin/node -v)"
fi

# ------------------------------------------------------------------------------------------------ c. panel code
step "Kode panel ke $KP_APP_DIR"
sync_source "$SOURCE_DIR"
build_panel
ok "panel dibangun"

# ------------------------------------------------------------------------------------------------ d. environment
step "Konfigurasi /etc/krevia/krevia.env"
install -d -m 0700 -o root -g root "$KP_ETC_DIR" "$KP_ETC_DIR/resellers"
install -d -m 0755 -o root -g root "$KP_ETC_DIR/hooks"
install -d -m 0755 -o root -g root /etc/krevia-run /etc/krevia-run/apps /etc/krevia-run/redis   # app wrappers + redis configs: read by the account user, so NOT under the root-only /etc/krevia
install -d -m 0711 -o root -g root "$KP_ETC_DIR/ssl"
install -d -m 0700 -o root -g root "$KP_DATA_PATH"
install -d -m 0700 -o root -g root /var/backups/krevia /var/backups/krevia/inbox
install -d -m 0751 -o root -g root /var/log/krevia
touch "$KP_ENV_FILE_PATH"; chmod 0600 "$KP_ENV_FILE_PATH"; chown root:root "$KP_ENV_FILE_PATH"
NEW_SECRET=0
SECRET=$(kv_get "$KP_ENV_FILE_PATH" KP_SECRET)
if [[ ${#SECRET} -lt 32 ]]; then
  SECRET=$(openssl rand -base64 48 | tr -d '\n=+/' | cut -c1-64)
  NEW_SECRET=1
fi
kv_set "$KP_ENV_FILE_PATH" KP_MODE linux
# The panel listens on a unix socket only root and the nginx group can enter (tenants cannot reach it, so X-Forwarded-For
# is trusted on that listener only). KP_PORT is just the loopback port of the nginx webhook listener.
# Re-run over the old TCP setup: the old panel still holds 127.0.0.1:KP_PORT, which now belongs to the nginx hook listener.
if [[ -z $(kv_get "$KP_ENV_FILE_PATH" KP_SOCKET) ]]; then systemctl stop krevia-panel 2>/dev/null || true; fi
kv_set "$KP_ENV_FILE_PATH" KP_SOCKET "$PANEL_SOCKET"
kv_set "$KP_ENV_FILE_PATH" KP_SOCKET_GROUP www-data
kv_set "$KP_ENV_FILE_PATH" KP_PORT "$INTERNAL_PORT"
kv_set "$KP_ENV_FILE_PATH" KP_PANEL_PORT "$PANEL_PORT"
kv_del "$KP_ENV_FILE_PATH" KP_HOST
kv_del "$KP_ENV_FILE_PATH" KP_TRUST_PROXY
kv_set "$KP_ENV_FILE_PATH" KP_DATA_DIR "$KP_DATA_PATH"
kv_set "$KP_ENV_FILE_PATH" KP_BACKUP_DIR /var/backups/krevia
kv_set "$KP_ENV_FILE_PATH" KP_HOME_BASE /home
kv_set "$KP_ENV_FILE_PATH" KP_SECRET "$SECRET"
kv_set "$KP_ENV_FILE_PATH" KP_LOG_LEVEL info
kv_set "$KP_ENV_FILE_PATH" NODE_ENV production
kv_del "$KP_ENV_FILE_PATH" KP_DEMO
unset SECRET
ok "krevia.env (0600) - KP_SECRET $([[ $NEW_SECRET -eq 1 ]] && echo dibuat || echo dipertahankan)"

# ------------------------------------------------------------------------------------------------ h. first admin
step "Super admin pertama (tanpa jendela setup terbuka)"
ADMIN_FILE=/root/krevia-initial-admin.txt
ADMIN_STATE=exists
ns_args=()
if [[ $HOSTNAME_FQDN == *.*.* ]]; then ns_args=(--ns1 "ns1.$HOST_DOMAIN" --ns2 "ns2.$HOST_DOMAIN"); fi
ADMIN_STATE=$(cd "$KP_APP_DIR" && KP_ENV_FILE="$KP_ENV_FILE_PATH" /usr/local/bin/node server/src/cli/create-admin.ts \
  --username "$ADMIN_USER" --email "$ADMIN_EMAIL" --hostname "$HOSTNAME_FQDN" --ip "${SERVER_IP:-}" \
  "${ns_args[@]}" --password-file "$ADMIN_FILE" | tail -n 1)
kv_del "$KP_ENV_FILE_PATH" KP_SETUP_TOKEN   # no setup window: the admin exists (or must be created by the CLI)
case $ADMIN_STATE in
  created) ok "super admin '$ADMIN_USER' dibuat; kredensial di $ADMIN_FILE (0600)" ;;
  exists)  ok "pengguna sudah ada - tidak ada yang diubah" ;;
  *) die "create-admin gagal: $ADMIN_STATE" ;;
esac

# ------------------------------------------------------------------------------------------------ system-wide basics
step "Nama host, jam, direktori dasar"
if [[ $(hostname) != "$HOST_SHORT" && $IS_WSL -eq 0 ]]; then
  hostnamectl set-hostname "$HOSTNAME_FQDN" || warn "hostnamectl gagal"
fi
{
  sed -i '/# BEGIN Krevia Panel hostname/,/# END Krevia Panel hostname/d' /etc/hosts
  {
    echo "# BEGIN Krevia Panel hostname"
    echo "127.0.1.1 $HOSTNAME_FQDN $HOST_SHORT"
    [[ -n $SERVER_IP ]] && echo "$SERVER_IP $HOSTNAME_FQDN $HOST_SHORT"
    echo "# END Krevia Panel hostname"
  } >>/etc/hosts
}
install -d -m 0750 -o root -g adm /var/log/krevia/domains
touch /var/log/krevia/panel.log
install -d -m 0700 "$KP_DATA_PATH/ssh-private" "$KP_DATA_PATH/quarantine" "$KP_DATA_PATH/tmp" "$KP_DATA_PATH/db-backups" "$KP_DATA_PATH/db-uploads" "$KP_DATA_PATH/acme.sh"
install -d -m 0711 /var/lib/krevia-apps /var/lib/krevia-apps/xfer   # outside the 0700 data dir: the account user copies staged files from xfer/
install -d -m 0700 /var/lib/krevia-apps/backups /var/lib/krevia-apps/tmp
install -d -m 0755 /var/lib/krevia-backup-work /var/cache/krevia/apps   # backup staging lives OUTSIDE the 0700 data dir: the restore `cp` runs as the account user
install -d -m 0755 /var/lib/krevia-acme /var/lib/krevia-acme/.well-known /var/lib/krevia-acme/.well-known/acme-challenge   # outside the 0700 data dir: nginx (www-data) must be able to read challenge files
install -d -m 0755 /etc/nginx/krevia /etc/nginx/krevia/htpasswd /etc/nginx/krevia/errorpages /etc/nginx/krevia/modsec
install -d -m 0755 /etc/nginx/snippets /etc/nginx/sites-enabled /etc/nginx/conf.d
install -d -m 0750 -o root -g postfix /etc/postfix/krevia   # maps list every mailbox: root + postfix only (harden_mail_maps)
install -d -m 0750 -o root -g dovecot /etc/dovecot/krevia
install -d -m 0755 /etc/dovecot/krevia/sieve-before
install -d -m 0755 /usr/local/sbin
getent group www-data >/dev/null || groupadd -r www-data
getent group procview >/dev/null || groupadd -r procview
install -d -m 0755 /etc/needrestart/conf.d
put_file /etc/needrestart/conf.d/krevia.conf 0644 <<'EOF'
# Never restart the Krevia panel in the middle of an apt job.
$nrconf{override_rc}{qr(^krevia)} = 0;
EOF
ok "direktori dasar"

# ------------------------------------------------------------------------------------------------ TLS placeholders
step "Sertifikat self-signed sementara untuk $HOSTNAME_FQDN"
make_selfsigned() { # <dir> <cn> <mode-for-key>
  local d=$1
  install -d -m 0711 "$d"
  if [[ -s $d/fullchain.pem && -s $d/privkey.pem ]]; then return 0; fi
  local san="DNS:$HOSTNAME_FQDN"
  [[ -n $SERVER_IP ]] && san="$san,IP:$SERVER_IP"
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -sha256 -subj "/CN=$HOSTNAME_FQDN" \
    -addext "subjectAltName=$san" -keyout "$d/privkey.pem" -out "$d/fullchain.pem" 2>/dev/null
  chmod 0600 "$d/privkey.pem"; chmod 0644 "$d/fullchain.pem"
}
make_selfsigned "$KP_ETC_DIR/ssl/_service/panel"
make_selfsigned "$KP_ETC_DIR/ssl/_service/mail"
ok "sertifikat sementara (ganti lewat menu SSL setelah DNS siap)"

# ------------------------------------------------------------------------------------------------ f/g. component configuration
# shellcheck source=lib/configure.sh
source "$SCRIPT_DIR/lib/configure.sh"
configure_all

# ------------------------------------------------------------------------------------------------ e. systemd unit + start
step "Layanan systemd krevia-panel"
install -m 0644 "$SCRIPT_DIR/systemd/krevia-panel.service" /etc/systemd/system/krevia-panel.service
systemctl daemon-reload
systemctl enable krevia-panel >/dev/null 2>&1
harden_file_modes
systemctl restart krevia-panel
if wait_for_panel "$INTERNAL_PORT"; then
  ok "panel menjawab di unix socket $PANEL_SOCKET"
else
  journalctl -u krevia-panel -n 30 --no-pager || true
  die "panel tidak menjawab dalam 60 detik"
fi

# Let the panel render every module-managed file once (mail maps, mail config, DNS include)
post_start_sync

# ------------------------------------------------------------------------------------------------ i. summary
print_summary

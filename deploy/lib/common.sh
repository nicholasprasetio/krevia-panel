#!/usr/bin/env bash
# Shared helpers for deploy/install.sh and deploy/update.sh (sourced, not executed).
# shellcheck shell=bash

KP_APP_DIR="${KP_APP_DIR:-/opt/krevia-panel}"
KP_ETC_DIR="${KP_ETC_DIR:-/etc/krevia}"
KP_ENV_FILE_PATH="${KP_ENV_FILE_PATH:-/etc/krevia/krevia.env}"
KP_DATA_PATH="${KP_DATA_PATH:-/var/lib/krevia}"
KP_NODE_ROOT="${KP_NODE_ROOT:-/opt/node}"

CURRENT_STEP="start"

c_red=$'\033[31m'; c_grn=$'\033[32m'; c_ylw=$'\033[33m'; c_blu=$'\033[34m'; c_off=$'\033[0m'
[[ -t 1 ]] || { c_red=""; c_grn=""; c_ylw=""; c_blu=""; c_off=""; }

log()  { printf '%s[%s]%s %s\n' "$c_blu" "$(date +%H:%M:%S)" "$c_off" "$*"; }
ok()   { printf '%s  ok%s  %s\n' "$c_grn" "$c_off" "$*"; }
warn() { printf '%s  WARN%s %s\n' "$c_ylw" "$c_off" "$*" >&2; WARNINGS+=("$*"); }
die()  { printf '%sERROR%s %s\n' "$c_red" "$c_off" "$*" >&2; exit 1; }
step() { CURRENT_STEP="$*"; printf '\n%s==> %s%s\n' "$c_blu" "$*" "$c_off"; }

declare -a WARNINGS=()

on_error() {
  local code=$? line=$1 cmd=$2
  trap - ERR
  printf '\n%sINSTALL FAILED%s in step "%s" (line %s, exit %s)\n  command: %s\n  log: %s\n' \
    "$c_red" "$c_off" "$CURRENT_STEP" "$line" "$code" "$cmd" "${LOG_FILE:-/var/log/krevia-install.log}" >&2
  exit "$code"
}

need_root() { [[ $EUID -eq 0 ]] || die "Jalankan sebagai root / run as root (sudo bash $0)."; }

# put_file <path> [mode] [owner:group]  - content on stdin; rewrites only when it differs. Returns 0 always,
# sets PUT_CHANGED=1 when the file was (re)written.
put_file() {
  local path=$1 mode=${2:-0644} owner=${3:-root:root} tmp
  tmp=$(mktemp)
  cat >"$tmp"
  PUT_CHANGED=0
  mkdir -p "$(dirname "$path")"
  if [[ ! -f $path ]] || ! cmp -s "$tmp" "$path"; then
    install -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$tmp" "$path"
    PUT_CHANGED=1
  else
    chmod "$mode" "$path"; chown "$owner" "$path"
  fi
  rm -f "$tmp"
}

# ensure_line <file> <line>  - append when the exact line is missing
ensure_line() {
  local f=$1 l=$2
  touch "$f"
  grep -qxF -- "$l" "$f" || printf '%s\n' "$l" >>"$f"
}

# kv_get <file> <KEY>
kv_get() { [[ -f $1 ]] && sed -n "s/^$2=//p" "$1" | tail -n 1 || true; }

# kv_set <file> <KEY> <value>  - replace or append KEY=value (value must not contain newlines)
kv_set() {
  local f=$1 k=$2 v=$3
  touch "$f"
  if grep -q "^$k=" "$f"; then
    local esc=${v//\\/\\\\}; esc=${esc//|/\\|}; esc=${esc//&/\\&}
    sed -i "s|^$k=.*|$k=$esc|" "$f"
  else
    printf '%s=%s\n' "$k" "$v" >>"$f"
  fi
}

kv_del() { [[ -f $1 ]] && sed -i "/^$2=/d" "$1" || true; }

svc_enable_now() {
  local u
  for u in "$@"; do
    systemctl enable "$u" >/dev/null 2>&1 || true
    systemctl restart "$u" || { warn "service $u failed to (re)start - see: journalctl -u $u -n 50"; return 0; }
  done
}

# ---------------------------------------------------------------- Node.js (official tarball, SHA-256 verified)
node_arch() {
  case "$(uname -m)" in
    x86_64) echo x64 ;;
    aarch64|arm64) echo arm64 ;;
    *) die "Arsitektur CPU tidak didukung / unsupported CPU: $(uname -m)" ;;
  esac
}

node_installed_major() {
  if [[ -x /usr/local/bin/node ]]; then /usr/local/bin/node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; else echo 0; fi
}

install_node() {
  local major=$1 arch base sums file want got dir
  arch=$(node_arch)
  base="https://nodejs.org/dist/latest-v${major}.x"
  local tmp; tmp=$(mktemp -d)
  curl -fsSL --retry 3 --max-time 60 "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || die "Gagal mengunduh $base/SHASUMS256.txt"
  file=$(awk -v a="linux-$arch.tar.xz" '$2 ~ a"$" {print $2}' "$tmp/SHASUMS256.txt" | head -n 1)
  [[ -n $file ]] || die "Tidak ada paket Node.js $major untuk $arch di nodejs.org"
  want=$(awk -v f="$file" '$2==f {print $1}' "$tmp/SHASUMS256.txt")
  dir="$KP_NODE_ROOT/${file%.tar.xz}"
  if [[ -x $dir/bin/node ]]; then
    ok "Node.js ${file%.tar.xz} sudah terpasang"
  else
    log "Mengunduh $file"
    curl -fsSL --retry 3 "$base/$file" -o "$tmp/$file" || die "Gagal mengunduh $file"
    got=$(sha256sum "$tmp/$file" | awk '{print $1}')
    [[ $got == "$want" ]] || die "Checksum SHA-256 $file tidak cocok (diharapkan $want, dapat $got)"
    ok "checksum SHA-256 cocok"
    mkdir -p "$KP_NODE_ROOT"
    # --no-same-owner: the tarball carries the builder's uid (1001), which is a hosting account's uid on this server;
    # that account would own the node binary the panel runs as root
    tar --no-same-owner -xJf "$tmp/$file" -C "$KP_NODE_ROOT"
  fi
  chown -R root:root "$KP_NODE_ROOT"; chmod -R go-w "$KP_NODE_ROOT"
  ln -sfn "$dir" "$KP_NODE_ROOT/current"
  local b
  for b in node npm npx corepack; do
    [[ -e $KP_NODE_ROOT/current/bin/$b ]] && ln -sfn "$KP_NODE_ROOT/current/bin/$b" "/usr/local/bin/$b"
  done
  rm -rf "$tmp"
}

# ---------------------------------------------------------------- Ubuntu releases
# 26.04 takes everything from the Ubuntu archive. 24.04 lacks PHP 8.5, Dovecot 2.4 and acme.sh there, so they come from
# ppa:ondrej/php, the Dovecot CE 2.4 repository (key fingerprint pinned) and a pinned acme.sh release: the panel and the
# configuration files stay the same on both. nginx stays the distro 1.24 on 24.04 (HTTP/2 on the listen line, see below).
SUPPORTED_UBUNTU=(26.04 24.04)
DOVECOT_CE_KEY_FPR=EF0882079FD4ED32BF8B23B2A1B09EF84EDC5219
DOVECOT_CE_KEYRING=/usr/share/keyrings/krevia-dovecot-ce.gpg
ACME_SH_VERSION=3.1.2
ACME_SH_SHA256=a51511ad0e2912be45125cf189401e4ae776ca1a29d5768f020a1e35a9560186

ubuntu_needs_extra_repos() { [[ ${VERSION_ID:-} == 24.04 ]]; }

# 24.04 only, idempotent: ppa:ondrej/php (PHP 8.5; the panel's PHP module uses the same PPA for other versions) and
# Dovecot CE 2.4 (same /etc/dovecot/local.conf syntax as 26.04). Dovecot packages are pinned to repo.dovecot.org.
setup_extra_repos() {
  local tmp codename=${VERSION_CODENAME:-noble} fpr
  apt-get "${APT_OPTS[@]}" install -y --no-install-recommends ca-certificates curl gnupg software-properties-common
  if ! grep -rqsE 'ondrej/php' /etc/apt/sources.list.d/; then
    add-apt-repository -y ppa:ondrej/php || die "ppa:ondrej/php tidak bisa ditambahkan"
  fi
  if [[ ! -s $DOVECOT_CE_KEYRING ]]; then
    tmp=$(mktemp -d)
    curl -fsSL --retry 3 --max-time 60 https://repo.dovecot.org/DOVECOT-REPO-GPG-2.4 -o "$tmp/key.asc" || die "Gagal mengunduh kunci repo Dovecot"
    fpr=$(gpg --show-keys --with-colons "$tmp/key.asc" 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')
    [[ $fpr == "$DOVECOT_CE_KEY_FPR" ]] || die "Sidik jari kunci repo Dovecot tidak cocok (diharapkan $DOVECOT_CE_KEY_FPR, dapat ${fpr:-?})"
    gpg --dearmor <"$tmp/key.asc" >"$tmp/key.gpg"
    install -m 0644 "$tmp/key.gpg" "$DOVECOT_CE_KEYRING"
    rm -rf "$tmp"
  fi
  printf 'deb [signed-by=%s] https://repo.dovecot.org/ce-2.4-latest/ubuntu/%s %s main\n' "$DOVECOT_CE_KEYRING" "$codename" "$codename" \
    | put_file /etc/apt/sources.list.d/krevia-dovecot-ce.list 0644
  put_file /etc/apt/preferences.d/krevia-dovecot-ce 0644 <<'EOF'
# Managed by the Krevia installer: Dovecot 2.4 from repo.dovecot.org (the Ubuntu 24.04 archive only has 2.3).
Package: dovecot-*
Pin: origin repo.dovecot.org
Pin-Priority: 1001
EOF
  apt-get "${APT_OPTS[@]}" update -qq
  ok "repo tambahan: ppa:ondrej/php, Dovecot CE 2.4"
}

# acme.sh from the upstream release (SHA-256 pinned) when the distro has no package. The panel calls `acme.sh` from PATH
# with --home /var/lib/krevia/acme.sh and HTTP-01 webroot only; the wrapper keeps the script's own folder as its home.
install_acme_sh() {
  local cur dir=/opt/acme.sh-$ACME_SH_VERSION tmp got
  cur=$(command -v acme.sh 2>/dev/null || true)
  if [[ -n $cur && $cur != /usr/local/bin/acme.sh ]]; then ok "acme.sh dari paket distro ($cur)"; return 0; fi
  if [[ ! -f $dir/acme.sh ]]; then
    tmp=$(mktemp -d)
    curl -fsSL --retry 3 --max-time 120 "https://github.com/acmesh-official/acme.sh/archive/refs/tags/$ACME_SH_VERSION.tar.gz" -o "$tmp/acme.tgz" \
      || die "Gagal mengunduh acme.sh $ACME_SH_VERSION"
    got=$(sha256sum "$tmp/acme.tgz" | awk '{print $1}')
    [[ $got == "$ACME_SH_SHA256" ]] || die "Checksum SHA-256 acme.sh tidak cocok (diharapkan $ACME_SH_SHA256, dapat $got)"
    tar --no-same-owner -xzf "$tmp/acme.tgz" -C /opt
    rm -rf "$tmp"
    chown -R root:root "$dir"; chmod -R go-w "$dir"
  fi
  ln -sfn "$dir" /opt/acme.sh
  put_file /usr/local/bin/acme.sh 0755 <<'EOF'
#!/bin/sh
# Managed by the Krevia installer: acme.sh upstream release (Ubuntu 24.04 has no acme.sh package).
exec /opt/acme.sh/acme.sh "$@"
EOF
  ok "acme.sh $ACME_SH_VERSION (upstream, SHA-256 cocok)"
}

# ---------------------------------------------------------------- nginx HTTP/2 syntax
# `http2 on;` needs nginx >= 1.25.1; Ubuntu 24.04 ships 1.24, where HTTP/2 is a listen parameter (`listen 443 ssl http2;`).
# The panel renders vhosts by KP_NGINX_HTTP2_LISTEN (config.nginxHttp2Listen); installer templates go through the filter.
nginx_http2_legacy() {
  local v
  v=$(nginx -v 2>&1 | sed -n 's|.*nginx/\([0-9][0-9.]*\).*|\1|p')
  [[ -n $v ]] && dpkg --compare-versions "$v" lt 1.25.1
}

# stdin -> stdout: on old nginx drop `http2 on;` and put http2 on every `listen ... ssl;` line
nginx_http2_filter() {
  if nginx_http2_legacy; then
    sed -E '/^[[:space:]]*http2 on;[[:space:]]*$/d; s/^([[:space:]]*listen[[:space:]]+[^;]*[[:space:]]ssl);/\1 http2;/'
  else
    cat
  fi
}

sync_nginx_http2_flag() {
  if nginx_http2_legacy; then kv_set "$KP_ENV_FILE_PATH" KP_NGINX_HTTP2_LISTEN 1; else kv_del "$KP_ENV_FILE_PATH" KP_NGINX_HTTP2_LISTEN; fi
}

# ---------------------------------------------------------------- panel code
# Env files never reach the code folder: the panel is configured only by $KP_ENV_FILE_PATH, and server/src/config.ts
# would otherwise read <app>/.env. update.sh uses the same list for its rollback copy (and .gitignore has it too).
ENV_EXCLUDES=(--exclude=.env --exclude='.env.*' --exclude='*.env')
# Keys and databases of a developer's working folder never reach the server either.
RSYNC_EXCLUDES=(--exclude=/.git --exclude=node_modules --exclude=/data --exclude=/web/dist --exclude=/_original
  --exclude=.smoke-domains --exclude=.claude --exclude='/server/tsconfig.*.tmp.json' --exclude='*.tsbuildinfo' --exclude='*.log'
  "${ENV_EXCLUDES[@]}" --exclude=secret.key
  --exclude='*.db' --exclude='*.db-wal' --exclude='*.db-shm' --exclude='*.sqlite' --exclude='*.sqlite3')

# rsync --delete leaves excluded files alone, so an env file copied by an older version of these scripts would stay in
# the code folder: remove it (node_modules, .git and a data folder inside the app folder are not touched). Never fatal:
# install.sh runs with errexit and update.sh calls this from rollback().
remove_stale_env_files() {
  local dir=$1 stale
  stale=$(find "$dir" \( -name node_modules -o -path "$dir/data" -o -path "$dir/.git" \) -prune -o \
    -type f \( -name .env -o -name '.env.*' -o -name '*.env' \) ! -path "$KP_ENV_FILE_PATH" -print -exec rm -f -- {} + | tr '\n' ' ') ||
    warn "berkas env lama di $dir tidak bisa dibersihkan seluruhnya"
  [[ -z $stale ]] || warn "berkas env lama di folder kode dihapus (konfigurasi server hanya di $KP_ENV_FILE_PATH): $stale"
}

sync_source() {
  local src=$1
  mkdir -p "$KP_APP_DIR"
  # --chmod=go-w: a checkout on a Windows/drvfs or a lax umask is 0777, and the panel code runs as root - nobody but
  # root may ever be able to write it (a tenant would otherwise edit server/src/*.ts and own the server)
  rsync -a --delete --chmod=go-w "${RSYNC_EXCLUDES[@]}" "$src"/ "$KP_APP_DIR"/
  remove_stale_env_files "$KP_APP_DIR"
  chown -R root:root "$KP_APP_DIR" 2>/dev/null || true
  chmod -R go-w "$KP_APP_DIR" 2>/dev/null || true
}

# Outbound SMTP (tcp/25 to other hosts) only for Postfix and root: tenant PHP, cron jobs and shells must not talk to
# remote MX servers directly (that bypasses the per-account Postfix rate limits - max_emails_per_hour - and burns the
# reputation of the server IP). Port 25 on this server itself (loopback interface, also its own public IPs) stays open,
# and so do 465/587 to external relays. Idempotent marker block in ufw's before*.rules.
SMTP_EGRESS_BEGIN='# BEGIN krevia-smtp-egress'
SMTP_EGRESS_END='# END krevia-smtp-egress'
configure_smtp_egress() {
  local f changed=0 tmp blk pf bak
  pf=$(id -u postfix 2>/dev/null || true)
  bak=$(mktemp -d)
  local chain
  for f in /etc/ufw/before.rules /etc/ufw/before6.rules; do
    [[ -f $f ]] || continue
    # ufw names its IPv6 chains ufw6-*
    if [[ $f == */before6.rules ]]; then chain=ufw6-before-output; else chain=ufw-before-output; fi
    grep -q "^:$chain " "$f" || continue
    tmp=$(mktemp -d)
    {
      echo "$SMTP_EGRESS_BEGIN"
      echo "-A $chain -o lo -p tcp --dport 25 -j ACCEPT"
      echo "-A $chain -p tcp --dport 25 -m owner --uid-owner 0 -j ACCEPT"
      [[ -n $pf ]] && echo "-A $chain -p tcp --dport 25 -m owner --uid-owner $pf -j ACCEPT"
      echo "-A $chain -p tcp --dport 25 -j REJECT --reject-with tcp-reset"
      echo "$SMTP_EGRESS_END"
    } >"$tmp/block"
    # drop an older block, then insert the current one right before the first COMMIT (ufw's *filter table)
    awk -v b="$SMTP_EGRESS_BEGIN" -v e="$SMTP_EGRESS_END" '$0==b{skip=1;next} $0==e{skip=0;next} !skip' "$f" >"$tmp/clean"
    awk -v bf="$tmp/block" 'BEGIN{while((getline l < bf)>0) blk=blk l "\n"} !done && $0=="COMMIT"{printf "%s", blk; done=1} {print}' "$tmp/clean" >"$tmp/new"
    if grep -q "$SMTP_EGRESS_BEGIN" "$tmp/new" && ! cmp -s "$tmp/new" "$f"; then cp -a "$f" "$bak/"; cat "$tmp/new" >"$f"; changed=1; fi
    rm -rf "$tmp"
  done
  if [[ $changed -eq 1 ]] && ufw status 2>/dev/null | grep -q 'Status: active'; then
    if ! ufw reload >/dev/null 2>&1; then
      # a failed reload leaves ufw disabled: put the previous rules back and bring the firewall up again
      warn "ufw reload gagal setelah aturan SMTP keluar - aturan lama dipulihkan"
      cp -a "$bak"/before*.rules /etc/ufw/ 2>/dev/null || true
      ufw --force enable >/dev/null 2>&1 || true
      rm -rf "$bak"
      return 0
    fi
  fi
  rm -rf "$bak"
  ok "SMTP keluar tcp/25 hanya untuk postfix/root (tenant memakai Postfix lokal)"
  return 0
}

# File modes a tenant (shell, PHP, cron) must not be able to abuse. Idempotent; install.sh and update.sh call it after
# every code sync / configuration step.
harden_file_modes() {
  if [[ -d $KP_APP_DIR ]]; then chown -R root:root "$KP_APP_DIR" 2>/dev/null || true; chmod -R go-w "$KP_APP_DIR" 2>/dev/null || true; chmod 0755 "$KP_APP_DIR"; fi
  # the rollback copy of the code is executed as root by update.sh: keep it root-only
  if [[ -d /opt/krevia-panel.prev ]]; then chown -R root:root /opt/krevia-panel.prev 2>/dev/null || true; chmod 0700 /opt/krevia-panel.prev; fi
  # Node.js runs the panel as root: installs before --no-same-owner left it owned by uid 1001 (a hosting account)
  if [[ -d $KP_NODE_ROOT ]]; then chown -R root:root "$KP_NODE_ROOT" 2>/dev/null || true; chmod -R go-w "$KP_NODE_ROOT" 2>/dev/null || true; fi
  # acme.sh upstream release (Ubuntu 24.04) is run as root too
  for _d in /opt/acme.sh-*; do [[ -d $_d ]] && { chown -R root:root "$_d"; chmod -R go-w "$_d"; }; done
  install -d -m 0700 -o root -g root "$KP_ETC_DIR"
  if [[ -f $KP_ENV_FILE_PATH ]]; then chown root:root "$KP_ENV_FILE_PATH"; chmod 0600 "$KP_ENV_FILE_PATH"; fi
  if [[ -d $KP_DATA_PATH ]]; then chown root:root "$KP_DATA_PATH"; chmod 0700 "$KP_DATA_PATH"; fi
  if [[ -f /root/krevia-initial-admin.txt ]]; then chown root:root /root/krevia-initial-admin.txt; chmod 0600 /root/krevia-initial-admin.txt; fi
  # logs: the directory belongs to root (nginx/www-data owning it could swap panel.log for a symlink that root then
  # appends to); panel.log can carry request URLs (webhook tokens) and per-domain access logs belong to their tenant
  install -d -m 0751 -o root -g adm /var/log/krevia
  install -d -m 0750 -o root -g adm /var/log/krevia/domains
  [[ -f /var/log/krevia/panel.log ]] || install -m 0640 -o root -g adm /dev/null /var/log/krevia/panel.log
  find /var/log/krevia -maxdepth 1 -name 'panel.log*' -type f -exec chown root:adm {} + -exec chmod 0640 {} + 2>/dev/null || true
  # the database (sessions, sealed secrets) is root-only even inside its 0700 directory
  find "$KP_DATA_PATH" -maxdepth 1 -name '*.db*' -type f -exec chmod 0600 {} + 2>/dev/null || true
  return 0
}

# Postfix lookup tables list every mailbox, alias and sender login of the server: root and group postfix only (the email
# module writes the same owner/mode; postmap gives each .db the owner/mode of its source). Idempotent.
harden_mail_maps() {
  local d=/etc/postfix/krevia f p
  [[ -d $d ]] || return 0
  getent group postfix >/dev/null 2>&1 || return 0
  chown root:postfix "$d"; chmod 0750 "$d"
  for f in virtual_domains virtual_mailboxes virtual_aliases relay_domains recipient_access sender_access sender_login; do
    for p in "$d/$f" "$d/$f.db"; do
      [[ -f $p ]] && { chown root:postfix "$p"; chmod 0640 "$p"; }
    done
  done
  for p in "$d"/sni_map "$d"/sni_map.db "$d"/sasl_passwd "$d"/sasl_passwd.db; do   # private keys / relay credentials: root only
    [[ -f $p ]] && { chown root:root "$p"; chmod 0600 "$p"; }
  done
  return 0
}

# ---------------------------------------------------------------- app / redis unit files (/etc/krevia -> /etc/krevia-run)
# Node/Python app wrappers (kp-app-*) and per-account Redis configs (kp-redis-*) are read by the customer's own system user, so
# they live in /etc/krevia-run (0755), not in the root-only /etc/krevia. Older installs still point their units at
# /etc/krevia/apps and /etc/krevia/redis, which the account user cannot enter: the unit fails until the files are recreated.
# Moves the files (owner/mode kept), repoints the units, reloads systemd and restarts units that sit in "failed". Idempotent.
migrate_run_etc() {
  local kind f dest u n=0 restart=() base
  install -d -m 0755 -o root -g root /etc/krevia-run /etc/krevia-run/apps /etc/krevia-run/redis
  for kind in apps redis; do
    [[ -d $KP_ETC_DIR/$kind ]] || continue
    for f in "$KP_ETC_DIR/$kind"/*; do
      [[ -f $f ]] || continue
      dest=/etc/krevia-run/$kind/$(basename "$f")
      [[ -e $dest ]] || cp -a "$f" "$dest"
      sed -i "s#$KP_ETC_DIR/\(apps\|redis\)/#/etc/krevia-run/\1/#g" "$dest"
      rm -f "$f"; n=$((n+1))
    done
    rmdir "$KP_ETC_DIR/$kind" 2>/dev/null || true
  done
  for u in /etc/systemd/system/kp-app-*.service /etc/systemd/system/kp-redis-*.service; do
    [[ -f $u ]] || continue
    if grep -q "$KP_ETC_DIR/\(apps\|redis\)/" "$u"; then
      sed -i "s#$KP_ETC_DIR/\(apps\|redis\)/#/etc/krevia-run/\1/#g" "$u"
      base=$(basename "$u"); restart+=("$base"); n=$((n+1))
    fi
  done
  if [[ ${#restart[@]} -gt 0 ]]; then
    systemctl daemon-reload
    for u in "${restart[@]}"; do
      if systemctl is-failed --quiet "$u"; then systemctl reset-failed "$u" || true; systemctl restart "$u" || warn "unit $u tidak bisa dijalankan - lihat: journalctl -u $u"; fi
    done
    ok "unit aplikasi/redis diarahkan ke /etc/krevia-run (${#restart[@]} unit)"
  elif [[ $n -gt 0 ]]; then
    ok "berkas aplikasi/redis dipindahkan ke /etc/krevia-run ($n berkas)"
  fi
  return 0
}

# Some VPS templates (Dewacloud/Virtuozzo Ubuntu 24.04) ship ~100 packages whose files are on disk but which dpkg does not
# list as installed, so apt never patches them. Three kinds of trouble follow, all fixed here (idempotent, install + update):
# - exim4: its units stay enabled after postfix replaced the package and fail at every boot ("chown: invalid group
#   root:Debian-exim"); /usr/sbin/exim4 stays setuid root. Mask the units, drop the setuid bit (reversible with
#   `systemctl unmask` / `chmod u+s`). Only when no installed package owns the binary, so a real exim is never touched.
# - xinetd: an unpatched root daemon running with no service enabled. Mask it under the same "not owned" rule, and only
#   when /etc/xinetd.d enables nothing.
# - sudo, cifs-utils, plocate: setuid/setgid tools (plocate even runs setgid "postdrop", its old gid number) that would
#   never get security updates. Install their packages so dpkg owns and patches them; existing configs are kept
#   (--force-confold: the platform agent's /etc/sudoers.d entry survives). Skipped if apt would remove anything.
fix_template_orphans() {
  local u masked=() p reg=()
  if ! dpkg -S /usr/sbin/exim4 >/dev/null 2>&1; then
    [[ -u /usr/sbin/exim4 ]] && chmod u-s /usr/sbin/exim4 && ok "setuid dicabut dari /usr/sbin/exim4 tanpa paket / setuid dropped from unpackaged exim4"
    for u in exim4.service exim4-base.service exim4-base.timer; do
      systemctl cat "$u" >/dev/null 2>&1 || continue
      [[ $(systemctl is-enabled "$u" 2>/dev/null) == masked ]] && continue
      systemctl disable --now "$u" >/dev/null 2>&1 || true
      systemctl reset-failed "$u" >/dev/null 2>&1 || true
      systemctl mask "$u" >/dev/null 2>&1 && masked+=("$u")
    done
  fi
  if [[ -x /usr/sbin/xinetd ]] && ! dpkg -S /usr/sbin/xinetd >/dev/null 2>&1 \
     && ! grep -qsE '^[[:space:]]*disable[[:space:]]*=[[:space:]]*no' /etc/xinetd.conf /etc/xinetd.d/*; then
    if systemctl cat xinetd.service >/dev/null 2>&1 && [[ $(systemctl is-enabled xinetd.service 2>/dev/null) != masked ]]; then
      systemctl disable --now xinetd.service >/dev/null 2>&1 || true
      systemctl mask xinetd.service >/dev/null 2>&1 && masked+=(xinetd.service)
    fi
  fi
  [[ ${#masked[@]} -gt 0 ]] && ok "unit sisa template dimatikan / orphan template units masked (${masked[*]})"
  for p in sudo cifs-utils plocate; do
    [[ -f /var/lib/dpkg/info/$p.list ]] || continue
    [[ $(dpkg-query -W -f='${db:Status-Abbrev}' "$p" 2>/dev/null) == ii* ]] && continue
    reg+=("$p")
  done
  [[ ${#reg[@]} -eq 0 ]] && return 0
  if apt-get -s install --no-install-recommends "${reg[@]}" 2>/dev/null | grep -q '^Remv'; then
    warn "paket tanpa catatan dpkg tidak dipasang ulang (apt akan menghapus paket lain) / unregistered packages left as is: ${reg[*]}"
  elif DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends -o Dpkg::Options::=--force-confold "${reg[@]}" >/dev/null 2>&1; then
    ok "paket didaftarkan ulang agar ikut update keamanan / packages registered for security updates: ${reg[*]}"
  else
    warn "gagal memasang ulang paket / could not register packages: ${reg[*]}"
  fi
  return 0
}

# ---------------------------------------------------------------- webmail (Roundcube) isolation
# Roundcube's PHP-FPM pool runs as its own system user instead of www-data: www-data is nginx's user and can therefore
# connect to the panel unix socket (/run/krevia/panel.sock, group www-data) and read whatever nginx can read. kp-webmail is
# in no group and owns nothing but Roundcube's config, temp, log and sqlite files. nginx still reaches the FPM socket
# (listen.owner/group www-data, 0660).
WEBMAIL_USER=kp-webmail
WEBMAIL_PERMS=/usr/local/sbin/krevia-webmail-perms

ensure_webmail_user() {
  getent group "$WEBMAIL_USER" >/dev/null || groupadd --system "$WEBMAIL_USER"
  id -u "$WEBMAIL_USER" >/dev/null 2>&1 \
    || useradd --system --gid "$WEBMAIL_USER" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin --comment "Krevia webmail (Roundcube PHP-FPM)" "$WEBMAIL_USER"
}

# put_webmail_pool <php-version> [pool-dir]  - writes pool.d/krevia-system.conf (sets PUT_CHANGED)
put_webmail_pool() {
  local ver=$1 pooldir=${2:-/etc/php/$1/fpm/pool.d}
  put_file "$pooldir/krevia-system.conf" 0644 <<EOF
; Managed by the Krevia installer: pool for system web apps (Roundcube), run as the unprivileged user $WEBMAIL_USER
; (not www-data, which is nginx's user and may reach the panel socket). Customer pools are kp-<user>.conf.
[krevia-system]
user = $WEBMAIL_USER
group = $WEBMAIL_USER
listen = /run/php/krevia-system.sock
listen.owner = www-data
listen.group = www-data
listen.mode = 0660
pm = ondemand
pm.max_children = 8
pm.process_idle_timeout = 30s
php_admin_value[upload_max_filesize] = 32M
php_admin_value[post_max_size] = 40M
php_admin_value[memory_limit] = 256M
EOF
}

# Hands Roundcube's own files to kp-webmail. Also run after every dpkg run (roundcube/dbconfig-common upgrades recreate them as www-data).
install_webmail_perms_script() {
  put_file "$WEBMAIL_PERMS" 0755 <<'EOF'
#!/bin/sh
# Managed by the Krevia installer: Roundcube runs in the PHP-FPM pool of the unprivileged user kp-webmail, not www-data.
id kp-webmail >/dev/null 2>&1 || exit 0
for f in /etc/roundcube/config.inc.php /etc/roundcube/debian-db.php; do
  [ -f "$f" ] && { chown root:kp-webmail "$f"; chmod 0640 "$f"; }
done
if [ -d /var/lib/roundcube/temp ]; then chown -R kp-webmail:kp-webmail /var/lib/roundcube/temp; chmod 0750 /var/lib/roundcube/temp; fi
d=/var/lib/dbconfig-common/sqlite3/roundcube
if [ -d "$d" ]; then
  chown -R kp-webmail:kp-webmail "$d"; chmod 0750 "$d"
  find "$d" -type f -exec chmod 0640 {} +
fi
if [ -d /var/log/roundcube ]; then
  chown kp-webmail:adm /var/log/roundcube; chmod 0750 /var/log/roundcube
  find /var/log/roundcube -type f -exec chown kp-webmail:adm {} + -exec chmod 0640 {} +
fi
for f in /etc/cron.d/roundcube-core /etc/logrotate.d/roundcube-core; do
  [ -f "$f" ] && sed -i 's/\bwww-data\b/kp-webmail/g' "$f"
done
exit 0
EOF
  put_file /etc/apt/apt.conf.d/99krevia-roundcube-patch 0644 <<'APTCONF'
DPkg::Post-Invoke { "/usr/local/sbin/krevia-roundcube-patch || true"; "/usr/local/sbin/krevia-webmail-perms || true"; };
APTCONF
}

# Idempotent: install.sh and update.sh. Migrates an existing www-data pool, then reloads php-fpm only when a pool changed.
isolate_webmail() {
  ensure_webmail_user
  install_webmail_perms_script
  "$WEBMAIL_PERMS" || true
  local conf ver changed=0
  for conf in /etc/php/*/fpm/pool.d/krevia-system.conf; do
    [[ -f $conf ]] || continue
    ver=${conf#/etc/php/}; ver=${ver%%/*}
    put_webmail_pool "$ver" "$(dirname "$conf")"
    if [[ $PUT_CHANGED -eq 1 ]]; then
      if "php-fpm$ver" -t >/dev/null 2>&1; then systemctl reload "php$ver-fpm" || systemctl restart "php$ver-fpm" || true; changed=1
      else warn "php-fpm$ver -t gagal setelah pool webmail diubah - periksa $conf"; fi
    fi
  done
  [[ $changed -eq 1 ]] && ok "webmail (Roundcube) berjalan sebagai $WEBMAIL_USER (bukan www-data)"
  return 0
}

build_panel() {
  cd "$KP_APP_DIR"
  export PATH=/usr/local/bin:$PATH
  export npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
  log "npm ci (semua dependensi, termasuk build web)"
  npm ci --no-audit --no-fund
  log "npm run build -w web"
  npm run build -w web
  [[ -f web/dist/index.html ]] || die "web/dist/index.html tidak ada setelah build"
  log "membuang dependensi dev"
  npm prune --omit=dev --no-audit --no-fund >/dev/null
}

# The panel listens on a unix socket (KP_SOCKET) behind nginx; legacy installs still use loopback TCP.
PANEL_SOCKET="${PANEL_SOCKET:-/run/krevia/panel.sock}"

wait_for_panel() {
  local port=${1:-} i sock
  sock=$(kv_get "$KP_ENV_FILE_PATH" KP_SOCKET)
  for i in $(seq 1 60); do
    if [[ -n $sock ]]; then
      if curl -fsS --max-time 3 --unix-socket "$sock" "http://localhost/api/auth/meta" >/dev/null 2>&1; then return 0; fi
    elif curl -fsS --max-time 3 "http://127.0.0.1:$port/api/auth/meta" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

# Idempotent migration from the old setup (panel on 127.0.0.1:KP_PORT with KP_TRUST_PROXY=1, reachable by every tenant)
# to the unix socket: env keys, nginx upstream + loopback-only hook listener. Safe to run repeatedly.
migrate_panel_socket() {
  local conf=/etc/nginx/conf.d/10-krevia-panel.conf hooks=/etc/nginx/conf.d/11-krevia-panel-hooks.conf port tpl_dir=${1:-$SCRIPT_DIR/nginx} backup
  port=$(kv_get "$KP_ENV_FILE_PATH" KP_PORT); port=${port:-12087}
  # Old setup: the panel itself still holds 127.0.0.1:$port, which now belongs to the nginx hook listener. Stop it so nginx can bind
  # (the caller restarts krevia-panel on the socket right after).
  if [[ -z $(kv_get "$KP_ENV_FILE_PATH" KP_SOCKET) ]]; then systemctl stop krevia-panel 2>/dev/null || true; fi
  kv_set "$KP_ENV_FILE_PATH" KP_SOCKET "$PANEL_SOCKET"
  kv_set "$KP_ENV_FILE_PATH" KP_SOCKET_GROUP www-data
  kv_del "$KP_ENV_FILE_PATH" KP_HOST
  kv_del "$KP_ENV_FILE_PATH" KP_TRUST_PROXY
  [[ -f $conf ]] || return 0
  backup=$(mktemp -d)
  cp -a "$conf" "$backup/10.conf"; [[ -f $hooks ]] && cp -a "$hooks" "$backup/11.conf"
  sed -i -E "s|^([[:space:]]*)server 127\.0\.0\.1:[0-9]+;|\1server unix:$PANEL_SOCKET;|" "$conf"
  # http:// typed on the panel's TLS port (nginx code 497, "plain HTTP request was sent to HTTPS port"): redirect to https.
  # The first "http2 on;" belongs to the panel-port server block of the template.
  grep -q 'error_page 497' "$conf" ||
    sed -i -E '0,/^([[:space:]]*)http2 on;$/s//&\n\1error_page 497 =301 https:\/\/$host:$server_port$request_uri;/' "$conf"
  sed "s|__INTERNAL_PORT__|$port|g" "$tpl_dir/krevia-panel-hooks.conf.tpl" | put_file "$hooks" 0644
  if nginx -t >/dev/null 2>&1; then
    rm -rf "$backup"
    ok "nginx: panel lewat unix socket $PANEL_SOCKET, listener webhook hanya di 127.0.0.1:$port"
  else
    warn "nginx -t gagal setelah migrasi socket - konfigurasi lama dipulihkan"
    cp -a "$backup/10.conf" "$conf"; if [[ -f $backup/11.conf ]]; then cp -a "$backup/11.conf" "$hooks"; else rm -f "$hooks"; fi
    rm -rf "$backup"
    return 1
  fi
}

NOSHELL_GROUP=kp-noshell
SSH_HOSTING_DROPIN=/etc/ssh/sshd_config.d/20-krevia-hosting.conf

# Hosting accounts without shell access: no tunnels/forwarding, no tty, no command (the Match block applies to group kp-noshell).
# ModSecurity base config that the Security module includes (/etc/modsecurity/modsecurity.conf). Ubuntu 26.04 ships it with
# libnginx-mod-http-modsecurity as /etc/nginx/modsecurity.conf (+ unicode.mapping), older releases as modsecurity.conf-recommended.
ensure_modsecurity_base() {
  [[ -f /etc/modsecurity/modsecurity.conf ]] && return 0
  local src c
  for c in /etc/modsecurity/modsecurity.conf-recommended /etc/nginx/modsecurity.conf /usr/share/nginx/docs/modsecurity/modsecurity.conf; do
    [[ -f $c ]] && { src=$c; break; }
  done
  [[ -n ${src:-} ]] || return 0
  install -d -m 0755 /etc/modsecurity
  cp "$src" /etc/modsecurity/modsecurity.conf
  for c in /etc/modsecurity/unicode.mapping /etc/nginx/unicode.mapping /usr/share/nginx/docs/modsecurity/unicode.mapping; do
    if [[ -f $c ]]; then [[ $c == /etc/modsecurity/unicode.mapping ]] || cp "$c" /etc/modsecurity/unicode.mapping; break; fi
  done
}

configure_ssh_hosting() {
  # Only the Match drop-in below. Do not create, truncate, or replace /root/.ssh/authorized_keys
  # or platform identity files (id_rsa, id_ed25519, …). On Dewacloud the SSH Gate and Web SSH
  # log in as root with the key the platform wrote there when the VM was created.
  groupadd --force "$NOSHELL_GROUP"
  [[ -x /usr/sbin/sshd ]] || { warn "sshd tidak terpasang - pembatasan akun tanpa shell dilewati"; return 0; }
  local prev=""
  [[ -f $SSH_HOSTING_DROPIN ]] && prev=$(mktemp) && cp -a "$SSH_HOSTING_DROPIN" "$prev"
  put_file "$SSH_HOSTING_DROPIN" 0644 <<EOF
# Dikelola oleh Krevia Panel (deploy) - jangan diedit manual. / Managed by Krevia Panel - do not edit.
# Akun hosting tanpa akses shell (grup $NOSHELL_GROUP): tidak boleh membuka tunnel / port forwarding, tty atau perintah.
Match Group $NOSHELL_GROUP
    AllowTcpForwarding no
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    GatewayPorts no
    X11Forwarding no
    PermitTunnel no
    PermitTTY no
    PermitUserRC no
    ForceCommand /usr/sbin/nologin
EOF
  if /usr/sbin/sshd -t 2>/dev/null; then
    [[ $PUT_CHANGED -eq 1 ]] && { systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true; }
    ok "sshd: akun tanpa shell dibatasi (grup $NOSHELL_GROUP)"
  else
    warn "sshd -t gagal dengan $SSH_HOSTING_DROPIN - dikembalikan"
    if [[ -n $prev ]]; then cp -a "$prev" "$SSH_HOSTING_DROPIN"; else rm -f "$SSH_HOSTING_DROPIN"; fi
  fi
  [[ -n $prev ]] && rm -f "$prev"
  return 0
}

# Put every hosting account (comment "Krevia <domain>", uid >= 1000) into / out of kp-noshell by its login shell.
sync_noshell_group() {
  groupadd --force "$NOSHELL_GROUP"
  local line user uid shell gecos n=0
  while IFS= read -r line; do
    IFS=: read -r user _ uid _ gecos _ shell <<<"$line"
    [[ $gecos == "Krevia "* && $uid -ge 1000 ]] || continue
    if [[ $shell == /usr/sbin/nologin || $shell == /bin/false || $shell == /sbin/nologin ]]; then
      id -nG "$user" | xargs -n1 | grep -qx "$NOSHELL_GROUP" || { usermod --append --groups "$NOSHELL_GROUP" "$user"; n=$((n+1)); }
    else
      gpasswd --delete "$user" "$NOSHELL_GROUP" >/dev/null 2>&1 || true
    fi
  done < <(getent passwd)
  ok "grup $NOSHELL_GROUP disinkronkan ($n akun ditambahkan)"
}

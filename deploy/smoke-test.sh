#!/usr/bin/env bash
# Linux-mode smoke test: drives the panel API on THIS server and checks the real OS afterwards.
# Run as root on a freshly installed server (uses /root/krevia-initial-admin.txt, never prints secrets):
#   sudo bash deploy/smoke-test.sh [--keep] [--domain smoke-krevia.test]
# It creates a package + hosting account, checks user/home/nginx/PHP-FPM/DNS/mail/MariaDB/FTP, then
# suspends, unsuspends and terminates the account and checks that everything is gone.
set -uo pipefail

KEEP=0; DOMAIN=smoke-krevia.test
while [[ $# -gt 0 ]]; do case $1 in --keep) KEEP=1; shift ;; --domain) DOMAIN=$2; shift 2 ;; *) echo "unknown $1"; exit 2 ;; esac; done

ENV_FILE=/etc/krevia/krevia.env
PANEL_PORT=$(grep -m1 -oE 'listen [0-9]+ ssl' /etc/nginx/conf.d/10-krevia-panel.conf | grep -oE '[0-9]+')
BASE="https://127.0.0.1:${PANEL_PORT:-2087}"
JAR=$(mktemp); trap 'rm -f "$JAR"' EXIT
ADMIN_USER=$(sed -n 's/^username: //p' /root/krevia-initial-admin.txt)
ADMIN_PASS=$(sed -n 's/^password: //p' /root/krevia-initial-admin.txt)
rnd() { openssl rand -base64 18 | tr -d '/+=\n' | cut -c1-16; }
CUST_PASS="Aa1-$(rnd)"; MB_PASS="Bb2-$(rnd)"; DB_PASS="Cc3-$(rnd)"; FTP_PASS="Dd4-$(rnd)"

pass=0; fail=0
check() { # <name> <0|1 ok> [detail]
  if [[ $2 -eq 0 ]]; then pass=$((pass+1)); printf 'PASS  %s\n' "$1"; else fail=$((fail+1)); printf 'FAIL  %s %s\n' "$1" "${3:-}"; fi
}
api() { # METHOD PATH [json]  -> body in $BODY, status in $CODE
  local out
  out=$(curl -sk -m 120 -o /tmp/kp-smoke-body -w '%{http_code}' -X "$1" -b "$JAR" -c "$JAR" -H 'content-type: application/json' -H 'x-kp-client: smoke' \
    ${3:+--data "$3"} "$BASE/api$2")
  CODE=$out; BODY=$(cat /tmp/kp-smoke-body)
}
jget() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{let v=JSON.parse(s);for(const k of process.argv[1].split(".").filter(Boolean))v=v?.[k];process.stdout.write(v===undefined||v===null?"":typeof v==="object"?JSON.stringify(v):String(v))}catch{}})' "$1"; }
jq_() { printf '%s' "$BODY" | jget "$1"; }

echo "== panel at $BASE"
# --- meta / setup / demo
api GET /auth/meta
check "meta: setupRequired=false"       "$([[ $(jq_ setupRequired) == false ]]; echo $?)"
check "meta: demo=false, no demoCredentials" "$([[ $(jq_ demo) == false && $(jq_ demoCredentials) == '[]' ]]; echo $?)"
check "meta: mode=linux"                 "$([[ $(jq_ mode) == linux ]]; echo $?)"

# --- platform hardening: unix socket (A5), encoded API prefix (A14)
SOCK=$(sed -n 's/^KP_SOCKET=//p' $ENV_FILE | tail -n 1); HOOKPORT=$(sed -n 's/^KP_PORT=//p' $ENV_FILE | tail -n 1)
check "panel listens on a unix socket (KP_SOCKET)" "$([[ -n $SOCK && -S $SOCK ]]; echo $?)" "($SOCK)"
check "socket directory is 2750 root:www-data (setgid)" "$([[ $(stat -c '%a %U:%G' "$(dirname "${SOCK:-/nonexistent}")" 2>/dev/null) == '2750 root:www-data' ]]; echo $?)" "($(stat -c '%a %U:%G' "$(dirname "${SOCK:-/nonexistent}")" 2>/dev/null))"
check "socket is 0660 root:www-data" "$([[ $(stat -c '%a %U:%G' "${SOCK:-/nonexistent}" 2>/dev/null) == '660 root:www-data' ]]; echo $?)"
check "no KP_HOST / KP_TRUST_PROXY in env file" "$(! grep -qE '^(KP_HOST|KP_TRUST_PROXY)=' $ENV_FILE; echo $?)"
PANEL_PID=$(systemctl show -p MainPID --value krevia-panel)
check "the panel process has no TCP listener (reachable only through nginx)" "$(! ss -lntp 2>/dev/null | grep -q "pid=$PANEL_PID,"; echo $?)"
runuser -u nobody -- curl -s -m 5 --unix-socket "$SOCK" http://localhost/api/auth/meta >/dev/null 2>&1
check "unprivileged local user cannot open the panel socket" "$([[ $? -ne 0 ]]; echo $?)"
HOOK_CODE=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HOOKPORT:-12087}/api/auth/meta")
check "loopback webhook listener exposes only /api/hooks/ ($HOOK_CODE)" "$([[ $HOOK_CODE == 404 ]]; echo $?)"
# raw-URI tricks from an unprivileged local user must never reach another panel route through the hook listener
HOOK_BAD=""
for u in '/api/hooks/devtools/git/x/../../../auth/login' '/api/hooks/devtools/git/%2e%2e/%2e%2e/%2e%2e/auth/login'          '/api/auth/login;/../../hooks/devtools/git/AAAAAAAAAAAAAAAAAAAAAAAA' '/api/hooks/../auth/login' '//api/auth/login' '/%61pi/auth/login'; do
  c=$(runuser -u nobody -- curl -s -m 5 --path-as-is -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -H 'x-kp-client: x'       -H 'X-Forwarded-For: 203.0.113.77' --data '{"username":"a","password":"b"}' "http://127.0.0.1:${HOOKPORT:-12087}$u")
  [[ $c == 404 ]] || HOOK_BAD="$HOOK_BAD $u=$c"
done
check "hook listener: dot-segment / encoded / ; variants answer 404" "$([[ -z $HOOK_BAD ]]; echo $?)" "($HOOK_BAD)"
check "panel code is writable by root only" "$([[ -z $(find /opt/krevia-panel -xdev ! -type l \( -perm -o+w -o -perm -g+w \) -print -quit 2>/dev/null) ]]; echo $?)"
check "/var/log/krevia is root-owned, panel.log not world-readable" "$([[ $(stat -c '%U' /var/log/krevia) == root && $(( 0$(stat -c '%a' /var/log/krevia/panel.log 2>/dev/null || echo 0) & 4 )) -eq 0 ]]; echo $?)"
check "per-domain access logs not readable by other users" "$([[ $(( 0$(stat -c '%a' /var/log/krevia/domains) & 5 )) -eq 0 ]]; echo $?)" "($(stat -c '%a' /var/log/krevia/domains))"
if ufw status 2>/dev/null | grep -q 'Status: active'; then
  SMTP_OUT=$(runuser -u nobody -- timeout 6 bash -c 'exec 3<>/dev/tcp/192.0.2.1/25' >/dev/null 2>&1; echo $?)
  check "unprivileged users cannot open outbound SMTP (tcp/25) ($SMTP_OUT)" "$([[ $SMTP_OUT == 1 ]]; echo $?)"
fi
check "krevia.env 0600, data dir 0700" "$([[ $(stat -c '%a' $ENV_FILE) == 600 && $(stat -c '%a' /var/lib/krevia) == 700 ]]; echo $?)"
check "mail maps are not world-readable (/etc/postfix/krevia 0750, maps 0640)" "$([[ $(( 0$(stat -c '%a' /etc/postfix/krevia 2>/dev/null || echo 777) & 7 )) -eq 0 && $(( 0$(stat -c '%a' /etc/postfix/krevia/virtual_mailboxes 2>/dev/null || echo 777) & 4 )) -eq 0 && $(( 0$(stat -c '%a' /etc/postfix/krevia/virtual_mailboxes.db 2>/dev/null || echo 777) & 4 )) -eq 0 ]]; echo $?)"
check "webmail pool runs as kp-webmail, which cannot reach the panel socket" "$([[ $(grep -c '^user = kp-webmail' /etc/php/*/fpm/pool.d/krevia-system.conf 2>/dev/null | head -n 1) == 1 ]] && ! runuser -u kp-webmail -- test -r "${SOCK:-/nonexistent}" 2>/dev/null && ! runuser -u kp-webmail -- test -x /run/krevia 2>/dev/null; echo $?)"
ENC_CODE=$(curl -sk -m 10 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' --data '{"username":"x","password":"y"}' "$BASE/%61pi/auth/login")
check "encoded /%61pi/ path still needs the CSRF header ($ENC_CODE)" "$([[ $ENC_CODE == 403 ]]; echo $?)"
api POST /auth/setup '{"name":"Intruder","username":"intruder","email":"i@example.com","password":"Xx9-intruder-pass!"}'
check "POST /auth/setup refused ($CODE)" "$([[ $CODE == 403 ]]; echo $?)"
api POST /auth/setup '{"name":"Intruder","username":"intruder","email":"i@example.com","password":"Xx9-intruder-pass!","setup_token":"guess-guess-guess-guess"}'
check "POST /auth/setup wrong token refused ($CODE)" "$([[ $CODE == 403 ]]; echo $?)"
check "no KP_DEMO / KP_SETUP_TOKEN in env file" "$(! grep -qE '^(KP_DEMO|KP_SETUP_TOKEN)=' $ENV_FILE; echo $?)"

# --- login
api POST /auth/login "$(node -e 'console.log(JSON.stringify({username:process.argv[1],password:process.argv[2]}))' "$ADMIN_USER" "$ADMIN_PASS")"
check "admin login ($CODE)" "$([[ $CODE == 200 ]]; echo $?)"
[[ $CODE == 200 ]] || { echo "cannot continue without login"; exit 1; }

# --- package + account
api POST /admin/packages '{"name":"Smoke Paket","disk_mb":2048,"bandwidth_mb":10240,"inodes":100000,"max_domains":5,"max_subdomains":10,"max_email_accounts":10,"email_quota_mb":200,"max_databases":5,"max_ftp_accounts":5,"shell_access":false,"php_versions":["8.5"],"memory_mb":512,"cpu_percent":100,"max_processes":100}'
if [[ $CODE == 409 ]]; then   # left over from an earlier run: reuse it
  api GET '/admin/packages?perPage=100'
  PKG=$(printf '%s' "$BODY" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=(JSON.parse(s).items||[]).find(x=>x.name==="Smoke Paket");process.stdout.write(p?String(p.id):"")})')
  CODE=201
else
  PKG=$(jq_ id)
fi
check "create package ($CODE)" "$([[ $CODE == 201 ]]; echo $?)"
OWNER_NAME="sc$(date +%H%M%S)"
api POST /admin/accounts "$(node -e 'console.log(JSON.stringify({domain:process.argv[1],package_id:Number(process.argv[2]),new_owner:{username:process.argv[4],email:process.argv[4]+"@example.com",name:"Smoke Customer",password:process.argv[3]},password:process.argv[3],send_welcome:false}))' "$DOMAIN" "$PKG" "$CUST_PASS" "$OWNER_NAME")"
check "create account ($CODE)" "$([[ $CODE == 201 ]]; echo $?)" "$(printf '%s' "$BODY" | cut -c1-300)"
ACC=$(jq_ account.id); OWNER=$(jq_ account.owner.id); U=$(jq_ account.username); ST=$(jq_ account.status)
check "account status active ($ST)" "$([[ $ST == active ]]; echo $?)"
echo "   account id=$ACC user=$U"
[[ -n $ACC ]] || exit 1

# --- OS checks after create
check "linux user exists" "$(getent passwd "$U" >/dev/null; echo $?)"
if [[ $(getent passwd "$U" | cut -d: -f7) == /usr/sbin/nologin ]]; then
  check "no-shell account is in kp-noshell" "$(id -nG "$U" | xargs -n1 | grep -qx kp-noshell; echo $?)"
  SSHD_T=$(sshd -T -C "user=$U,host=localhost,addr=203.0.113.9" 2>/dev/null)
  check "sshd: no-shell account gets no TCP forwarding / tty / forced nologin" "$([[ $(printf '%s' "$SSHD_T" | grep -ciE '^(allowtcpforwarding no|permittty no|forcecommand /usr/sbin/nologin)$') == 3 ]]; echo $?)"
fi
check "home 0711 owner $U" "$([[ $(stat -c '%a %U' /home/$U) == "711 $U" ]]; echo $?)" "$(stat -c '%a %U' /home/$U)"
check "public_html 2750 $U:www-data" "$([[ $(stat -c '%a %U:%G' /home/$U/public_html) == "2750 $U:www-data" ]]; echo $?)" "$(stat -c '%a %U:%G' /home/$U/public_html)"
if quotaon -p /home 2>/dev/null | grep -q 'user quota on'; then
  check "disk quota set" "$([[ -n $(quota -u -w "$U" 2>/dev/null | sed -n 3p) ]]; echo $?)"
else
  echo "SKIP  quota (kernel/filesystem without user quota)"
fi
check "nginx vhost file" "$([[ -f /etc/nginx/sites-enabled/kp-$DOMAIN.conf ]]; echo $?)"
check "nginx -t" "$(nginx -t >/dev/null 2>&1; echo $?)"
check "php-fpm pool file" "$([[ -f /etc/php/8.5/fpm/pool.d/kp-$U.conf ]]; echo $?)"
check "php-fpm socket" "$([[ -S /run/php/kp-$U-8.5.sock ]]; echo $?)"
HTTP=$(curl -s -m 15 -o /tmp/kp-smoke-page -w '%{http_code}' -H "Host: $DOMAIN" http://127.0.0.1/)
check "site answers 200 ($HTTP)" "$([[ $HTTP == 200 ]]; echo $?)"
printf '<?php echo posix_getpwuid(posix_geteuid())["name"], "|", php_sapi_name();' | runuser -u "$U" -- tee "/home/$U/public_html/whoami.php" >/dev/null
OUT=$(curl -s -m 15 -H "Host: $DOMAIN" http://127.0.0.1/whoami.php)
check "PHP runs as $U via FPM ($OUT)" "$([[ $OUT == "$U|fpm-fcgi" ]]; echo $?)"
SOA=$(dig +short @127.0.0.1 "$DOMAIN" SOA)
check "dig SOA @127.0.0.1" "$([[ -n $SOA ]]; echo $?)" "($SOA)"

# --- mailbox
api POST "/accounts/$ACC/email/mailboxes" "$(node -e 'console.log(JSON.stringify({local:"info",domain:process.argv[1],password:process.argv[2],quota_mb:100}))' "$DOMAIN" "$MB_PASS")"
check "create mailbox ($CODE)" "$([[ $CODE == 201 ]]; echo $?)" "$(printf '%s' "$BODY" | cut -c1-200)"
doveadm auth test "info@$DOMAIN" "$MB_PASS" >/dev/null 2>&1; check "doveadm auth test" "$?"
check "maildir created" "$([[ -d /home/$U/mail/$DOMAIN/info/cur ]]; echo $?)"
printf 'From: root@%s\nTo: info@%s\nSubject: smoke test\n\nhello\n' "$(hostname -f)" "$DOMAIN" | sendmail -f "root@$(hostname -f)" "info@$DOMAIN"
for i in $(seq 1 20); do [[ -n $(find /home/$U/mail/$DOMAIN/info/new -type f 2>/dev/null) ]] && break; sleep 1; done
check "local message delivered to Maildir" "$([[ -n $(find /home/$U/mail/$DOMAIN/info/new -type f 2>/dev/null) ]]; echo $?)" "$(postqueue -p 2>/dev/null | tail -n 3)"
check "sender_login map has mailbox" "$(grep -q "^info@$DOMAIN" /etc/postfix/krevia/sender_login; echo $?)"

# submission: the mailbox owner may use its own address, nobody may forge another address (reject_sender_login_mismatch)
printf 'From: info@%s
To: info@%s
Subject: submission ok

hi
' "$DOMAIN" "$DOMAIN" >/tmp/kp-smoke-msg
curl -sk -m 30 --ssl-reqd "smtp://127.0.0.1:587" --user "info@$DOMAIN:$MB_PASS" --mail-from "info@$DOMAIN" --mail-rcpt "info@$DOMAIN" -T /tmp/kp-smoke-msg >/tmp/kp-smoke-smtp1 2>&1
check "submission 587: own sender accepted" "$?" "$(head -c 200 /tmp/kp-smoke-smtp1)"
curl -sk -m 30 --ssl-reqd "smtp://127.0.0.1:587" --user "info@$DOMAIN:$MB_PASS" --mail-from "forged@$DOMAIN" --mail-rcpt "info@$DOMAIN" -T /tmp/kp-smoke-msg >/tmp/kp-smoke-smtp2 2>&1
check "submission 587: forged sender rejected" "$([[ $? -ne 0 ]]; echo $?)" "$(head -c 200 /tmp/kp-smoke-smtp2)"
curl -sk -m 30 --ssl "smtps://127.0.0.1:465" --user "info@$DOMAIN:$MB_PASS" --mail-from "forged@$DOMAIN" --mail-rcpt "info@$DOMAIN" -T /tmp/kp-smoke-msg >/tmp/kp-smoke-smtp3 2>&1
check "smtps 465: forged sender rejected" "$([[ $? -ne 0 ]]; echo $?)" "$(head -c 200 /tmp/kp-smoke-smtp3)"
curl -sk -m 30 --ssl-reqd "smtp://127.0.0.1:587" --user "info@$DOMAIN:$MB_PASS" --mail-from "someone@example.net" --mail-rcpt "info@$DOMAIN" -T /tmp/kp-smoke-msg >/dev/null 2>&1; SMTP_RC=$?
check "submission 587: external envelope sender rejected at RCPT (curl $SMTP_RC)" "$([[ $SMTP_RC == 55 ]]; echo $?)"
# header From (rspamd prefilter, configure_mail_sender_policy): Postfix checks only the envelope sender, so the header
# From must be the SMTP login as well (case-insensitive, display name allowed). The null sender <> stays allowed but
# needs the own From too. A refused message gets 554 after DATA (curl exit 8) and is never delivered.
check "rspamd sender policy installed (local.d/rspamd.lua)" "$(grep -qs KREVIA_AUTH_FROM_MISMATCH /etc/rspamd/local.d/rspamd.lua; echo $?)"
SUB_T0=$(date +%s)
smtp_rc() { # <url> <subject> <header From> [envelope sender; none = null sender <>]  -> curl exit code
  printf 'From: %s\nTo: info@%s\nSubject: %s\n\nhi\n' "$3" "$DOMAIN" "$2" >/tmp/kp-smoke-hdr
  curl -sk -m 30 --ssl-reqd "$1" --user "info@$DOMAIN:$MB_PASS" ${4:+--mail-from "$4"} --mail-rcpt "info@$DOMAIN" -T /tmp/kp-smoke-hdr >/dev/null 2>&1; echo $?
}
SMTP_RC=$(smtp_rc smtp://127.0.0.1:587 "smoke hdr forged 587" "\"Boss\" <ceo@$DOMAIN>" "info@$DOMAIN")
check "submission 587: forged header From rejected (curl $SMTP_RC)" "$([[ $SMTP_RC == 8 ]]; echo $?)"
SMTP_RC=$(smtp_rc smtps://127.0.0.1:465 "smoke hdr forged 465" "ceo@example.net" "info@$DOMAIN")
check "smtps 465: forged header From rejected (curl $SMTP_RC)" "$([[ $SMTP_RC == 8 ]]; echo $?)"
SMTP_RC=$(smtp_rc smtps://127.0.0.1:465 "smoke hdr own 465" "\"Info Desk\" <INFO@$DOMAIN>" "info@$DOMAIN")
check "smtps 465: own header From with display name accepted (curl $SMTP_RC)" "$([[ $SMTP_RC == 0 ]]; echo $?)"
SMTP_RC=$(smtp_rc smtp://127.0.0.1:587 "smoke hdr null own" "info@$DOMAIN")
check "submission 587: null sender <> with own header From accepted (curl $SMTP_RC)" "$([[ $SMTP_RC == 0 ]]; echo $?)"
SMTP_RC=$(smtp_rc smtp://127.0.0.1:587 "smoke hdr null forged" "ceo@$DOMAIN")
check "submission 587: null sender <> with forged header From rejected (curl $SMTP_RC)" "$([[ $SMTP_RC == 8 ]]; echo $?)"
rm -f /tmp/kp-smoke-hdr
INBOX=/home/$U/mail/$DOMAIN/info
for i in $(seq 1 20); do [[ $(grep -ls '^Subject: smoke hdr own 465\|^Subject: smoke hdr null own' "$INBOX"/new/* "$INBOX"/cur/* | wc -l) -ge 2 ]] && break; sleep 1; done
check "accepted messages delivered, forged header From never delivered" "$([[ $(grep -ls '^Subject: smoke hdr own 465\|^Subject: smoke hdr null own' "$INBOX"/new/* "$INBOX"/cur/* | wc -l) -ge 2 && -z $(grep -ls '^Subject: smoke hdr forged\|^Subject: smoke hdr null forged' "$INBOX"/new/* "$INBOX"/cur/*) ]]; echo $?)"
check "postfix log: the 3 refusals are milter-rejects of the sender policy" "$([[ $(journalctl -q -o cat --since "@$SUB_T0" 2>/dev/null | grep -c "milter-reject: END-OF-MESSAGE.*SMTP login.*to=<info@$DOMAIN>") -ge 3 ]]; echo $?)"

# IMAPS + Roundcube webmail login (hostname vhost on 443, PHP 8.5, IMAP/SMTP over TLS on localhost)
curl -sk -m 20 "imaps://127.0.0.1/" --user "info@$DOMAIN:$MB_PASS" >/tmp/kp-smoke-imap 2>&1; check "IMAPS login (993)" "$?" "$(head -c 150 /tmp/kp-smoke-imap)"
HOSTN=$(grep -oE 'server_name [a-z0-9.-]+;' /etc/nginx/conf.d/10-krevia-panel.conf | grep -v ' _;' | head -n 1 | awk '{print $2}' | tr -d ';')
RC="--resolve $HOSTN:443:127.0.0.1 https://$HOSTN/webmail"
RCJ=$(mktemp)
RCTOK=$(curl -sk -m 20 -c "$RCJ" $RC/ | grep -o 'name="_token" value="[^"]*"' | head -n 1 | sed 's/.*value="//; s/"$//')
RCCODE=$(curl -sk -m 30 -b "$RCJ" -c "$RCJ" -o /dev/null -w '%{http_code}' --data-urlencode "_token=$RCTOK" --data-urlencode "_task=login" --data-urlencode "_action=login" \
  --data-urlencode "_timezone=UTC" --data-urlencode "_user=info@$DOMAIN" --data-urlencode "_pass=$MB_PASS" "$(echo $RC | sed 's/.*https/https/')/?_task=login" --resolve "$HOSTN:443:127.0.0.1")
check "Roundcube login redirects (302, got $RCCODE)" "$([[ $RCCODE == 302 ]]; echo $?)"
RCBODY=$(curl -sk -m 30 -b "$RCJ" --resolve "$HOSTN:443:127.0.0.1" "https://$HOSTN/webmail/?_task=mail&_mbox=INBOX")
check "Roundcube mail view shows the mailbox" "$(printf '%s' "$RCBODY" | grep -q "info@$DOMAIN"; echo $?)"
rm -f "$RCJ"

# --- database
api POST "/accounts/$ACC/databases/wizard" "$(node -e 'console.log(JSON.stringify({engine:"mysql",database:"smoke",username:"smoke",password:process.argv[1]}))' "$DB_PASS")"
check "create database+user ($CODE)" "$([[ $CODE == 201 ]]; echo $?)" "$(printf '%s' "$BODY" | cut -c1-300)"
DBN=$(jq_ database.name); DBU=$(jq_ user.username)
MYSQL_PWD="$DB_PASS" mariadb -u "$DBU" -h localhost -D "$DBN" -e 'SELECT 1' >/dev/null 2>&1; check "MariaDB login as $DBU" "$?"

# --- FTP
api POST "/accounts/$ACC/ftp/accounts" "$(node -e 'console.log(JSON.stringify({name:"ftp1",domain:process.argv[1],password:process.argv[2],directory:"public_html"}))' "$DOMAIN" "$FTP_PASS")"
check "create ftp account ($CODE)" "$([[ $CODE == 201 ]]; echo $?)" "$(printf '%s' "$BODY" | cut -c1-200)"
FTPL=$(jq_ login)
curl -s -m 20 --ftp-pasv -u "$FTPL:$FTP_PASS" ftp://127.0.0.1/ -l 2>/tmp/kp-smoke-ftp | grep -q 'index.html'; check "FTP login + listing as $FTPL" "$?" "$(head -c 200 /tmp/kp-smoke-ftp)"

# --- suspend / unsuspend
api POST "/admin/accounts/$ACC/suspend" '{"reason":"smoke test","notify_owner":false}'
check "suspend ($CODE)" "$([[ $CODE == 200 ]]; echo $?)"
check "user locked" "$([[ $(passwd -S "$U" | awk '{print $2}') == L ]]; echo $?)"
HTTP=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -H "Host: $DOMAIN" http://127.0.0.1/)
check "suspended site answers 503 ($HTTP)" "$([[ $HTTP == 503 ]]; echo $?)"
api POST "/admin/accounts/$ACC/unsuspend" '{"notify_owner":false}'
check "unsuspend ($CODE)" "$([[ $CODE == 200 ]]; echo $?)"
check "user unlocked" "$([[ $(passwd -S "$U" | awk '{print $2}') == P ]]; echo $?)"
HTTP=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -H "Host: $DOMAIN" http://127.0.0.1/)
check "site answers 200 again ($HTTP)" "$([[ $HTTP == 200 ]]; echo $?)"

# --- terminate
if [[ $KEEP -eq 0 ]]; then
  api DELETE "/admin/accounts/$ACC" "$(node -e 'console.log(JSON.stringify({confirm:process.argv[1]}))' "$U")"
  check "terminate ($CODE)" "$([[ $CODE == 200 ]]; echo $?)" "$(printf '%s' "$BODY" | cut -c1-300)"
  check "linux user removed" "$(! getent passwd "$U" >/dev/null; echo $?)"
  check "home removed" "$([[ ! -e /home/$U ]]; echo $?)"
  check "nginx vhost removed" "$([[ ! -e /etc/nginx/sites-enabled/kp-$DOMAIN.conf ]]; echo $?)"
  check "php-fpm pool removed" "$([[ ! -e /etc/php/8.5/fpm/pool.d/kp-$U.conf ]]; echo $?)"
  check "dns zone removed" "$([[ -z $(dig +short @127.0.0.1 "$DOMAIN" SOA) && ! -e /etc/bind/krevia/db.$DOMAIN ]]; echo $?)"
  check "mailbox maps cleared" "$(! grep -q "$DOMAIN" /etc/postfix/krevia/virtual_domains /etc/postfix/krevia/virtual_mailboxes /etc/postfix/krevia/sender_login /etc/dovecot/krevia/passwd 2>/dev/null; echo $?)"
  check "mariadb database dropped" "$([[ -z $(mariadb -N -e "SHOW DATABASES LIKE '$DBN'") ]]; echo $?)"
  check "mariadb user dropped" "$([[ -z $(mariadb -N -e "SELECT user FROM mysql.user WHERE user='$DBU'") ]]; echo $?)"
  check "ftp virtual user removed" "$(! pure-pw list 2>/dev/null | grep -q "$FTPL"; echo $?)"
  api DELETE "/admin/customers/$OWNER" "$(node -e 'console.log(JSON.stringify({confirm:process.argv[1],terminate_accounts:true}))' "$OWNER_NAME")"
  check "delete smoke customer ($CODE)" "$([[ $CODE == 200 ]]; echo $?)"
  api DELETE "/admin/packages/$PKG" "{}"
  check "delete package ($CODE)" "$([[ $CODE == 200 || $CODE == 204 ]]; echo $?)" "$(printf '%s' "$BODY" | cut -c1-200)"
  api POST /auth/logout '{}'
fi
echo "== $pass passed, $fail failed"
[[ $fail -eq 0 ]]

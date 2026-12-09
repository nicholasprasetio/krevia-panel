# Managed by the Krevia installer (deploy/install.sh).
# Loopback-only listener for push-to-deploy webhooks (git post-receive hooks run as the hosting account and call
# http://127.0.0.1:__INTERNAL_PORT__/api/hooks/devtools/git/<token>). Every local process (tenant PHP, cron, shells) can
# connect here, so it exposes exactly ONE route: the request URI is matched as a whole and the upstream URI is rebuilt
# from the captured token (proxy_pass with an explicit URI), so no raw-URI trick (dot segments, %2e, ;, //) can reach
# another panel route. X-Forwarded-For is always overwritten with the peer address (127.0.0.1): a tenant cannot spoof
# its address and loopback gets no privilege in the panel (fail2ban/blocks still count it).
# The panel itself listens on a unix socket that tenants cannot open (see 10-krevia-panel.conf).
# Placeholder filled in at install time: __INTERNAL_PORT__

server {
    listen 127.0.0.1:__INTERNAL_PORT__;
    server_name _;
    server_tokens off;
    access_log off;
    client_max_body_size 1m;

    location ~ "^/api/hooks/devtools/git/([A-Za-z0-9_-]{16,128})$" {
        limit_except POST { deny all; }
        proxy_pass http://krevia_panel_backend/api/hooks/devtools/git/$1;
        proxy_http_version 1.1;
        proxy_set_header Host localhost;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Host "";
        proxy_set_header X-Forwarded-Proto http;
        proxy_set_header Connection "";
        proxy_pass_request_body on;
        proxy_read_timeout 60s;
    }

    location / { return 404; }
}

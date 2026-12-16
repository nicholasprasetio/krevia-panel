# Managed by the Krevia installer (deploy/install.sh) - the panel's own front proxy.
# Kept separate from customer vhosts (those live in /etc/nginx/sites-enabled/kp-*.conf).
# Placeholders are filled in at install time: __HOSTNAME__ __PANEL_PORT__ __PANEL_SOCKET__

map $http_upgrade $kp_panel_connection {
    default upgrade;
    ''      '';
}

upstream krevia_panel_backend {
    # unix socket in a directory only root and the nginx group can enter (X-Forwarded-For is trusted on it only)
    server unix:__PANEL_SOCKET__;
    keepalive 16;
}

# --- Panel on its own TLS port (the SSL module replaces the certificate files in /etc/krevia/ssl/_service/panel) ---
server {
    listen __PANEL_PORT__ ssl;
    listen [::]:__PANEL_PORT__ ssl;
    http2 on;
    error_page 497 =301 https://$host:$server_port$request_uri;
    server_name _;

    ssl_certificate     /etc/krevia/ssl/_service/panel/fullchain.pem;
    ssl_certificate_key /etc/krevia/ssl/_service/panel/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:KPPANELSSL:5m;
    ssl_session_timeout 1h;
    ssl_session_tickets off;

    # File manager, backup restore and branding uploads
    client_max_body_size 2048m;
    client_body_timeout 300s;
    server_tokens off;
    access_log /var/log/krevia/panel-access.log;

    # X-Content-Type-Options / Referrer-Policy / X-Frame-Options / CSP are sent by the panel itself (server/src/app.ts SECURITY_HEADERS);
    # do not add them here too, or each header is sent twice.

    location /api/ {
        proxy_pass http://krevia_panel_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $kp_panel_connection;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://krevia_panel_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header Connection "";
        proxy_read_timeout 300s;
    }
}

# --- Server hostname on 80/443: ACME challenges, webmail (Roundcube), pointer to the panel ---
server {
    listen 80;
    listen [::]:80;
    server_name __HOSTNAME__;
    include snippets/krevia-acme.conf;
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name __HOSTNAME__;

    ssl_certificate     /etc/krevia/ssl/_service/panel/fullchain.pem;
    ssl_certificate_key /etc/krevia/ssl/_service/panel/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    server_tokens off;
    client_max_body_size 64m;

    root /var/www/krevia;

    location = / { return 302 https://$host:__PANEL_PORT__/; }

    location ^~ /webmail/ {
        index index.php;
        location ~ ^/webmail/(?:config|temp|logs|bin|SQL|installer|vendor|program/(?:include|lib|localization|steps))(?:/|$) { return 404; }
        location ~ \.php$ {
            include fastcgi_params;
            fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
            fastcgi_pass unix:/run/php/krevia-system.sock;
            fastcgi_read_timeout 120s;
        }
    }
}

#!/usr/bin/env bash
set -euo pipefail
[[ "$(/opt/elasticbeanstalk/bin/get-config environment -k APP_ENV)" == demo ]] || exit 0
command -v certbot >/dev/null || dnf install -y certbot
certbot --version
D=/etc/loqum-demo-tls
live=/etc/letsencrypt/live/demo.findloqum.com
web=/var/www/letsencrypt
hooks=/etc/letsencrypt/renewal-hooks/deploy
install -d -m 0755 "$web" "$web/.well-known" "$web/.well-known/acme-challenge" "$hooks" "$D" "$D/active"
exec 9>"$D/lock"
flock -w 120 9
install -m 0644 .platform/loqum/redirect.template "$D/active/redirect.conf"
install -m 0644 .platform/loqum/tls.template "$D/tls.template"
install -m 0755 .platform/loqum/recover.sh "$D/recover.sh"
if [[ -s "$live/fullchain.pem" && -s "$live/privkey.pem" ]]; then
    install -m 0644 "$D/tls.template" "$D/active/tls.conf"
    rm -f "$D/pending"
elif [[ -e "$live" || -e /etc/letsencrypt/renewal/demo.findloqum.com.conf || -e "$D/active/tls.conf" ]]; then
    echo "Incomplete certificate state. Stopping for review." >&2
    exit 1
else
    touch "$D/pending"
fi
cat > "$hooks/01-reload-nginx.sh" <<'HOOK'
#!/usr/bin/env bash
set -euo pipefail
nginx -t
systemctl reload nginx
HOOK
chmod 0755 "$hooks/01-reload-nginx.sh"
cat >/etc/systemd/system/loqum-tls.service <<'SERVICE'
[Unit]
Description=Loqum demo certificate bootstrap
After=network-online.target nginx.service
ConditionPathExists=/etc/loqum-demo-tls/pending
[Service]
Type=oneshot
ExecStart=/etc/loqum-demo-tls/recover.sh
TimeoutStartSec=5min
SERVICE
cat >/etc/systemd/system/loqum-tls.timer <<'TIMER'
[Unit]
Description=Retry Loqum certificate bootstrap while waiting for DNS
[Timer]
OnActiveSec=15s
OnUnitInactiveSec=2min
AccuracySec=10s
[Install]
WantedBy=timers.target
TIMER
systemctl daemon-reload
systemctl enable --now certbot-renew.timer
systemctl is-active --quiet certbot-renew.timer

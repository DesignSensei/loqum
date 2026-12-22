#!/usr/bin/env bash
set -euo pipefail
[[ "$(/opt/elasticbeanstalk/bin/get-config environment -k APP_ENV)" == demo ]] || exit 0
base=/etc/nginx/conf.d
eb=$base/elasticbeanstalk
acme=$eb/01-acme-challenge.conf
chown -h root:root "$base" "$eb" "$acme" "$base/zz-loqum.conf"
chmod 0755 "$base" "$eb"
chmod 0644 "$acme" "$base/zz-loqum.conf"
nginx -t
systemctl reload nginx
if [[ -e /etc/loqum-demo-tls/pending ]]; then
    systemctl enable --now loqum-tls.timer
else
    curl -fsS --max-time 15 --resolve demo.findloqum.com:443:127.0.0.1 https://demo.findloqum.com/login -o /dev/null
    curl -fsS --max-time 15 --resolve demo.findloqum.com:443:127.0.0.1 https://demo.findloqum.com/assets/plugins/global/plugins.bundle.css -o /dev/null
fi

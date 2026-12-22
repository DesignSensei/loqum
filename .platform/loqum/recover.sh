#!/usr/bin/env bash
set -euo pipefail
D=/etc/loqum-demo-tls
domain=demo.findloqum.com
live=/etc/letsencrypt/live/$domain
web=/var/www/letsencrypt
exec 9>"$D/lock"
flock -n 9 || exit 0
[[ -e "$D/pending" ]] || exit 0
[[ "$(/opt/elasticbeanstalk/bin/get-config environment -k APP_ENV)" == demo ]] || exit 1
if [[ ! -s "$live/fullchain.pem" || ! -s "$live/privkey.pem" ]]; then
    if [[ -e "$live" || -e "/etc/letsencrypt/renewal/$domain.conf" ]]; then
        echo "Incomplete Certbot state. Inspect manually." >&2
        exit 1
    fi
    if [[ -e "$D/attempt" ]] && (( $(date +%s) - $(stat -c %Y "$D/attempt") < 3600 )); then exit 0; fi
    token=$(cat /proc/sys/kernel/random/uuid)
    uri=".well-known/acme-challenge/$token"
    trap 'rm -f "$web/$uri"' EXIT
    printf '%s' "$token" > "$web/$uri"
    chmod 0644 "$web/$uri"
    if [[ "$(curl -fsS --max-time 12 "http://$domain/$uri")" != "$token" ]]; then
        echo "Waiting for public HTTP routing to this instance."
        exit 0
    fi
    touch "$D/attempt"
    certbot certonly --non-interactive --agree-tos --email security@findloqum.com       --webroot -w "$web" -d "$domain" --cert-name "$domain" --keep-until-expiring
fi
install -m 0644 "$D/tls.template" "$D/active/tls.tmp"
mv "$D/active/tls.tmp" "$D/active/tls.conf"
if ! nginx -t || ! systemctl reload nginx; then
    rm -f "$D/active/tls.conf"
    exit 1
fi
curl -fsS --max-time 15 --resolve "$domain:443:127.0.0.1" "https://$domain/login" -o /dev/null
rm -f "$D/pending"
systemctl disable --now loqum-tls.timer

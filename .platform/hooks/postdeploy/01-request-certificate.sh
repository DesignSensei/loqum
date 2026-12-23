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

check_https_readiness() {
    local url="$1"
    local attempt
    local max_attempts=20

    for ((attempt=1; attempt<=max_attempts; attempt++)); do
        echo "[TLS] Readiness check $attempt/$max_attempts: $url"

        if curl -fsS \
            --connect-timeout 5 \
            --max-time 10 \
            --resolve demo.findloqum.com:443:127.0.0.1 \
            "$url" \
            -o /dev/null; then

            echo "[TLS] Readiness check passed: $url"
            return 0
        fi

        if (( attempt < max_attempts )); then
            sleep 3
        fi
    done

    echo "[TLS] Readiness check failed: $url" >&2
    return 1
}

if [[ -e /etc/loqum-demo-tls/pending ]]; then
    systemctl enable --now loqum-tls.timer
else
    check_https_readiness "https://demo.findloqum.com/login"
    check_https_readiness "https://demo.findloqum.com/assets/plugins/global/plugins.bundle.css"
fi

echo "[TLS] Post-deployment hook completed successfully."

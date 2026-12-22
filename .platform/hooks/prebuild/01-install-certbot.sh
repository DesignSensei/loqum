#!/usr/bin/env bash
# .platform/hooks/prebuild/01-install-certbot.sh

# Install Certbot and prepare the Let's Encrypt
# HTTP-01 domain verification directory.

set -euo pipefail

echo "===== Preparing Certbot dependencies ====="

# ───────────────────── ENVIRONMENT GUARD ─────────────────────

APP_ENV=$(/opt/elasticbeanstalk/bin/get-config environment -k APP_ENV)

if [[ "$APP_ENV" != "demo" ]]; then
    echo "Skipping Certbot setup outside the demo environment."
    exit 0
fi

# ───────────────────── CERTBOT INSTALLATION ─────────────────────

if command -v certbot >/dev/null 2>&1; then
    echo "Certbot is already installed."
else
    echo "Installing Certbot..."

    dnf install -y certbot

    echo "Certbot installation completed."
fi

# ───────────────────── INSTALLATION VERIFICATION ─────────────────────

echo "Installed Certbot version:"

certbot --version

# ───────────────────── ACME WEBROOT ─────────────────────

ACME_WEBROOT="/var/www/letsencrypt"

echo "Preparing ACME verification directory..."

install -d -m 0755 \
    "$ACME_WEBROOT" \
    "$ACME_WEBROOT/.well-known" \
    "$ACME_WEBROOT/.well-known/acme-challenge"

echo "ACME verification directory ready."

echo "===== Certbot preparation completed ====="
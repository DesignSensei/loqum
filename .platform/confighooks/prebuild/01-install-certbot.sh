#!/usr/bin/env bash
set -euo pipefail
exec bash .platform/hooks/prebuild/01-install-certbot.sh

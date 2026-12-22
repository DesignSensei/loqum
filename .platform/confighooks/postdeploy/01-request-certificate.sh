#!/usr/bin/env bash
set -euo pipefail
exec bash .platform/hooks/postdeploy/01-request-certificate.sh

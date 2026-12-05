#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec "${NODE_PATH:-node}" --import tsx start-local.ts

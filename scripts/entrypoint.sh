#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data}"
TEMPLATE_DIR="${MTA_TEMPLATE_DIR:-/opt/mta-template}"
MTA_DIR="${DATA_DIR}/mta"

mkdir -p "$DATA_DIR/mta" "$DATA_DIR/backups" "$DATA_DIR/panel" "$DATA_DIR/tools"

if [ -d "$TEMPLATE_DIR" ] && [ -f "$TEMPLATE_DIR/mta-server64" ]; then
  # First-time bootstrap when volume is empty
  if [ ! -f "$MTA_DIR/mta-server64" ]; then
    echo "[Entrypoint] Bootstrapping MTA:SA server files into persistent volume: $MTA_DIR"
    cp -a "$TEMPLATE_DIR/." "$MTA_DIR/"
  else
    # Ensure core runtime directories and executable bit exist without overwriting user configs/resources
    mkdir -p "$MTA_DIR/mods/deathmatch/logs" "$MTA_DIR/mods/deathmatch/resources" "$MTA_DIR/mods/deathmatch/resource-cache"
    if [ ! -d "$MTA_DIR/x64" ] && [ -d "$TEMPLATE_DIR/x64" ]; then
      cp -a "$TEMPLATE_DIR/x64" "$MTA_DIR/x64"
    fi
    if [ ! -f "$MTA_DIR/mods/deathmatch/mtaserver.conf" ] && [ -f "$TEMPLATE_DIR/mods/deathmatch/mtaserver.conf" ]; then
      cp -a "$TEMPLATE_DIR/mods/deathmatch/mtaserver.conf" "$MTA_DIR/mods/deathmatch/mtaserver.conf"
    fi
    if [ ! -f "$MTA_DIR/mods/deathmatch/acl.xml" ] && [ -f "$TEMPLATE_DIR/mods/deathmatch/acl.xml" ]; then
      cp -a "$TEMPLATE_DIR/mods/deathmatch/acl.xml" "$MTA_DIR/mods/deathmatch/acl.xml"
    fi
    # Seed default resources only if the resources folder is completely empty
    if [ -d "$TEMPLATE_DIR/mods/deathmatch/resources" ] && [ -z "$(ls -A "$MTA_DIR/mods/deathmatch/resources" 2>/dev/null || true)" ]; then
      echo "[Entrypoint] Resources folder is empty; seeding default MTA:SA resources..."
      cp -a "$TEMPLATE_DIR/mods/deathmatch/resources/." "$MTA_DIR/mods/deathmatch/resources/"
    fi
  fi
  chmod +x "$MTA_DIR/mta-server64" 2>/dev/null || true
fi

echo "[Entrypoint] Starting MTA:SA Cloud Panel..."
exec "$@"

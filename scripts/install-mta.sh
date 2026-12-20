#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${1:-/opt/mta-template}"
MODE="${2:-all}"
ALLOW_MISSING_RESOURCES="${3:-}"

SERVER_URL="${MTA_SERVER_URL:-https://linux.mtasa.com/dl/multitheftauto_linux_x64.tar.gz}"
BASECONFIG_URL="${MTA_BASECONFIG_URL:-https://linux.mtasa.com/dl/baseconfig.tar.gz}"
RESOURCES_URL="${MTA_RESOURCES_URL:-https://mirror.mtasa.com/mtasa/resources/mtasa-resources-latest.zip}"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

mkdir -p "$TARGET_DIR"

install_server() {
  echo "[MTA Installer] Downloading MTA:SA Linux x64 server..."
  curl -fSL --retry 3 --retry-delay 3 --connect-timeout 20 "$SERVER_URL" -o "$TMP_DIR/mta-server.tar.gz"
  mkdir -p "$TMP_DIR/server"
  tar -xzf "$TMP_DIR/mta-server.tar.gz" -C "$TMP_DIR/server"

  if [ -f "$TMP_DIR/server/multitheftauto_linux_x64/mta-server64" ]; then
    cp -a "$TMP_DIR/server/multitheftauto_linux_x64/." "$TARGET_DIR/"
  elif [ -f "$TMP_DIR/server/mta-server64" ]; then
    cp -a "$TMP_DIR/server/." "$TARGET_DIR/"
  else
    echo "[MTA Installer] ERROR: Could not locate mta-server64 inside archive." >&2
    exit 1
  fi

  chmod +x "$TARGET_DIR/mta-server64"
  mkdir -p "$TARGET_DIR/mods/deathmatch/logs" "$TARGET_DIR/mods/deathmatch/resources" "$TARGET_DIR/mods/deathmatch/resource-cache"
  echo "[MTA Installer] Server binary installed."

  echo "[MTA Installer] Downloading MTA:SA baseconfig..."
  curl -fSL --retry 3 --retry-delay 3 --connect-timeout 20 "$BASECONFIG_URL" -o "$TMP_DIR/baseconfig.tar.gz"
  mkdir -p "$TMP_DIR/baseconfig"
  tar -xzf "$TMP_DIR/baseconfig.tar.gz" -C "$TMP_DIR/baseconfig"

  SRC_CFG="$TMP_DIR/baseconfig"
  if [ -d "$TMP_DIR/baseconfig/baseconfig" ]; then
    SRC_CFG="$TMP_DIR/baseconfig/baseconfig"
  fi

  # Copy base config files without overwriting existing custom user configs
  for f in "$SRC_CFG"/*; do
    [ -e "$f" ] || continue
    base="$(basename "$f")"
    if [ ! -e "$TARGET_DIR/mods/deathmatch/$base" ]; then
      cp -a "$f" "$TARGET_DIR/mods/deathmatch/$base"
    fi
  done
  echo "[MTA Installer] Base config ready."
}

install_resources() {
  echo "[MTA Installer] Downloading official MTA:SA default resources..."
  if ! curl -fSL --retry 3 --retry-delay 3 --connect-timeout 20 "$RESOURCES_URL" -o "$TMP_DIR/resources.zip"; then
    if [ "$ALLOW_MISSING_RESOURCES" = "--allow-missing-resources" ]; then
      echo "[MTA Installer] WARNING: Could not download default resources during build; you can install them later from the panel." >&2
      return 0
    fi
    echo "[MTA Installer] ERROR: Failed to download default resources from $RESOURCES_URL" >&2
    exit 1
  fi

  mkdir -p "$TMP_DIR/resources"
  if ! unzip -q -o "$TMP_DIR/resources.zip" -d "$TMP_DIR/resources"; then
    if [ "$ALLOW_MISSING_RESOURCES" = "--allow-missing-resources" ]; then
      echo "[MTA Installer] WARNING: Failed to extract default resources archive." >&2
      return 0
    fi
    echo "[MTA Installer] ERROR: Failed to extract default resources archive." >&2
    exit 1
  fi

  mkdir -p "$TARGET_DIR/mods/deathmatch/resources"
  SRC_RES="$TMP_DIR/resources"
  # If the zip wrapped everything inside a single top-level directory (not a [category] folder)
  TOP_COUNT="$(find "$TMP_DIR/resources" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')"
  if [ "$TOP_COUNT" = "1" ]; then
    ONLY_ITEM="$(find "$TMP_DIR/resources" -mindepth 1 -maxdepth 1)"
    ONLY_NAME="$(basename "$ONLY_ITEM")"
    if [ -d "$ONLY_ITEM" ] && [ "${ONLY_NAME:0:1}" != "[" ] && [ ! -f "$ONLY_ITEM/meta.xml" ]; then
      SRC_RES="$ONLY_ITEM"
    fi
  fi

  # Copy without clobbering existing user resources
  cp -an "$SRC_RES/." "$TARGET_DIR/mods/deathmatch/resources/" 2>/dev/null || cp -a -n "$SRC_RES/." "$TARGET_DIR/mods/deathmatch/resources/" || true
  echo "[MTA Installer] Default resources installed."
}

case "$MODE" in
  all)
    install_server
    install_resources
    ;;
  server)
    install_server
    ;;
  resources)
    install_resources
    ;;
  *)
    echo "Usage: $0 <target_dir> [all|server|resources] [--allow-missing-resources]" >&2
    exit 1
    ;;
esac

echo "[MTA Installer] Done -> $TARGET_DIR"

#!/bin/sh
set -eu

REPO="${AURA_REPO:-sayakaho/Antigravity-Aura}"
VERSION="${AURA_VERSION:-latest}"
AURA_HOME="${AURA_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/aura}"
BIN_DIR="${AURA_BIN_DIR:-$HOME/.local/bin}"
LOCAL_ARCHIVE="${AURA_LOCAL_ARCHIVE:-}"
POST_PLUGIN=""
POST_SERVICE=""

log() {
  printf '[aura-install] %s\n' "$*"
}

die() {
  printf '[aura-install] Error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Aura CLI Installer

Usage:
  curl -fsSL https://raw.githubusercontent.com/sayakaho/Antigravity-Aura/main/install.sh | sh
  curl -fsSL https://raw.githubusercontent.com/sayakaho/Antigravity-Aura/main/install.sh | sh -s -- [options]

Options:
  --version <vX.Y.Z>               Install a specific release tag (default: latest)
  --home <dir>                     Installation directory (default: ~/.local/share/aura)
  --bin-dir <dir>                  Binary wrapper directory (default: ~/.local/bin)
  --plugin <antigravity|claude-code|all>
                                   Install Harness plugin(s) right after CLI setup
  --service <local|hub|agent>      Install & start background OS service after setup
  -h, --help                       Show this help

Environment variables:
  AURA_VERSION, AURA_HOME, AURA_BIN_DIR, AURA_REPO, AURA_LOCAL_ARCHIVE
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "--version requires a value"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    --home)
      [ "$#" -ge 2 ] || die "--home requires a value"
      AURA_HOME="$2"
      shift 2
      ;;
    --home=*)
      AURA_HOME="${1#--home=}"
      shift
      ;;
    --bin-dir)
      [ "$#" -ge 2 ] || die "--bin-dir requires a value"
      BIN_DIR="$2"
      shift 2
      ;;
    --bin-dir=*)
      BIN_DIR="${1#--bin-dir=}"
      shift
      ;;
    --plugin)
      [ "$#" -ge 2 ] || die "--plugin requires a value"
      POST_PLUGIN="$2"
      shift 2
      ;;
    --plugin=*)
      POST_PLUGIN="${1#--plugin=}"
      shift
      ;;
    --service)
      [ "$#" -ge 2 ] || die "--service requires a value"
      POST_SERVICE="$2"
      shift 2
      ;;
    --service=*)
      POST_SERVICE="${1#--service=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

detect_runtime() {
  if command -v node >/dev/null 2>&1; then
    NODE_BIN="$(command -v node)"
    NODE_MAJOR="$("$NODE_BIN" -p 'parseInt(process.versions.node.split(".")[0], 10)' 2>/dev/null || echo 0)"
    if [ "$NODE_MAJOR" -ge 18 ] 2>/dev/null; then
      RUNTIME_BIN="$NODE_BIN"
      RUNTIME_DESC="Node $("$NODE_BIN" -v 2>/dev/null || echo '>=18')"
      return 0
    fi
  fi

  if command -v bun >/dev/null 2>&1; then
    RUNTIME_BIN="$(command -v bun)"
    RUNTIME_DESC="Bun $("$RUNTIME_BIN" -v 2>/dev/null || echo '')"
    return 0
  fi

  if [ -x "$HOME/.bun/bin/bun" ]; then
    RUNTIME_BIN="$HOME/.bun/bin/bun"
    RUNTIME_DESC="Bun $("$RUNTIME_BIN" -v 2>/dev/null || echo '')"
    return 0
  fi

  return 1
}

fetch_to_file() {
  URL="$1"
  OUT="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 "$URL" -o "$OUT"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$OUT" "$URL"
  else
    die "Neither curl nor wget is installed."
  fi
}

fetch_text() {
  URL="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 -H "Accept: application/vnd.github+json" "$URL"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$URL"
  else
    die "Neither curl nor wget is installed."
  fi
}

verify_sha256() {
  FILE="$1"
  SHA_FILE="$2"
  EXPECTED="$(awk '{print $1}' "$SHA_FILE" | tr '[:upper:]' '[:lower:]')"
  [ -n "$EXPECTED" ] || die "Checksum file is empty."

  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "$FILE" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL="$(shasum -a 256 "$FILE" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
  else
    log "Warning: sha256sum/shasum not found; skipping checksum verification."
    return 0
  fi

  if [ "$ACTUAL" != "$EXPECTED" ]; then
    die "SHA256 mismatch! expected=${EXPECTED} actual=${ACTUAL}"
  fi
  log "SHA256 verified."
}

command -v tar >/dev/null 2>&1 || die "tar is required to install Aura CLI."

if ! detect_runtime; then
  cat >&2 <<'EOF'
[aura-install] Error: Node.js >= 18 or Bun >= 1.2 is required to run Aura CLI.
Install one of them first, then re-run this script:
  - Bun:  curl -fsSL https://bun.sh/install | bash
  - Node: https://nodejs.org/
EOF
  exit 1
fi

log "Detected runtime: ${RUNTIME_DESC} (${RUNTIME_BIN})"

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t aura-install)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

ARCHIVE_PATH="${TMP_DIR}/aura.tar.gz"
SHA_PATH="${TMP_DIR}/aura.tar.gz.sha256"

if [ -n "$LOCAL_ARCHIVE" ]; then
  [ -f "$LOCAL_ARCHIVE" ] || die "AURA_LOCAL_ARCHIVE does not exist: ${LOCAL_ARCHIVE}"
  cp "$LOCAL_ARCHIVE" "$ARCHIVE_PATH"
  if [ -f "${LOCAL_ARCHIVE}.sha256" ]; then
    cp "${LOCAL_ARCHIVE}.sha256" "$SHA_PATH"
    verify_sha256 "$ARCHIVE_PATH" "$SHA_PATH"
  fi
  TAG="local"
else
  if [ "$VERSION" = "latest" ]; then
    log "Resolving latest release from ${REPO}..."
    RELEASE_JSON="$(fetch_text "https://api.github.com/repos/${REPO}/releases/latest")"
    TAG="$(printf '%s' "$RELEASE_JSON" | tr ',' '\n' | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
    [ -n "$TAG" ] || die "Unable to determine latest release tag from GitHub."
  else
    case "$VERSION" in
      v*) TAG="$VERSION" ;;
      *) TAG="v$VERSION" ;;
    esac
  fi

  ARCHIVE_NAME="aura-${TAG}.tar.gz"
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
  log "Downloading ${ARCHIVE_NAME}..."
  fetch_to_file "${BASE_URL}/${ARCHIVE_NAME}" "$ARCHIVE_PATH"
  if fetch_to_file "${BASE_URL}/${ARCHIVE_NAME}.sha256" "$SHA_PATH" 2>/dev/null; then
    verify_sha256 "$ARCHIVE_PATH" "$SHA_PATH"
  else
    log "Warning: checksum asset ${ARCHIVE_NAME}.sha256 not found; continuing."
  fi
fi

STAGE_DIR="${TMP_DIR}/stage"
mkdir -p "$STAGE_DIR"
tar -xzf "$ARCHIVE_PATH" -C "$STAGE_DIR"
[ -f "${STAGE_DIR}/aura.mjs" ] || die "Archive is missing aura.mjs."

mkdir -p "$(dirname "$AURA_HOME")" "$BIN_DIR"
BACKUP_DIR=""
if [ -e "$AURA_HOME" ]; then
  BACKUP_DIR="${AURA_HOME}.bak.$$"
  mv "$AURA_HOME" "$BACKUP_DIR"
fi

if mv "$STAGE_DIR" "$AURA_HOME"; then
  if [ -n "$BACKUP_DIR" ]; then
    rm -rf "$BACKUP_DIR"
  fi
else
  if [ -n "$BACKUP_DIR" ] && [ -e "$BACKUP_DIR" ] && [ ! -e "$AURA_HOME" ]; then
    mv "$BACKUP_DIR" "$AURA_HOME"
  fi
  die "Failed to move extracted files to ${AURA_HOME}."
fi

chmod +x "${AURA_HOME}/aura.mjs"

WRAPPER_PATH="${BIN_DIR}/aura"
cat > "$WRAPPER_PATH" <<EOF
#!/bin/sh
set -eu
export AURA_HOME="\${AURA_HOME:-${AURA_HOME}}"
ENTRY="\${AURA_HOME}/aura.mjs"
if [ ! -f "\$ENTRY" ]; then
  echo "Aura CLI entrypoint not found: \$ENTRY" >&2
  exit 1
fi
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="\$(node -p 'parseInt(process.versions.node.split(".")[0], 10)' 2>/dev/null || echo 0)"
  if [ "\$NODE_MAJOR" -ge 22 ] 2>/dev/null; then
    exec node --disable-warning=ExperimentalWarning "\$ENTRY" "\$@"
  elif [ "\$NODE_MAJOR" -ge 18 ] 2>/dev/null; then
    exec node "\$ENTRY" "\$@"
  fi
fi
if command -v bun >/dev/null 2>&1; then
  exec bun "\$ENTRY" "\$@"
fi
if [ -x "\$HOME/.bun/bin/bun" ]; then
  exec "\$HOME/.bun/bin/bun" "\$ENTRY" "\$@"
fi
if [ -x "${RUNTIME_BIN}" ]; then
  exec "${RUNTIME_BIN}" "\$ENTRY" "\$@"
fi
echo "Aura CLI requires Node.js >= 18 or Bun >= 1.2." >&2
exit 1
EOF
chmod +x "$WRAPPER_PATH"

log "Installed Aura (${TAG}) -> ${AURA_HOME}"
log "CLI wrapper -> ${WRAPPER_PATH}"

if [ -n "$POST_PLUGIN" ]; then
  log "Installing plugin(s): ${POST_PLUGIN}..."
  "$WRAPPER_PATH" plugin install "$POST_PLUGIN"
fi

if [ -n "$POST_SERVICE" ]; then
  log "Installing OS service: ${POST_SERVICE}..."
  "$WRAPPER_PATH" service install "$POST_SERVICE"
fi

case ":${PATH:-}:" in
  *":${BIN_DIR}:"*)
    ;;
  *)
    SHELL_NAME="$(basename "${SHELL:-sh}")"
    RC_HINT="~/.profile"
    if [ "$SHELL_NAME" = "zsh" ]; then
      RC_HINT="~/.zshrc"
    elif [ "$SHELL_NAME" = "bash" ]; then
      RC_HINT="~/.bashrc"
    fi
    printf '\nNote: %s is not in your PATH. Add this line to %s:\n' "$BIN_DIR" "$RC_HINT"
    printf '  export PATH="%s:$PATH"\n' "$BIN_DIR"
    ;;
esac

cat <<'EOF'

Quick start:
  aura                        # Start local telemetry console in background
  aura open                   # Open Web UI in browser
  aura hub init               # Initialize self-hosted multi-device Hub
  aura agent init --url ... --token ...
  aura service install local  # Register auto-start background service
  aura plugin install all     # Install Antigravity & Claude Code plugins
  aura doctor                 # Verify environment & status
EOF

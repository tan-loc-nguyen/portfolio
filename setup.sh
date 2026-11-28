#!/usr/bin/env sh
# Checks Node and git, offers to install a missing Node, then runs `npm run setup`. --check-only: report only.
set -u
cd "$(dirname "$0")" || exit 1

check_only=false
case "${1-}" in
  '') ;;
  --check-only) check_only=true ;;
  *) echo 'usage: ./setup.sh [--check-only]' >&2; exit 2 ;;
esac

node_link='https://nodejs.org/en/download'
ready=true

has() { command -v "$1" >/dev/null 2>&1; }

# only a typed y is a yes; without a terminal the answer is no
confirm() {
  [ "$check_only" = false ] && [ -t 0 ] || return 1
  printf 'Run "%s" now? [y/N] ' "$1"
  read -r answer && [ "$answer" = y ]
}

offer_node() {
  case "$(uname -s)" in
    Darwin)
      if has brew; then
        echo '  Install it with: brew install node'
        if confirm 'brew install node'; then brew install node; else echo '  Nothing was installed.'; fi
      else
        echo "  Install it from $node_link"
      fi ;;
    Linux)
      echo "  Install Node 26 from your distro's packages if they have it, or from NodeSource:"
      echo '  https://github.com/nodesource/distributions' ;;
    *) echo "  Install it from $node_link" ;;
  esac
}

if ! has node; then
  echo 'missing: node (26 or newer)'
  offer_node
fi
if has node; then
  if ! version=$(node --version) || [ -z "$version" ]; then
    echo "broken: node is installed but does not run. See why with 'node --version', or reinstall it from $node_link"
    ready=false
  elif major=${version#v} && [ "${major%%.*}" -ge 26 ] 2>/dev/null; then
    echo "ok: node $version"
  else
    echo "too old: node $version, 26 or newer is needed. Upgrade it the way you installed it, or from $node_link"
    ready=false
  fi
else
  ready=false
fi

if ! has git; then
  echo 'missing: git. Install it from https://git-scm.com/downloads'
  ready=false
elif git --version >/dev/null 2>&1; then
  echo 'ok: git'
else
  echo "broken: git is installed but does not run. See why with 'git --version', or reinstall it from https://git-scm.com/downloads"
  # the macOS git stub fails until the developer tools are installed
  [ "$(uname -s)" = Darwin ] && echo '  On a Mac, "xcode-select --install" installs them.'
  ready=false
fi

# some distro packages ship Node without npm
for tool in npm npx; do
  if ! has "$tool"; then
    echo "missing: $tool. It comes with Node: $node_link"
    ready=false
  fi
done

if [ "$ready" = false ]; then
  echo 'Fix the items above (open a new terminal after installing), then run ./setup.sh again.'
  exit 1
fi
if [ "$check_only" = true ]; then
  echo 'Checks passed. Nothing was installed or started.'
  exit 0
fi
exec npm run setup

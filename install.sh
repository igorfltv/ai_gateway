#!/bin/sh
set -eu

desktop=false
if [ "${1-}" = '--desktop' ]; then
    desktop=true
    shift
fi
plugin=${1-'@company/opencode-gateway@^1'}
gateway_url=${2:-'https://ai.company.example'}

if ! command -v npm >/dev/null 2>&1; then
    echo 'Node.js with npm is required. Install it and run this script again.' >&2
    exit 1
fi

npm install -g @opencode/cli

# Use the CLI just installed, even if another opencode is earlier in PATH.
npm_prefix=$(npm prefix -g)
opencode="$npm_prefix/bin/opencode"
if [ -n "$plugin" ]; then
    "$opencode" plugin add "$plugin"
fi
if [ "$desktop" = true ]; then
    registration=$(node -p 'JSON.stringify({url: process.argv[1]})' "$gateway_url")
    "$opencode" api post /api/experimental/integration/wellknown --data "$registration"
    printf 'Gateway registered. Open /connect in OpenCode Desktop and select %s.\n' "$gateway_url"
    exit 0
fi
exec "$opencode" auth login "$gateway_url"

#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
if ! "$here/node/bin/node" --version >/dev/null 2>&1; then
  echo "This bundle does not run on this computer ($(uname -s) $(uname -m)). Handler needs macOS, or Linux with glibc 2.28 or newer, and the bundle for this processor." >&2
  exit 1
fi
exec "$here/node/bin/node" "$here/app/dist/cli.js" server install "$@"

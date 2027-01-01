#!/bin/sh
set -e
"$HERDR_BIN_PATH" pane list > "$HERDR_PLUGIN_STATE_DIR/by-path.json"
herdr workspace list > "$HERDR_PLUGIN_STATE_DIR/by-name.json"
command -v herdr

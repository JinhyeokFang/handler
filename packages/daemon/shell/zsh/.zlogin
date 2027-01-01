ZDOTDIR="$HANDLER_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zlogin" ]] && source "$ZDOTDIR/.zlogin"
export HANDLER_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$HANDLER_ZDOTDIR"
if [[ -n "$HANDLER_SHELL_BIN" ]]; then
  [[ -n "$HERDR_BIN_PATH" ]] && path=("${HERDR_BIN_PATH:h}" ${path:#${HERDR_BIN_PATH:h}})
  path=("$HANDLER_SHELL_BIN" ${path:#$HANDLER_SHELL_BIN})
  export PATH
fi

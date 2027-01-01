ZDOTDIR="$HANDLER_USER_ZDOTDIR"
[[ "$HISTFILE" == "$HANDLER_ZDOTDIR/.zsh_history" ]] && HISTFILE="$ZDOTDIR/.zsh_history"
[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"
export HANDLER_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$HANDLER_ZDOTDIR"
if [[ -n "$HANDLER_SHELL_BIN" ]]; then
  [[ -n "$HERDR_BIN_PATH" ]] && path=("${HERDR_BIN_PATH:h}" ${path:#${HERDR_BIN_PATH:h}})
  path=("$HANDLER_SHELL_BIN" ${path:#$HANDLER_SHELL_BIN})
  export PATH
fi
if [[ -n "$HANDLER_RUN_FILE" ]]; then
  _handler_run_begin() { print -rN -- "$PWD" "$1" >| "$HANDLER_RUN_FILE" }
  _handler_run_end() {
    local code=$?
    [[ -n "$_handler_run_open" ]] && print -rn -- "$code" >> "$HANDLER_RUN_FILE"
    _handler_run_open=
  }
  _handler_run_mark() { _handler_run_open=1 }
  preexec_functions+=(_handler_run_begin _handler_run_mark)
  precmd_functions=(_handler_run_end $precmd_functions)
fi

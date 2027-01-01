#!/usr/bin/env bash
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
say() { python3 -I "$here/say.py" "$@"; }
where=${1:-right}
label=${2:-$(say clone.label)}

pane="${HANDLER_PANE_ID:-}"
workspace="${HANDLER_WORKSPACE_ID:-}"
[ -n "$pane" ] || { say clone.outside; exit 1; }
sid=${CLAUDE_CODE_SESSION_ID:-}
[ -n "$sid" ] || sid=$(handler pane get "$pane" | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["result"]["pane"].get("agent_session",{}).get("value",""))')
[ -n "$sid" ] || { say clone.no_session; exit 1; }

cwd=""
[ -n "${CLAUDE_PID:-}" ] && cwd=$(readlink "/proc/$CLAUDE_PID/cwd" || lsof -a -p "$CLAUDE_PID" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | tail -1)
[ -n "$cwd" ] || cwd=$(handler pane get "$pane" | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["result"]["pane"]["cwd"])')

case "$where" in
  right|down) new=$(handler pane split "$pane" --direction "$where" --cwd "$cwd" --no-focus | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["result"]["pane"]["pane_id"])') ;;
  tab)
    tab=$(handler tab create --workspace "$workspace" --cwd "$cwd" --label "$label" --no-focus | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["result"]["tab"]["tab_id"])')
    new=$(handler pane list | python3 -I -c 'import json,sys;print(next((p["pane_id"] for p in json.load(sys.stdin)["result"]["panes"] if p["tab_id"]==sys.argv[1]),""))' "$tab") ;;
  *) say clone.wrong_place; exit 1 ;;
esac
[ -n "$new" ] || { say clone.no_pane; exit 1; }

handler pane rename "$new" "$label" >/dev/null 2>&1
handler pane run "$new" "claude --resume $sid --fork-session" >/dev/null

for i in {1..20}; do
  sleep 1
  got=$(handler pane get "$new" 2>/dev/null | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["result"]["pane"].get("agent_session",{}).get("value",""))' 2>/dev/null)
  if [ -n "$got" ] && [ "$got" != "$sid" ]; then
    say clone.done pane="$new" label="$label" from="$sid" to="$got" cwd="$cwd"
    exit 0
  fi
done
say clone.unsure pane="$new" session="$sid"

import os, pathlib, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sidelib import VIEW, call, ensure_view, handler, history, note, open_side_view, say, side_pane, snapshot, view_of


def main():
    cmd = sys.argv[1]
    snap = snapshot()
    tab = os.environ.get("HANDLER_TAB_ID") or snap.get("focused_tab_id")
    if not tab:
        return
    side = side_pane(snap, tab)
    if cmd == "toggle":
        if view_of(side) == VIEW:
            call("side.close", tab_id=tab)
            return
        me = os.environ.get("HANDLER_PANE_ID") or snap.get("focused_pane_id")
        if not open_side_view(me, tab):
            note(say("side.not_created"))
        return
    if not side:
        note(say("side.none_in_tab"), say("side.how_to_open"))
        return
    if cmd == "zoom":
        handler("pane", "zoom", side["pane_id"])
        return
    if cmd in ("prev", "next"):
        ensure_view(side["pane_id"], tab)
        pathlib.Path(history(tab), "nav").write_text(f"{cmd} {time.time_ns()}\n")


main()

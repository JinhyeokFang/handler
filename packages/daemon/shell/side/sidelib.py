import functools, json, os, socket, subprocess

HANDLER = os.environ.get("HANDLER_BIN_PATH") or "handler"
CONFIG = os.environ.get("HANDLER_CONFIG_DIR") or os.path.expanduser("~/.config/handler")
VIEW = ("handler.side", "side")


def handler(*args, timeout=10):
    r = subprocess.run([HANDLER, *args], capture_output=True, text=True, timeout=timeout)
    try:
        return json.loads(r.stdout).get("result", {})
    except ValueError:
        return {}


def call(method, **params):
    path = os.environ.get("HANDLER_SOCKET_PATH") or os.path.expanduser("~/.config/handler/handler.sock")
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(15)
    s.connect(path)
    s.sendall((json.dumps({"id": f"handler.side:{method}", "method": method, "params": params}) + "\n").encode())
    buf = b""
    while b"\n" not in buf:
        chunk = s.recv(65536)
        if not chunk:
            break
        buf += chunk
    s.close()
    return json.loads(buf.split(b"\n", 1)[0] or b"{}")


def messages(name):
    try:
        with open(os.path.join(os.path.dirname(os.path.realpath(__file__)), "locales", name + ".json"), encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        return {}


@functools.lru_cache(maxsize=None)
def catalog():
    chosen = os.environ.get("HANDLER_LANGUAGE", "en")
    try:
        chosen = call("server.config")["result"]["language"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {**messages("en"), **messages(chosen)}


def say(key, **values):
    text = catalog()[key]
    for name, value in values.items():
        text = text.replace("{" + name + "}", str(value))
    return text


def agent_target(snap, me, tab):
    panes = [p for p in snap.get("panes", []) if p.get("tab_id") == tab and p.get("kind") == "agent"]
    if not panes:
        return None
    by_id = {p["pane_id"]: p for p in panes}
    if me in by_id:
        return me
    layout = next((l for l in snap.get("layouts", []) if l.get("tab_id") == tab), {})
    if layout.get("focused_pane_id") in by_id:
        return layout["focused_pane_id"]
    order = [x["pane_id"] for x in layout.get("panes", [])]
    panes.sort(key=lambda p: order.index(p["pane_id"]) if p["pane_id"] in order else len(order))
    return panes[0]["pane_id"]


def note(title, body=""):
    subprocess.run([HANDLER, "notification", "show", title, "--body", body], capture_output=True)


def snapshot():
    return handler("api", "snapshot").get("snapshot", {})


@functools.lru_cache(maxsize=None)
def root():
    try:
        folder = call("server.config")["result"]["config"]["folders"]["screenshots"]
    except (OSError, ValueError, KeyError, TypeError):
        folder = ""
    if folder:
        side = os.path.join(os.path.expanduser(folder), "side")
        old = os.path.join(side, "history-handle")
        return old if os.path.isdir(old) else os.path.join(side, "history-handler")
    return os.path.join(CONFIG, "plugins", "config", "handler.side", "history")


def history(tab):
    return os.path.join(root(), tab.replace(":", "-"))


def side_pane(snap, tab):
    return next((p for p in snap.get("panes", []) if p.get("tab_id") == tab and view_of(p) == VIEW), None)


def view_of(pane):
    plugin = (pane or {}).get("plugin") or {}
    return plugin.get("plugin_id"), plugin.get("entrypoint_id")


def open_side(me, tab, **params):
    target = {"tab_id": tab} if tab else {"pane_id": me}
    return call("side.open", **target, **params).get("result", {}).get("pane_id")


def open_side_view(me, tab):
    os.makedirs(os.path.join(history(tab), "snap"), exist_ok=True)
    return open_side(me, tab)


def ensure_view(me, tab):
    os.makedirs(os.path.join(history(tab), "snap"), exist_ok=True)
    return open_side(me, tab, view="files")


def open_tab(me, tab, view, **params):
    target = {"tab_id": tab} if tab else {"pane_id": me}
    return call("side.tab", **target, view=view, beside=True, **params).get("result", {}).get("pane", {}).get("pane_id")


def files_tab(tab):
    os.makedirs(os.path.join(history(tab), "snap"), exist_ok=True)
    for pane in snapshot().get("panes", []):
        if view_of(pane) == ("handler.side", "view"):
            params = pane["plugin"].get("params") or {}
            if params.get("view") == "files" and params.get("of_tab_id") == tab:
                return pane["pane_id"]
    return open_tab(None, tab, "files")


def open_review(me, tab, src, gate, in_tab=False):
    folder = src if os.path.isdir(src) else os.path.dirname(src)
    review = {"mode": "folder", "root": folder, "target_pane": me, "gate": gate}
    if folder != src:
        review["file"] = os.path.basename(src)
    if in_tab:
        return open_tab(me, tab, "review", review=review, title=os.path.basename(src))
    return open_side(me, tab, view="review", review=review)

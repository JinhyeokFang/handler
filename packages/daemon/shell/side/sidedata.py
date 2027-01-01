import base64, json, mimetypes, os, shutil, subprocess, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sidelib import history, say


def mtime(path):
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def size(path):
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


def load(h):
    items = []
    try:
        with open(os.path.join(h, "index.jsonl"), encoding="utf-8") as f:
            for line in f:
                try:
                    items.append(json.loads(line))
                except ValueError:
                    pass
    except FileNotFoundError:
        pass
    return items


def nav(h):
    try:
        return open(os.path.join(h, "nav"), encoding="utf-8").read().split()
    except OSError:
        return []


def state(h):
    return {"history": h, "items": load(h), "size": size(os.path.join(h, "index.jsonl")),
            "redraw": mtime(os.path.join(h, "redraw")), "nav": nav(h)}


def wait(h, known_size, known_redraw, known_nav, timeout):
    end = time.time() + timeout
    while time.time() < end:
        if size(os.path.join(h, "index.jsonl")) != known_size or mtime(os.path.join(h, "redraw")) != known_redraw or " ".join(nav(h)) != known_nav:
            break
        time.sleep(0.2)
    return state(h)


def read_file(path):
    mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
    with open(path, "rb") as f:
        data = f.read()
    if mime.startswith("image/"):
        return {"mime": mime, "data": base64.b64encode(data).decode()}
    return {"mime": mime, "text": data.decode("utf-8", errors="replace")}


def diff(a, b, left, right):
    d = tempfile.mkdtemp(prefix="side-diff-")
    try:
        shutil.copyfile(a, os.path.join(d, left))
        shutil.copyfile(b, os.path.join(d, right))
        r = subprocess.run(["git", "--no-pager", "diff", "--no-index", "--color=always", "--color-words", "--src-prefix=", "--dst-prefix=", left, right],
                           cwd=d, capture_output=True, text=True)
        return {"text": r.stdout or say("side.no_changes")}
    finally:
        shutil.rmtree(d, ignore_errors=True)


def main():
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "list":
        out = state(history(args[0]))
    elif cmd == "wait":
        out = wait(history(args[0]), int(args[1]), float(args[2]), args[3] if len(args) > 3 else "", float(args[4]) if len(args) > 4 else 25)
    elif cmd == "file":
        out = read_file(args[0])
    elif cmd == "diff":
        out = diff(*args[:4])
    elif cmd == "winsz":
        h = history(args[0])
        os.makedirs(h, exist_ok=True)
        with open(os.path.join(h, "winsz.json"), "w") as f:
            json.dump({"xpix": int(float(args[1])), "ypix": int(float(args[2])) if len(args) > 2 else 0}, f)
        out = {"ok": True}
    else:
        out = {"error": f"unknown command {cmd}"}
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


main()

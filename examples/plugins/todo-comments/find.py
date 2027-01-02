import collections
import json
import os
import re
import subprocess
import sys

LIMIT = 500
MARKS = r"(?<!:)//|#|/\*|--|<!--|\"{3}|'{3}|^\s*[*;%]"

params = json.load(sys.stdin)
settings = json.loads(os.environ["HANDLER_PLUGIN_SETTINGS_JSON"])
words = [word.strip() for word in settings["words"].split(",") if word.strip()]
query = params.get("query", "").lower()


def git(*args):
    return subprocess.run(["git", "-C", params["folder"], *args], capture_output=True, text=True, errors="replace")


top = git("rev-parse", "--show-toplevel")
if top.returncode:
    json.dump({"repository": False, "rows": [], "counts": {}, "total": 0}, sys.stdout)
    sys.exit()

if not words:
    json.dump({"repository": True, "rows": [], "counts": {}, "total": 0}, sys.stdout)
    sys.exit()

root = top.stdout.strip()
comment = re.compile(rf"(?:{MARKS}).*?(?<!\w)({'|'.join(map(re.escape, words))})(?!\w)(.*)")
patterns = [part for word in words for part in ("-e", word)]
found = subprocess.run(["git", "-C", root, "grep", "-nIwFz", "--untracked", *patterns], capture_output=True, text=True, errors="replace")
if found.returncode > 1:
    sys.exit(found.stderr)

rows = []
for entry in found.stdout.splitlines():
    file, line, text = entry.split("\0", 2)
    match = comment.search(text)
    if not match:
        continue
    word, rest = match.groups()
    note = rest.lstrip(":() ").rstrip("*/-> ")
    if query in f"{file} {word} {note}".lower():
        rows.append({"path": os.path.join(root, file), "file": file, "line": int(line), "word": word, "text": note})

counts = collections.Counter(row["word"] for row in rows)
json.dump({"repository": True, "rows": rows[:LIMIT], "counts": counts, "total": len(rows)}, sys.stdout, ensure_ascii=False)

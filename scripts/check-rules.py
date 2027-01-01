import json
import os
import re
import runpy
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {"node_modules", "dist", ".tmp", ".git", "vendor-ref", "out"}
CODE = (".ts", ".mjs", ".js", ".cjs")
SCRIPT = (".py", ".sh")
STYLE = (".css",)
TEXT = CODE + SCRIPT + STYLE + (".md", ".toml", ".json", ".html")

findings = []


def report(rule, path, number, line):
    findings.append((rule, os.path.relpath(path, ROOT), number, line.strip()[:140]))


def files():
    for base, dirs, names in os.walk(ROOT):
        parts = os.path.relpath(base, ROOT).split(os.sep)
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".") and not d.startswith("dist")]
        if base in COPIED:
            dirs[:] = []
            continue
        for name in names:
            if name.endswith(TEXT + (".mmd",)):
                yield os.path.join(base, name)


KILL = re.compile(r"\bpkill\b|\bkillall\b|kill\s+(-\d+\s+)?\$\(\s*pgrep")
REAL_PATHS = re.compile(r"""homedir\(\),\s*["']\.(config["'],\s*["']handler?|claude["'],\s*["']settings\.json|local["'],\s*["']bin)""")
LAUNCHES = re.compile(r"_electron|electron\.launch|ensureDaemon|requestOnce|@handler/shared")
ISOLATED = re.compile(r"""from\s+["']\./(test-env|claude-pane-env)\.mjs["']""")
SELF_GUARD = re.compile(r"""/\.tmp/.*\n(?:.*\n){0,3}.*process\.exit\((2|9)\)""")
OTHER_HOME = re.compile(r"""\benv\.HOME\s*=[^=]|\bHOME:\s*(?!realHome\b|pick\()[A-Za-z_`"']|\benv\[["']HOME["']\]\s*=|["']HOME["']\s*:|\bHOME=(?=["$/]|\w+[,)])""")
WINDOW = re.compile(r"\belectron\.launch\(")
MOCK_KEYCHAIN = re.compile(r"--use-mock-keychain|\bSHOWN\b")
HOME_FILES = {os.path.join("scripts", "own-home.mjs"), os.path.join("scripts", "check-rules.py")}
VERSION = json.load(open(os.path.join(ROOT, "package.json"), encoding="utf-8"))["version"]
ENV_FILE = os.path.join(ROOT, ".env")
ENV = dict(re.findall(r"^(\w+)=(.*)$", open(ENV_FILE, encoding="utf-8").read(), re.M)) if os.path.exists(ENV_FILE) else {}
EXTRA = os.environ.get("HANDLER_EXTRA_PLUGINS") or ENV.get("HANDLER_EXTRA_PLUGINS")
EXTRA_PLUGINS = os.path.join(ROOT, EXTRA) if EXTRA else None
COPIED_FILE = os.path.join(EXTRA_PLUGINS, "copied.txt") if EXTRA_PLUGINS else ""
COPIED = {os.path.join(EXTRA_PLUGINS, name) for name in open(COPIED_FILE, encoding="utf-8").read().split()} if os.path.exists(COPIED_FILE) else set()
BANNED_FILE = os.path.join(EXTRA_PLUGINS, "banned.txt") if EXTRA_PLUGINS else ""
BANNED = re.compile("|".join(open(BANNED_FILE, encoding="utf-8").read().split())) if os.path.exists(BANNED_FILE) else None
OWN_DIRS = tuple(os.path.join(ROOT, name) + os.sep for name in ("packages", "scripts", "hooks")) + ((os.path.join(EXTRA_PLUGINS, ""),) if EXTRA_PLUGINS else ())
NEEDS_LOGIN_FILES = [os.path.join(folder, "needs-login.txt") for folder in (os.path.join(ROOT, "scripts"), EXTRA_PLUGINS) if folder]
NEEDS_LOGIN = {line.split("\t")[0] for name in NEEDS_LOGIN_FILES if os.path.exists(name) for line in open(name, encoding="utf-8").read().splitlines() if line.strip()}

OWN_RULES_FILE = os.path.join(EXTRA_PLUGINS, "own_rules.py") if EXTRA_PLUGINS else ""
OWN_RULES = runpy.run_path(OWN_RULES_FILE) if os.path.exists(OWN_RULES_FILE) else {}
own_rules = OWN_RULES.get("check", lambda path, lines, report: None)


for path in files():
    rel = os.path.relpath(path, ROOT)
    if path.endswith(".mmd"):
        own_rules(path, [], report)
        continue
    try:
        text = open(path, encoding="utf-8").read()
    except (UnicodeDecodeError, OSError):
        continue
    lines = text.split("\n")
    in_scope = path.startswith(OWN_DIRS)
    tests = rel not in HOME_FILES and os.path.basename(path) not in NEEDS_LOGIN and (rel.startswith("scripts" + os.sep) or re.search(r"[/\\](?:test|tests|e2e)[/\\]", rel))
    if in_scope or path.endswith(".md"):
        own_rules(path, lines, report)
    for number, line in enumerate(lines, 1):
        if rel == os.path.join("packages", "shared", "src", "protocol.ts") and line.startswith("export const HANDLER_VERSION") and f'"{VERSION}"' not in line:
            report(f"HANDLER_VERSION differs from {VERSION} in package.json", path, number, line)
        if path.endswith(CODE + SCRIPT) and BANNED and BANNED.search(line):
            report("banned word", path, number, line)
        if in_scope and tests and path.endswith(CODE + SCRIPT) and OTHER_HOME.search(re.sub(r"`[^`]*HOME=[^`]*`", "``", line)):
            report("HOME is changed without ownHome from own-home.mjs, so a keychain window appears", path, number, line)
        if in_scope and WINDOW.search(line) and not MOCK_KEYCHAIN.search(line):
            report("Electron is started without --use-mock-keychain", path, number, line)
        if path.endswith(CODE + SCRIPT) and KILL.search(line) and rel != os.path.join("scripts", "check-rules.py"):
            report("stopped by name (pkill, killall, pgrep)", path, number, line)
    if rel.startswith("scripts" + os.sep) and path.endswith(CODE):
        name = os.path.basename(path)
        if name in ("test-env.mjs", "package-mac.mjs") or name.startswith("make-") or name in NEEDS_LOGIN:
            continue
        if LAUNCHES.search(text) and not ISOLATED.search(text) and not SELF_GUARD.search(text):
            report("test does not use test-env.mjs", path, 1, name)
        for number, line in enumerate(lines, 1):
            if REAL_PATHS.search(line):
                report("test points at the real config folder", path, number, line)

order = {}
for rule, rel, number, line in findings:
    order.setdefault(rule, []).append((rel, number, line))
for rule, items in order.items():
    print(f"■ {rule} — {len(items)}")
    for rel, number, line in items:
        print(f"  {rel}:{number}  {line}")
print(f"\n{len(findings)} problems")
sys.exit(1 if findings else 0)

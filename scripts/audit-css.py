import collections
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "packages", "app")
BUILT = os.path.join(APP, "dist", "renderer.css")

if not os.path.exists(BUILT):
    print("packages/app/dist/renderer.css 가 없습니다 — npm run build 먼저")
    sys.exit(2)

css = open(BUILT, encoding="utf-8").read()
css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
css = re.sub(r"url\([^)]*\)", "", css)
defined = set()
for match in re.finditer(r"\.((?:\\.|[A-Za-z0-9_-])+)", css):
    defined.add(re.sub(r"\\(.)", r"\1", match.group(1)))

TOKEN = re.compile(r"^-?[A-Za-z_][A-Za-z0-9_-]*$")
used = collections.defaultdict(set)


def add(text, where):
    text = re.sub(r"\$\{[^}]*\}", " ", text)
    for token in text.split():
        if TOKEN.match(token):
            used[token].add(where)


PATTERNS = [
    r"""\bel\(\s*["'][a-z0-9]+["']\s*,\s*["']([^"']+)["']""",
    r"""\bel\(\s*["'][a-z0-9]+["']\s*,\s*`([^`]+)`""",
    r"""\bclass:\s*["']([^"']+)["']""",
    r"""\bclass:\s*`([^`]+)`""",
    r"""\bclassName\s*=\s*["']([^"']+)["']""",
    r"""\bclassName\s*=\s*`([^`]+)`""",
    r"""\bclassList\.(?:add|remove|toggle|contains)\(\s*["']([^"']+)["']""",
]
SELECTOR = re.compile(r"""\b(?:querySelector(?:All)?|closest)(?:<[^>]*>)?\(\s*["'`]([^"'`]+)["'`]""")

for path in glob.glob(os.path.join(APP, "src", "**", "*.ts"), recursive=True):
    if path.endswith(".test.ts"):
        continue
    text = open(path, encoding="utf-8").read()
    where = os.path.relpath(path, APP)
    for pattern in PATTERNS:
        for match in re.finditer(pattern, text):
            add(match.group(1), where)
    for match in re.finditer(SELECTOR, text):
        for name in re.findall(r"\.([A-Za-z_][A-Za-z0-9_-]*)", re.sub(r"\$\{[^}]*\}", "", match.group(1))):
            used[name].add(where)

IGNORE = re.compile(r"^(xterm|hljs|language-|cm-|monaco)")
missing = {name: files for name, files in used.items() if name not in defined and not IGNORE.match(name)}
for name, files in sorted(missing.items()):
    print(f"{name:40} {', '.join(sorted(files))}")
print(f"\n빌드된 CSS 에 없는 클래스 {len(missing)}개 / 코드가 쓰는 클래스 {len(used)}개 ({os.path.relpath(BUILT, ROOT)})")
sys.exit(1 if missing else 0)

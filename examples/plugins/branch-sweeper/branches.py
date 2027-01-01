import json
import subprocess
import sys

params = json.load(sys.stdin)


def git(*args):
    done = subprocess.run(["git", "-C", params["folder"], *args], capture_output=True, text=True)
    if done.returncode:
        sys.exit(done.stderr.strip())
    return done.stdout.strip()


def lines(*args):
    return [line for line in git(*args).splitlines() if line]


def main_branch(names):
    remote = subprocess.run(["git", "-C", params["folder"], "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], capture_output=True, text=True)
    if remote.returncode == 0:
        return remote.stdout.strip()
    return next((name for name in ("main", "master", "trunk") if name in names), names[0])


def in_repository():
    return subprocess.run(["git", "-C", params["folder"], "rev-parse", "--git-dir"], capture_output=True).returncode == 0


def branches():
    fields = ["refname:short", "objectname:short", "committerdate:unix", "upstream:track", "worktreepath", "contents:subject"]
    rows = [line.split("\t", len(fields) - 1) for line in lines("for-each-ref", "--sort=committerdate", "refs/heads", "--format=" + "%09".join(f"%({field})" for field in fields))]
    if not rows:
        return "", []
    base = main_branch([row[0] for row in rows])
    merged = set(lines("for-each-ref", f"--merged={base}", "refs/heads", "--format=%(refname:short)"))
    return base, [
        {"name": name, "commit": commit, "at": int(at), "gone": track == "[gone]", "merged": name in merged, "subject": subject}
        for name, commit, at, track, worktree, subject in rows
        if not worktree and name != base.removeprefix("origin/")
    ]


def attempt(commands):
    done = [subprocess.run(["git", "-C", params["folder"], *command], capture_output=True, text=True) for command in commands]
    problems = [each.stderr.strip() for each in done if each.returncode]
    if problems:
        sys.exit("\n".join(problems))


def delete():
    known = {row["name"]: row for row in branches()[1]}
    chosen = [known[name] for name in params["names"] if name in known]
    attempt([["branch", "-D", "--", row["name"]] for row in chosen])
    return [{"name": row["name"], "commit": row["commit"]} for row in chosen]


def restore():
    attempt([["branch", "--", row["name"], row["commit"]] for row in params["branches"]])


if sys.argv[1] == "list" and not in_repository():
    answer = {"repository": False, "base": "", "branches": []}
elif sys.argv[1] == "list":
    base, rows = branches()
    answer = {"repository": True, "base": base, "branches": rows}
else:
    answer = {"delete": delete, "restore": restore}[sys.argv[1]]()
json.dump(answer, sys.stdout, ensure_ascii=False)

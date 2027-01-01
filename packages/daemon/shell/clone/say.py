import json, os, re, subprocess, sys


def language():
    chosen = os.environ.get("HANDLER_LANGUAGE")
    if chosen:
        return chosen
    try:
        listed = subprocess.run(["/usr/bin/defaults", "read", "-g", "AppleLanguages"], capture_output=True, text=True, timeout=2).stdout
    except OSError:
        listed = ""
    found = re.search(r"[A-Za-z]{2,3}", listed)
    return found.group(0) if found else "en"


def messages(name):
    try:
        with open(os.path.join(os.path.dirname(os.path.realpath(__file__)), "locales", name + ".json"), encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        return {}


text = {**messages("en"), **messages(language())}[sys.argv[1]]
for pair in sys.argv[2:]:
    name, value = pair.split("=", 1)
    text = text.replace("{" + name + "}", value)
print(text)

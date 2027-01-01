#!/bin/bash
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "This installs Handler for the current user. It only runs on GitHub Actions."; exit 1; }
export HANDLER_CONFIG_DIR="$RUNNER_TEMP/handler config"
missing=()
for pair in mksquashfs:squashfs-tools xvfb-run:xvfb import:imagemagick xdotool:xdotool dunst:dunst; do command -v "${pair%%:*}" >/dev/null || missing+=("${pair##*:}"); done
[ -z "$(fc-list :lang=ko)" ] && missing+=(fonts-noto-cjk)
echo "to install: ${missing[*]:-nothing}"
if [ ${#missing[@]} -gt 0 ]; then sudo apt-get update -qq; sudo apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null; fi
if [ -n "${RELEASE:-}" ]; then node scripts/package-desktop.mjs; else node scripts/package-desktop.mjs --fast; fi
ls -la dist/*.deb dist/*.AppImage
code=0
look() { timeout 300 xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- sh -c 'dunst >/dev/null 2>&1 & exec node "$@"' sh ".github/checks/$1" "${@:2}" || code=1; }
echo "== deb $(date +%T)"
sudo apt-get install -y -qq --no-install-recommends "./$(ls dist/*.deb)" >/dev/null || { sudo apt-get update -qq; sudo apt-get install -y -qq --no-install-recommends "./$(ls dist/*.deb)" >/dev/null; }
handler --version || code=1
look check-installed.mjs --name linux-deb --app /opt/Handler/handler-start --cli /usr/bin/handler
handler server stop || true
echo "== deb, next version $(date +%T)"
next="$RUNNER_TEMP/next"
dpkg-deb -R "$(ls dist/*.deb)" "$next"
sed -i 's/^Version: .*/&+next/' "$next/DEBIAN/control"
for name in main daemon; do printf '\n;\n' >>"$next/opt/Handler/resources/app/dist/$name.js"; done
dpkg-deb --root-owner-group -Zxz -z0 -b "$next" "$RUNNER_TEMP/handler-next.deb" >/dev/null
export HANDLER_CONFIG_DIR="$RUNNER_TEMP/handler config deb"
look check-update.mjs --name linux-deb --current /opt/Handler --deb "$RUNNER_TEMP/handler-next.deb"
left() { for dir in /proc/[0-9]*; do case "$(sudo readlink "$dir/exe" 2>/dev/null)" in /opt/Handler/*) echo "${dir#/proc/}" ;; esac; done; }
[ -n "$(left)" ] && echo "ok  Handler still runs before the deb is removed" || { echo "FAILED  nothing was running, so removing was not checked"; code=1; }
sudo apt-get remove -y -qq handler >/dev/null
sleep 3
[ -z "$(left)" ] && echo "ok  removing the deb ends Handler" || { echo "FAILED  still running after the deb was removed: $(left | tr '\n' ' ')"; code=1; }
[ ! -e /opt/Handler ] && [ ! -e /usr/bin/handler ] || { echo "FAILED  the deb left files behind"; code=1; }
echo "== AppImage $(date +%T)"
export HANDLER_CONFIG_DIR="$RUNNER_TEMP/handler config 2"
kept="$RUNNER_TEMP/shell files"; mkdir -p "$kept"
for name in .bash_profile .bash_login .profile .bashrc .zshrc; do [ ! -e ~/$name ] || cp ~/$name "$kept/"; done
PATH=/usr/local/bin:/usr/bin:/bin "$(ls dist/*.AppImage)" --install
~/.local/bin/handler --version || code=1
for kind in lc ic; do
  said=$(env -i HOME="$HOME" USER="$USER" TERM=dumb PATH=/usr/local/bin:/usr/bin:/bin bash -$kind 'handler --version' 2>/dev/null | tail -1) || true
  [[ "$said" =~ ^handler\ [0-9] ]] && echo "ok  handler by name in a new shell (bash -$kind)  $said" || { echo "FAILED  handler by name in a new shell (bash -$kind)  $said"; code=1; }
done
look check-installed.mjs --name linux-appimage --app ~/.local/share/handler-app/current/handler-start --cli ~/.local/bin/handler
~/.local/bin/handler server stop || true
look check-update.mjs --name linux-appimage --current ~/.local/share/handler-app/current
tail -20 "$HANDLER_CONFIG_DIR/daemon.log" || true
"$(ls dist/*.AppImage)" --remove
same=1
for name in .bash_profile .bash_login .profile .bashrc .zshrc; do
  if [ -e "$kept/$name" ]; then cmp "$kept/$name" ~/$name || same=; elif [ -e ~/$name ]; then same=; fi
done
[ -n "$same" ] && echo "ok  removing leaves the shell files as they were" || { echo "FAILED  the shell files changed"; code=1; }
[ ! -e ~/.local/share/handler-app ] && [ ! -e ~/.local/bin/handler ] || { echo "FAILED  removing the AppImage left files behind"; code=1; }
exit $code

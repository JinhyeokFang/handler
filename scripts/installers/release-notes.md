## Install

| System | File |
|---|---|
| macOS, Apple silicon | `Handler-{version}-mac-arm64.dmg` |
| macOS, Intel | `Handler-{version}-mac-x64.dmg` |
| Windows, x64 | `Handler-{version}-windows-x64.exe` |
| Windows, Arm | `Handler-{version}-windows-arm64.exe` |
| Linux, x64 | `Handler-{version}-linux-x64.AppImage` or `.deb` |
| Linux, Arm | `Handler-{version}-linux-arm64.AppImage` or `.deb` |
| A Linux server without a screen | `handler-server-{version}-linux-x64.tar.gz` or `-arm64` |

- **macOS**: open the dmg and drag Handler to Applications.
- **Windows**: run the exe. It installs for your account only and doesn't ask for administrator rights. The zip runs from any folder without installing, but it has no `handler` command, no Start menu entry, and no updates from inside the app.
- **Linux, AppImage**: `chmod +x Handler-*.AppImage`, then run it. The first run copies Handler to `~/.local/share/handler-app` and adds it to your app menu. Run it with `--remove` to uninstall. On distributions that block user namespaces, such as Ubuntu 24.04, this copy runs without the Chromium sandbox. Use the deb to keep the sandbox on.
- **Linux, deb**: `sudo apt install ./Handler-{version}-linux-x64.deb`
- **Linux server**: in the folder with the downloaded file, run `tar xzf handler-server-{version}-linux-x64.tar.gz && ./handler-server/install.sh`. It installs without administrator rights, and you run it as `~/.local/bin/handler`.

### The `handler` command

- **Windows and the deb**: works in terminals you open after installing.
- **AppImage**: it is linked in `~/.local/bin` and works in terminals you open afterwards. If that folder isn't in `PATH`, the first run adds it with one line in your shell's startup files, and `--remove` takes the line out.
- **macOS**: link it once: `mkdir -p ~/.local/bin && ln -s /Applications/Handler.app/Contents/Resources/bin/handler ~/.local/bin/handler`. `~/.local/bin` has to be in `PATH` here too.

### Warnings when you open it

These files aren't signed with an Apple or Microsoft certificate, so your system warns you the first time.

- **macOS** says it can't verify Handler. Close the message, open System Settings → Privacy & Security, and choose **Open Anyway**.
- **Windows** shows "Windows protected your PC". Choose **More info**, then **Run anyway**.

Before you do, check that the file matches `SHA256SUMS`: `shasum -a 256 <file>` on macOS and Linux, `Get-FileHash <file>` in PowerShell.

---

## 설치

받을 파일은 위의 표에 있습니다.

- **macOS**: dmg 를 열고 Handler 를 응용 프로그램 폴더로 끌어 놓습니다.
- **Windows**: exe 를 실행합니다. 지금 계정에만 설치되고 관리자 권한을 묻지 않습니다. zip 은 설치하지 않고 아무 폴더에나 풀어서 씁니다. 대신 `handler` 명령과 시작 메뉴 항목이 없고, 앱 안에서 새 판을 받을 수 없습니다.
- **Linux, AppImage**: `chmod +x Handler-*.AppImage` 를 한 뒤 실행합니다. 처음 실행하면 `~/.local/share/handler-app` 에 복사되고 앱 목록에 나옵니다. 지울 때는 `--remove` 를 붙여 실행합니다. Ubuntu 24.04 처럼 사용자 이름공간을 막아 둔 배포판에서는 Chromium 샌드박스 없이 돕니다. 샌드박스를 켜 두려면 deb 를 씁니다.
- **Linux, deb**: `sudo apt install ./Handler-{version}-linux-x64.deb`
- **Linux 서버**: 받은 파일이 있는 폴더에서 `tar xzf handler-server-{version}-linux-x64.tar.gz && ./handler-server/install.sh` 를 실행합니다. 관리자 권한 없이 설치되고, `~/.local/bin/handler` 로 부릅니다.

### `handler` 명령

- **Windows, deb**: 설치한 뒤 새로 연 터미널부터 됩니다.
- **AppImage**: `~/.local/bin` 에 링크가 생기고, 새로 연 터미널부터 됩니다. 이 폴더가 `PATH` 에 없으면 처음 실행할 때 셸 시작 파일에 한 줄을 더하고, `--remove` 로 지울 때 도로 뺍니다.
- **macOS**: 한 번 이어 줍니다. `mkdir -p ~/.local/bin && ln -s /Applications/Handler.app/Contents/Resources/bin/handler ~/.local/bin/handler` 를 실행합니다. 여기서도 `~/.local/bin` 이 `PATH` 에 있어야 합니다.

### 처음 열 때 나오는 경고

Apple 과 Microsoft 의 인증서로 서명하지 않아 처음 열 때 경고가 나옵니다.

- **macOS**: 확인할 수 없는 앱이라는 창이 뜹니다. 창을 닫고 시스템 설정 → 개인정보 보호 및 보안에서 「그래도 열기」를 누릅니다.
- **Windows**: 「Windows의 PC 보호」 창이 뜹니다. 「추가 정보」를 누르고 「실행」을 누릅니다.

열기 전에 받은 파일이 `SHA256SUMS` 와 같은지 확인하세요. macOS 와 Linux 에서는 `shasum -a 256 <파일>`, PowerShell 에서는 `Get-FileHash <파일>` 로 봅니다.

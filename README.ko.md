# Handler

[English](README.md) · 한국어

Handler 는 터미널과 Claude Code 여러 개를 한 창에서 돌리는 앱이다. macOS, Windows, Linux 에서 쓴다. 창을 워크스페이스, 탭, 칸으로 나눠 두고, 어느 대화가 일하는 중이고 어느 대화가 답을 기다리는지 한눈에 본다.

![Claude 대화와 그 옆에 놓인 바뀐 파일](docs/images/window.png)

- **창을 닫아도 계속 돈다.** 칸의 프로그램은 뒤에서 도는 데몬이 맡는다. 앱을 껐다 켜거나 새 판으로 바꿔도 하던 일이 이어진다.
- **Claude 대화를 화면으로 본다.** 답, 승인 요청, 할 일, 바뀐 파일을 앱 화면으로 보고 누른다.
- **답을 기다리는 대화를 모아 준다.** 대시보드, 사이드바, 알림, Dock 이나 작업 표시줄의 표시에 나온다.
- **다른 에이전트도 대화 화면으로 쓴다.** Codex, Gemini, Cursor, Copilot, OpenCode 등 23종을 고를 수 있다. 에이전트는 따로 설치하고 로그인해 둔다. 실제 프로그램으로 시험한 것은 Claude 뿐이고, 나머지는 공개된 규약에 맞춘 가짜 서버로 시험했다.
- **명령으로 다룬다.** 앱에서 하는 일을 `handler` 명령과 소켓 API 로도 할 수 있어 스크립트나 Claude 가 칸을 만들고 말을 보낸다.
- **플러그인으로 넓힌다.** 화면, 명령, 단축키, 설정을 더할 수 있다. herdr 플러그인도 넣을 수 있다.

## herdr 와의 관계

[herdr](https://github.com/herdrdev/herdr) 는 터미널 안에서 도는 에이전트 관리 프로그램이다. Handler 는 herdr 0.9.5 를 바탕으로 한 별개의 프로그램이다. 데몬, 명령, 단축키, 플러그인 구조는 herdr 의 소스를 따라 썼다. herdr 팀이 만들거나 보증하는 것이 아니다.

워크스페이스·탭·칸 구조, 명령, 소켓 API, 설정 파일 형식, 단축키는 herdr 를 따른다. 화면은 터미널 글자가 아니라 앱 창으로 그린다. 두 프로그램은 설정 폴더와 데몬이 따로라 함께 깔아 두어도 된다.

herdr 를 쓰던 컴퓨터에서 Handler 를 처음 켜면 설정, 단축키, 워크스페이스, 에이전트 대화, 플러그인을 골라서 가져올 수 있다. 나중에는 설정의 「화면과 동작」이나 `handler import herdr` 로 한다. herdr 의 파일은 읽기만 한다.

## 필요한 것

| 무엇 | 왜 |
|---|---|
| macOS, Windows 10 이상, Linux | x64 와 arm64 에서 돈다. Linux 는 glibc 2.28 이상이어야 한다. 화면이 없는 서버에서는 창 없이 돌린다([서버에서 돌리기](#서버에서-돌리기)) |
| Node.js 24 이상과 npm | 소스에서 만들 때만 쓴다. 설치한 앱은 Node 없이 돈다 |
| [Claude Code](https://code.claude.com/docs) 의 `claude` 명령 2.1.327 이상 | Claude 칸이 이 명령으로 대화를 연다. API 키나 클라우드 제공자를 먼저 정해 둔다([Claude 로그인](#claude-로그인)) |
| git | 소스를 받고, 바뀐 파일 보기와 worktree 에 쓴다. 없으면 macOS 는 `xcode-select --install`, Windows 는 [Git for Windows](https://git-scm.com/downloads/win), Linux 는 배포판의 패키지로 설치한다 |

`python3` 는 `showside` 명령과 사이드의 보여 준 파일 목록이 쓴다. macOS 에서는 git 과 함께 설치된다. `gh` 는 PR 을 볼 때 쓴다. 둘 다 없어도 앱은 돈다.

## 설치하기

[릴리스](https://github.com/jinhyeokfang/handler/releases)에서 파일을 받는다. 관리자 권한 없이 지금 계정에만 설치된다(deb 제외).

| 운영체제 | 파일 | 설치 |
|---|---|---|
| macOS | `Handler-<판>-mac-arm64.dmg`, Intel 은 `-x64.dmg` | 열어서 Handler 를 응용 프로그램 폴더로 끌어 놓는다 |
| Windows | `Handler-<판>-windows-x64.exe`, Arm 은 `-arm64.exe` | 실행한다. 설치하지 않고 쓰려면 zip 을 아무 폴더에나 푼다. zip 에는 `handler` 명령과 시작 메뉴 항목이 없고, 앱 안에서 새 판을 받을 수 없다 |
| Linux | `Handler-<판>-linux-x64.AppImage`, Arm 은 `-arm64.AppImage` | `chmod +x` 를 한 뒤 실행한다. 처음 실행하면 `~/.local/share/handler-app` 에 복사되고 앱 목록에 나온다 |
| Debian, Ubuntu | `Handler-<판>-linux-x64.deb`, Arm 은 `-arm64.deb` | `sudo apt install ./Handler-<판>-linux-x64.deb` |

Apple 과 Microsoft 의 인증서로 서명하지 않아 처음 열 때 경고가 나온다. 먼저 받은 파일이 릴리스의 `SHA256SUMS` 와 같은지 본다.

- macOS: 경고 창을 닫고 시스템 설정 → 개인정보 보호 및 보안에서 「그래도 열기」를 누른다.
- Windows: 「Windows의 PC 보호」 창에서 「추가 정보」, 「실행」을 차례로 누른다.

`handler` 명령은 Windows 와 deb 에서는 설치한 뒤 새로 연 터미널부터 된다. AppImage 도 `~/.local/bin` 에 링크를 만들어 새로 연 터미널부터 된다. 이 폴더가 `PATH` 에 없으면 셸 시작 파일(`~/.bashrc` 등)에 한 줄을 더하고, `--remove` 로 지울 때 도로 뺀다. macOS 에서는 앱 안에 있으니 한 번 이어 준다. 여기서도 `~/.local/bin` 이 `PATH` 에 있어야 한다: `mkdir -p ~/.local/bin && ln -s /Applications/Handler.app/Contents/Resources/bin/handler ~/.local/bin/handler`

deb 는 새 deb 를 같은 명령으로 설치해 새 판으로 바꾼다. 떠 있는 창과 칸은 새 판으로 이어진다. 지우면 도는 Handler 와 칸의 프로그램도 함께 끝난다.

지울 때는 macOS 는 앱을 휴지통에 넣고, Windows 는 설정의 「설치된 앱」에서 제거한다. AppImage 는 `--remove` 를 붙여 실행하고, deb 는 `sudo apt remove handler` 를 한다. 설정과 대화는 `~/.config/handler` 와 `~/.claude` 에 남는다.

Ubuntu 24.04 처럼 사용자 이름공간을 막아 둔 배포판에서는 AppImage 로 설치한 앱이 Chromium 샌드박스 없이 돈다. 샌드박스를 켜 두려면 deb 로 설치한다.

## 소스에서 만들기

```sh
git clone https://github.com/jinhyeokfang/handler.git
cd handler
npm ci
npm run signing
npm run install:app
```

- `npm run signing` 은 이 맥에서만 쓰는 서명 인증서를 만든다. 한 번만 하면 된다. 건너뛰어도 앱은 돌지만, 새 판을 설치할 때마다 macOS 가 권한을 다시 묻는다.
- `npm run install:app` 은 앱을 묶고, 시험 창을 띄워 화면을 확인한 뒤 `~/Applications/Handler.app` 에 넣고 켠다. 시험 창을 띄우지 않으려면 `bash scripts/install-app.sh --no-smoke` 를 쓴다.
- 새 판으로 바꿀 때는 `git pull` 과 `npm ci` 를 한 뒤 `npm run install:app` 을 다시 돌린다. 떠 있는 창은 닫히지 않고 새 판으로 넘어간다.

`npm run signing` 과 `npm run install:app` 은 macOS 에서만 쓴다. Windows 와 Linux 에서는 `npm ci` 뒤에 `node scripts/package-desktop.mjs` 를 돌리면 `dist` 에 설치 파일이 나온다. Linux 에는 `dpkg-deb` 와 `mksquashfs` 가 있어야 한다.

## 처음 켰을 때

1. 시작 화면에서 언어, 테마, 에이전트 연동을 고르고 「시작하기」를 누른다. 모두 나중에 설정에서 바꿀 수 있다.
2. 셸 하나가 열린다. 왼쪽 사이드바의 「워크스페이스」 옆 +(새 워크스페이스)를 누르고 「Claude에게 작업 맡기기…」를 고르면 일할 폴더를 정해 워크스페이스를 만든다. 이미 있는 워크스페이스의 폴더는 워크스페이스 이름을 오른쪽 클릭해 「워크스페이스 폴더 변경…」으로 바꾼다.
3. `Cmd+T`(Windows 와 Linux 는 `Ctrl+B` 다음 `C`)로 새 탭을 연다. 터미널, Claude, 다른 에이전트 가운데 고른다. 터미널 칸에서 `claude` 를 쳐도 그 칸이 Claude 대화로 바뀐다.
4. Claude 대화를 처음 열면 칸에서 「Agent SDK 받기」를 누른다. 까닭은 [Claude Agent SDK](#claude-agent-sdk) 에 있다.
5. 처음 여는 폴더면 Claude 가 폴더를 믿을지 묻는다.
6. `Cmd+,`(Windows 와 Linux 는 `Ctrl+,`)로 설정을 연다. Claude 설정, 지침, MCP, 단축키, 플러그인을 여기서 고친다.

자주 쓰는 키:

| macOS | Windows, Linux | 하는 일 |
|---|---|---|
| `Cmd+T` | `Ctrl+B` 다음 `C` | 새 탭 |
| `Cmd+Shift+T` | `Ctrl+Shift+T` | 닫은 탭 다시 열기 |
| `Cmd+1`~`9` | `Alt+1`~`9` | 그 순서의 워크스페이스로 이동 |
| `Cmd+0` | `Alt+0` | 대시보드 |
| `Shift` 두 번 | `Shift` 두 번 | 검색 |
| `Cmd+Shift+J` | `Ctrl+Shift+J` | 답을 기다리는 다음 칸으로 이동 |
| `Cmd+C`, `Cmd+V` | 터미널에서 `Ctrl+Shift+C`, `Ctrl+Shift+V` | 복사, 붙여넣기 |
| `Ctrl+B` 다음 `V`, `-` | 같음 | 칸을 옆으로, 아래로 나누기 |
| `Ctrl+B` 다음 `Y` | 같음 | 사이드 열고 닫기 |
| `Ctrl+B` 다음 `?` | 같음 | 단축키 전체 보기 |

Windows 의 터미널에서는 `Ctrl+V` 로도 붙여 넣고, 글을 골라 둔 동안에는 `Ctrl+C` 로 복사한다. 대화와 편집기에서는 `Ctrl+C`, `Ctrl+V`, `Ctrl+Z`, `Ctrl+F`, `Ctrl+Enter` 를 쓴다.

## Claude Agent SDK

Claude 대화는 Anthropic 의 [Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) 로 돈다. 오픈소스가 아니라서 Handler 에는 들어 있지 않다. 처음 쓸 때 정해진 판 하나를 npm 에서 `~/.local/share/handler/claude-agent-sdk` 로 받고, Handler 소스에 적힌 해시와 맞춰 본다. 다르면 쓰지 않는다. 나중에 Handler 가 새 판을 필요로 하면 스스로 받는다.

- SDK 가 없어도 터미널과 다른 에이전트는 된다. Claude 칸에는 까닭과 다시 받는 단추가 나온다.
- 터미널이나 창 없는 서버에서는 `handler claude-sdk install` 로 받는다.
- npm 을 비춰 둔 다른 서버에서 받으려면 그 주소를 `HANDLER_NPM_REGISTRY` 에 적는다.
- 소스에서 직접 만들면 `npm ci` 가 타입 검사용으로 SDK 도 설치하고, 소스에서 바로 켠 앱은 그것을 쓴다.

### Claude 로그인

Handler 에는 Claude 로그인 화면이 없고, Claude 로그인 정보를 읽거나 저장하거나 옮기지 않는다. 로그인은 터미널에서 Anthropic 의 `claude` 명령으로 직접 하고, Handler 는 설치돼 있는 그 명령을 그대로 부른다.

**Claude 대화에는 [Claude Console](https://platform.claude.com/) 의 API 키나 클라우드 제공자**(Amazon Bedrock, Google Cloud 의 Agent Platform, Microsoft Foundry 등)**를 쓴다.** Anthropic 은 Agent SDK 로 만든 제품에 이 방법을 쓰라고 하고, Handler 의 Claude 대화가 Agent SDK 로 돈다. 키는 `~/.claude/settings.json` 에 적으면 된다. 다른 방법은 [Claude Code 의 인증 안내](https://code.claude.com/docs/en/authentication)에 있다.

```json
{ "env": { "ANTHROPIC_API_KEY": "내 키" } }
```

이 대화에 구독 계정(Pro, Max 등)을 쓰려면 먼저 Anthropic 의 [Authentication and credential use](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) 를 읽고, 내가 쓰려는 방법이 허용되는지 확인한다. 이것은 Handler 가 아니라 Anthropic 이 정한다.

터미널 칸에서 `claude` 를 치면 다른 터미널에서처럼 Claude Code 가 그대로 켜진다.

## 서버에서 돌리기

집이나 회사에 늘 켜 두는 컴퓨터에서 창 없이 돌리고, 폰이나 다른 컴퓨터에서 ssh 로 붙어 쓸 수 있다. 네트워크 포트는 열지 않는다. 서버에 ssh 로 들어올 수 있는 사람만 쓴다.

리눅스(x64, arm64, glibc 2.28 이상)와 macOS 에서 돈다. Alpine 처럼 musl 을 쓰는 리눅스에서는 돌지 않는다. Ubuntu(x64)와 Amazon Linux 2023(arm64)에서 시험했다. Handler 는 메모리를 200MB 쯤 쓰고, Claude Code 는 따로 4GB 이상을 권한다.

### 설치

리눅스 서버에서는 [릴리스](https://github.com/jinhyeokfang/handler/releases)에서 `handler-server-<판>-linux-x64.tar.gz`(Arm 은 `-linux-arm64.tar.gz`)를 받는다. 받은 파일이 있는 폴더에서 아래 한 줄을 실행하면 관리자 권한 없이 설치된다. 묶음에는 Node 가 들어 있어 서버에 따로 설치하지 않아도 된다.

```sh
rm -rf handler-server && tar xzf handler-server-<판>-linux-x64.tar.gz && ./handler-server/install.sh
```

macOS 서버이거나 직접 만든 것을 쓰려면 소스가 있는 컴퓨터에서 묶음을 만들어 옮긴다. 만들 때 nodejs.org 에서 서버용 Node 를 받는다.

```sh
npm run package:server -- --target linux-x64
scp dist-server/handler-server-0.1.0-linux-x64.tar.gz server:handler-server.tar.gz
```

만든 파일의 이름은 묶기가 끝날 때 나온다. `--target` 에는 `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` 를 쓸 수 있다. 서버에서는 같은 줄로 설치한다.

```sh
rm -rf handler-server && tar xzf handler-server.tar.gz && ./handler-server/install.sh
```

`~/.local/share/handler/server` 에 놓이고, `~/.local/bin/handler` 로 부른다. 설치가 끝나면 바로 돌고, 푼 폴더는 지워도 된다.

- **리눅스**: systemd 사용자 서비스로 등록한다. 아무도 로그인하지 않아도 컴퓨터가 켜지면 함께 켜진다. systemd 가 없으면 스스로 켜지지 않으므로 `handler server start` 를 시작 스크립트에 넣는다.
- **macOS**: 로그인할 때 켜진다. 로그인 전에 켜지게 하려면 `install.sh --at-boot` 로 설치하고, 화면에 나온 `sudo` 명령 두 줄을 실행한다. macOS 는 로그인 전에 도는 프로그램을 관리자만 등록하게 한다. 두 줄을 실행하기 전까지는 로그인할 때 켜진다.

새 판으로 바꿀 때도 새 묶음을 서버에 두고 같은 줄을 실행한다. `config.toml` 의 `[update]` 에 적은 `releases` 주소에 서버용 묶음을 올려 두었으면 `handler update` 로 받아서 바꾼다. 이 값은 처음에 비어 있다. 어느 쪽이든 돌던 명령과 대화는 끊기지 않는다.

### 서버의 Claude 준비

서버에 [Claude Code](https://code.claude.com/docs) 를 설치하고, 위의 [Claude 로그인](#claude-로그인)대로 API 키나 클라우드 제공자를 정한다. 브라우저가 없는 서버에서 `claude auth login` 으로 로그인할 때는 나온 주소를 폰이나 다른 컴퓨터의 브라우저에서 열고, 받은 코드를 서버 터미널에 붙여 넣는다. 다른 에이전트는 저마다의 로그인 명령을 쓴다.

### 폰에서 붙기

ssh 앱으로 서버에 들어가 `handler` 를 치면 터미널 안에 전체 화면이 뜬다. 좁은 화면에서는 한 칸씩 보인다. 앱을 닫거나 연결이 끊겨도 서버의 일은 계속 돈다.

### 다른 컴퓨터의 창에서 붙기

맥에서 `handler machine add <ssh 주소>` 로 서버를 더하면 서버의 워크스페이스가 맥의 창에 함께 나온다. 서버만 따로 열려면 `handler --remote <ssh 주소>` 를 쓴다. 둘 다 잇는 방법을 마지막으로 바꾼 뒤로는 아직 진짜 ssh 로 확인하지 못했다.

창에서만 받는 플러그인 기능(`windowOnly`)은 서버에서 거절한다. 부른 쪽이 사람이 보는 창인지 서버가 확인할 수 없어서다.

### 백업

세 폴더를 복사해 둔다.

- `~/.config/handler`: 설정, 워크스페이스와 탭, 플러그인
- `~/.local/state/handler`: 플러그인이 쌓은 자료. 메모 등
- `~/.claude/projects`: Claude 대화

로그인 정보는 백업에서 뺀다. `~/.claude/.credentials.json` 은 옮기지 않는다. 플러그인이 `~/.config/handler` 나 `~/.local/state/handler/plugins` 에 로그인 정보를 두는지도 확인한다.

### 지우기

```sh
handler server uninstall
```

프로그램과 자동 시작 등록을 지우고 돌던 세션을 끝낸다. 설정과 대화는 남는다. 설정까지 지우려면 `~/.config/handler` 와 `~/.local/state/handler` 를 지운다. 두 폴더에 로그인 정보가 있을 수 있으니 서버를 넘기기 전에는 꼭 지운다.

## 언어

한국어와 영어로 쓸 수 있고 macOS 의 언어를 따른다. 직접 고르려면 설정의 「화면과 동작」에서 「앱 언어」를 바꾼다. 언어를 더하는 법은 [CONTRIBUTING.ko.md](CONTRIBUTING.ko.md#번역) 에 있다.

## 명령

칸 안에서는 `handler` 를 바로 쓸 수 있다. Windows 와 Linux 에서는 다른 터미널에서도 된다. macOS 의 다른 터미널에서 쓰려면 셸 설정에 다음 줄을 더한다. 내려받아 설치한 앱이면 `$HOME/Applications` 대신 `/Applications` 로 적는다.

```sh
export PATH="$HOME/Applications/Handler.app/Contents/Resources/bin:$PATH"
```

```sh
handler workspace list
handler tab create --help
handler agent list
handler agent prompt --help
handler --help
```

목록이나 만들기 같은 명령의 결과는 한 줄 JSON 이다. Claude 에게 쓰는 법을 알려 줄 때는 `handler --skill` 이 내는 글을 준다.

## 설정

설정 파일은 `~/.config/handler/config.toml` 이다. 없으면 기본값으로 돈다. 쓸 수 있는 값은 `handler --default-config` 로, 고친 파일에 틀린 곳이 있는지는 `handler config check` 로 본다.

대화와 문서에 나온 티켓 번호를 링크로 만들려면 이렇게 적는다. 비워 두면 링크를 만들지 않는다.

```toml
[links]
ticket_pattern = "[A-Z]{2,}-[0-9]+"
ticket_url = "https://example.com/issue/{id}"
```

| 파일 | 내용 |
|---|---|
| `~/.config/handler/config.toml` | 설정 |
| `~/.config/handler/session.json` | 워크스페이스·탭·칸 배치 |
| `~/.config/handler/plugins/`, `plugins.json` | 설치한 플러그인과 목록 |
| `~/.config/handler/daemon.log` | 데몬 기록 |

## 권한

- 새 Claude 칸은 Claude Code 설정에 정해 둔 권한 모드로 열린다. Handler 에서만 다르게 쓰려면 `config.toml` 의 `[session]` 에 `new_agent_permission_mode` 를 적는다.
- 플러그인도 새 Claude 칸의 권한 모드를 정할 수 있다. `config.toml` 에 적은 값이 먼저이고, 플러그인은 `bypassPermissions` 와 `dontAsk` 를 고를 수 없다. 설치하기 전에 플러그인이 정하는 값을 보여 준다.
- 다른 에이전트가 언제 승인을 받을지는 그 에이전트가 정한다. Pi 는 묻지 않고 명령을 실행하고 파일을 고친다. 고를 실행 방식이 없는 에이전트의 칸은 이 사실을 상태 줄에 보인다.
- 앱에는 마이크 권한이 들어 있다. 녹음하는 플러그인이 쓴다. macOS 는 앱에만 마이크를 허용하므로 플러그인이 따로 가질 수 없다. Handler 자신은 마이크를 쓰지 않는다. 녹음을 처음 시작할 때 macOS 가 허용할지 묻는다.

## 플러그인

앱에 딸려 오는 플러그인은 없다. 설치한 것은 설정의 「플러그인」에 나오고, 거기서 켜고 끈다. 만들 때는 `handler plugin new` 로 시작하고 [docs/plugins.ko.md](docs/plugins.ko.md) 를 본다.

herdr 플러그인은 고치지 않고 넣는다. 설치하기 전에 실행할 명령을 모두 보여 주고 묻는다.

```sh
handler plugin install <소유자>/<저장소>
handler plugin link <폴더>
handler plugin list
```

`min_herdr_version` 이 0.9.5 보다 높은 플러그인은 설치되지 않는다. herdr 와 다르게 도는 곳은 [docs/plugins.ko.md](docs/plugins.ko.md#herdr-플러그인) 에 적어 두었다.

플러그인은 내 계정 권한으로 실행된다. 믿을 수 있는 것만 넣는다.

## 고치고 보태기

빌드, 시험, 저장소 규칙, PR 보내는 순서는 [CONTRIBUTING.ko.md](CONTRIBUTING.ko.md) 에 있다. 구조는 [docs/architecture.md](docs/architecture.md), 기능마다 안에서 하는 일은 [docs/internals.md](docs/internals.md) 에 있다. 판마다 바뀐 것은 [CHANGELOG.md](CHANGELOG.md) 에 적는다. [행동 규범](CODE_OF_CONDUCT.md)을 지켜 주고, 보안 문제는 [SECURITY.md](SECURITY.md) 에 적힌 대로 비공개로 알린다.

## 라이선스

Handler 는 [Apache License 2.0](LICENSE) 으로 배포한다. herdr 와 다른 프로젝트에서 가져온 것은 [NOTICE](NOTICE) 에 적었고, 라이선스 글은 `licenses` 폴더에 있다.

| 무엇 | 어디서 | 라이선스 | 판 |
|---|---|---|---|
| `packages/daemon/src/agent` 의 감지 규칙과 연동 스크립트, `hooks/handler-agent-state.sh`, `packages/app/assets/sounds`, `packages/cli/assets` | [herdrdev/herdr](https://github.com/herdrdev/herdr) | Apache-2.0 | 0.9.5, `2ecf19a` |

검토 화면에서 보내는 의견은 [plannotator/herdr-annotate](https://github.com/plannotator/herdr-annotate)(MIT) 의 글 꼴을 따른다. npm 패키지의 라이선스는 앱 안의 `THIRD-PARTY-LICENSES.txt` 에 있다. `node scripts/licenses.mjs <파일>` 이 이 파일을 만든다.

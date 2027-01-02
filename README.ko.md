# Handler

[English](README.md) · 한국어

[![CI](https://github.com/jinhyeokfang/handler/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jinhyeokfang/handler/actions/workflows/ci.yml)
[![최신 릴리스](https://img.shields.io/github/v/release/jinhyeokfang/handler)](https://github.com/jinhyeokfang/handler/releases/latest)
[![라이선스](https://img.shields.io/github/license/jinhyeokfang/handler)](LICENSE)

Handler 는 터미널과 Claude Code 여러 개를 한 창에서 돌리는 앱이다. macOS, Windows, Linux 에서 쓴다. 창을 워크스페이스, 탭, 칸으로 나눠 두고, 어느 대화가 일하는 중이고 어느 대화가 답을 기다리는지 한눈에 본다.

## 내 것으로 바꾸기

**Handler 는 뜯어고치라고 만든 앱이다.** 플러그인으로 어느 부분에든 무언가를 더하고, 거의 모든 부분을 바꾸고, 창 전체를 다른 것으로 만들 수 있다. 아래는 모두 이 저장소에 있는 플러그인이다. 이것들을 만들면서 Handler 는 고치지 않았다. 도트 그림 모험, 3D 세상, 책상 배치, 테마 둘은 Handler 0.2.0 이상에서 된다.

<table>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/pixel-quest"><img src="examples/images/ko/pixel-quest.png" alt="아예 다른 앱"></a><br><b>아예 다른 앱</b><br>Handler 를 도트 그림 모험처럼 바꾸는 테마. 그림, 글자, 소리를 모두 따로 갖췄다.</td>
<td width="50%" valign="top"><a href="examples/plugins/block-world"><img src="examples/images/ko/block-world.png" alt="칸 안의 3D 세상"></a><br><b>칸 안의 3D 세상</b><br>블록을 부수고 쌓으며 걸어 다닌다. 그 안에 살아 있는 터미널이 서 있어 글자를 칠 수 있다.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/desk-layout"><img src="examples/images/ko/desk-layout.png" alt="다르게 생긴 창"></a><br><b>다르게 생긴 창</b><br>사이드바도 탭 줄도 없다. 책상 가운데에 칸 하나가 있고, 나머지는 작게 줄어 그 둘레에 살아 있다.</td>
<td width="50%" valign="top"><a href="examples/plugins/color-lab"><img src="examples/images/ko/color-lab.png" alt="새 화면"></a><br><b>새 화면</b><br>색 하나로 열 단계를 만들고 명암비를 본다. CSS 로 복사한다.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/slides"><img src="examples/images/ko/slides.png" alt="새로운 탭"></a><br><b>새로운 탭</b><br><code>handler slides talk.md</code> 로 마크다운 파일을 발표한다.</td>
<td width="50%" valign="top"><a href="examples/plugins/test-on-save"><img src="examples/images/ko/test-on-save.png" alt="뒤에서 하는 일"></a><br><b>뒤에서 하는 일</b><br>저장할 때마다 시험을 돌린다. 창이 없어도 돌고, 깨지면 창에 보인다.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/todo-comments"><img src="examples/images/ko/todo-comments.png" alt="터미널 옆"></a><br><b>터미널 옆</b><br>저장소의 TODO 와 FIXME 를 모은다. 누르면 그 줄이 열린다.</td>
<td width="50%" valign="top"><a href="examples/plugins/branch-sweeper"><img src="examples/images/ko/branch-sweeper.png" alt="단축키와 팝업"></a><br><b>단축키와 팝업</b><br>합쳐진 git 브랜치를 찾아 한꺼번에 지운다. 되살릴 수도 있다.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/paper"><img src="examples/images/ko/paper.png" alt="종이와 잉크"></a><br><b>종이와 잉크</b><br>밝은 테마. 파일 하나와 그림 하나로 되어 있고 코드는 없다.</td>
<td width="50%" valign="top"><a href="examples/plugins/deep-sea"><img src="examples/images/ko/deep-sea.png" alt="내 색"></a><br><b>내 색</b><br>작은 파일 하나와 물결 그림 하나로 된 테마. 사이드바 아래로 물결이 흐른다. 코드는 없다.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/focus-timer"><img src="examples/images/ko/focus-timer.png" alt="탭 줄"></a><br><b>탭 줄</b><br>50줄쯤으로 만든 집중 타이머.</td>
<td width="50%" valign="top"><a href="examples/plugins/snake"><img src="examples/images/ko/snake.png" alt="터미널 게임"></a><br><b>터미널 게임</b><br>팝업에서 하는 스네이크. ssh 로 들어와도 된다.</td>
</tr>
</table>

플러그인으로 바꿀 수 있는 것은 이렇다.

- **화면.** 새 화면, 대시보드의 덩이, 사이드, 탭, 팝업, 검색 묶음, 메뉴의 줄, 설정을 더한다. 사이드바의 워크스페이스부터 대화 글 하나까지, 이름이 있는 조각은 감싸거나 바꾼다. 승인 창만은 앞뒤에 더할 수만 있고 바꾸지 못한다.
- **창 전체.** 다시 배치하고, 색을 바꾸고, 쓰인 말을 바꾼다. 터미널은 3D 면 위를 비롯해 원하는 곳에 놓는다.
- **일어나는 일.** 글을 보낼 때, 키를 누를 때, 칸을 열 때, 알림이 올 때 끼어들어 바꾸거나 막는다.
- **도는 것.** `handler` 명령을 더하고, 이벤트에 맞춰 움직이고, 창이 없어도 뒤에서 계속 일한다.

화면은 JavaScript 와 CSS 로 쓰고, 명령은 아무 언어로나 쓴다. 컴파일하지 않아도 된다. 파일을 저장하면 0.5초쯤 뒤에 Handler 가 플러그인을 다시 불러온다. 플러그인 때문에 창이 망가지면 단축키 하나로 모두 끈다. 이 단축키, 조각을 바꾸고 다시 배치하고 끼어드는 것, `--kind` 는 0.2.0 에서 생겼다.

```sh
handler plugin new my.idea ~/my-idea --kind screen
handler plugin link ~/my-idea
```

**[5분 만에 첫 플러그인 만들기 →](docs/plugin-guide.ko.md#첫-플러그인)** · [전체 가이드](docs/plugin-guide.ko.md) · [예시 모두](examples/README.ko.md) · [참고서](docs/plugins.ko.md)

## Handler 가 하는 일

![Claude 대화와 그 옆에 놓인 바뀐 파일](docs/images/window.png)

- **창을 닫아도 계속 돈다.** 칸의 프로그램은 뒤에서 도는 데몬이 맡는다. 앱을 껐다 켜거나 새 판으로 바꿔도 하던 일이 이어진다.
- **Claude 대화를 화면으로 본다.** 답, 승인 요청, 할 일, 바뀐 파일을 앱 화면으로 보고 누른다.
- **답을 기다리는 대화를 모아 준다.** 대시보드, 사이드바, 알림, Dock 이나 작업 표시줄의 표시에 나온다.
- **다른 에이전트도 대화 화면으로 쓴다.** Codex, Gemini, Cursor, Copilot, OpenCode 등 23종을 고를 수 있다. 에이전트는 따로 설치하고 로그인해 둔다. 실제 프로그램으로 시험한 것은 Claude 뿐이고, 나머지는 공개된 규약에 맞춘 가짜 서버로 시험했다.
- **명령으로 다룬다.** 앱에서 하는 일을 `handler` 명령과 소켓 API 로도 할 수 있어 스크립트나 Claude 가 칸을 만들고 말을 보낸다.
- **플러그인으로 넓힌다.** 화면, 명령, 단축키, 설정을 더할 수 있다. herdr 플러그인도 넣을 수 있다.

## 차례

- [내 것으로 바꾸기](#내-것으로-바꾸기)
- [Handler 가 하는 일](#handler-가-하는-일)
- [herdr 와의 관계](#herdr-와의-관계)
- [필요한 것](#필요한-것)
- [설치하기](#설치하기)
- [소스에서 만들기](#소스에서-만들기)
- [처음 켰을 때](#처음-켰을-때)
- [다른 에이전트 쓰기](#다른-에이전트-쓰기)
- [Claude Agent SDK](#claude-agent-sdk)
- [서버에서 돌리기](#서버에서-돌리기)
- [언어](#언어)
- [명령](#명령)
- [설정](#설정)
- [권한](#권한)
- [플러그인](#플러그인)
- [문서](#문서)
- [도움받기](#도움받기)
- [고치고 보태기](#고치고-보태기)
- [라이선스](#라이선스)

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

Ubuntu 24.04 처럼 사용자 이름공간을 막아 둔 배포판에서는 AppImage 로 설치한 앱이 Chromium 샌드박스 없이 돈다. 샌드박스를 켜 두려면 deb 로 설치한다.

### 새 판으로 바꾸기

주소를 정하기 전에는 Handler 가 새 판을 찾지 않는다. 이 저장소에서 받으려면 `~/.config/handler/config.toml` 에 아래를 적고 `handler server reload-config` 를 돌린 뒤 메뉴의 「업데이트」를 누른다. 파일에 `[update]` 절이 이미 있으면 그 안에 `releases` 줄만 더한다. 그 뒤로는 여섯 시간마다 스스로 확인한다.

```toml
[update]
releases = "https://api.github.com/repos/jinhyeokfang/handler/releases"
```

새 파일을 내려받아 덮어 설치하고 다시 켜도 된다. deb 는 새 deb 를 같은 명령으로 설치해 새 판으로 바꾼다. 떠 있는 창과 칸은 새 판으로 이어진다.

### 지우기

macOS 는 앱을 휴지통에 넣고, Windows 는 설정의 「설치된 앱」에서 제거한다. AppImage 는 `--remove` 를 붙여 실행하고, deb 는 `sudo apt remove handler` 를 한다. deb 를 지우면 도는 Handler 와 칸의 프로그램도 함께 끝난다. 설정과 대화는 `~/.config/handler` 와 `~/.claude` 에 남는다.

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

1. 시작 화면에서 언어, 쓸 에이전트, 테마, 에이전트 연동을 고르고 「시작하기」를 누른다. 모두 나중에 설정에서 바꿀 수 있다.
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

## 다른 에이전트 쓰기

새 칸과 새 작업을 어느 에이전트로 열지는 시작 화면이나 설정에서 고른다. 워크스페이스마다 다르게 정할 수도 있다. 모두 같은 대화 화면으로 열리고, 그 에이전트에 없는 기능의 단추는 나오지 않는다.

| 기능 | Claude | Codex | Gemini | OpenCode | Cursor | Copilot |
|---|---|---|---|---|---|---|
| 거절하고 말하기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 계획 모드 | 됨 | 됨 | 됨 | 됨 | — | — |
| 질문 창 | 됨 | 됨 | 없음 | 됨 | — | — |
| 모델 고르기 | 됨 | 됨 | 됨 | 됨 | — | — |
| 생각 수준 고르기 | 됨 | 됨 | 없음 | 됨 | — | — |
| 그림 붙이기 | 됨 | 됨 | 됨 | 됨 | — | — |
| MCP 보기와 켜고 끄기 | 됨 | 됨 | 없음 | 없음 | 없음 | 없음 |
| 하위 에이전트 | 됨 | 됨 | 없음 | 됨 | — | — |
| 백그라운드 작업 | 됨 | 됨 | 없음 | 없음 | — | — |
| 이어 열기 | 됨 | 됨 | 됨 | 됨 | — | — |
| 대화 복제 | 됨 | 됨 | 없음 | 됨 | — | — |
| 대화 되돌리기와 고쳐 보내기 | 됨 | 됨 | 없음 | 없음 | 없음 | 없음 |
| 압축 | 됨 | 됨 | 없음 | 됨 | — | — |
| 사용량 한도 보기 | 됨 | 됨 | 없음 | 없음 | 없음 | 없음 |
| 지시 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |

「—」는 공개된 자료로 알 수 없다는 뜻이다. 연결할 때 에이전트가 된다고 알리면 단추가 나온다. **실제 프로그램으로 시험한 것은 Claude 뿐이다.** 나머지는 공개된 규약에 맞춘 가짜 서버로 시험했다. 23종 전체의 표와 근거는 [에이전트마다 할 수 있는 것](docs/agents.ko.md)에 있다.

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

늘 켜 두는 Linux 나 macOS 컴퓨터에서 창 없이 돌릴 수도 있다. 폰이나 다른 컴퓨터에서 ssh 로 붙고, 네트워크 포트는 열지 않는다. 설치, 붙기, 백업, 지우기는 [docs/server.ko.md](docs/server.ko.md) 에 있다.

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

명령 전체는 [docs/cli.md](docs/cli.md)(영어)에 있다. 목록이나 만들기 같은 명령의 결과는 한 줄 JSON 이다. Claude 에게 쓰는 법을 알려 줄 때는 `handler --skill` 이 내는 글을 준다.

## 설정

설정 파일은 `~/.config/handler/config.toml` 이다. 없으면 기본값으로 돈다. 쓸 수 있는 값은 [docs/configuration.md](docs/configuration.md)(영어)나 `handler --default-config` 로, 고친 파일에 틀린 곳이 있는지는 `handler config check` 로 본다.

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
- Codex 는 명령과 수정마다 묻는 방식으로 연다. 그 밖의 에이전트가 언제 승인을 받을지는 그 에이전트가 정한다. Pi 는 묻지 않고 명령을 실행하고 파일을 고친다. 고를 실행 방식이 없는 에이전트의 칸은 이 사실을 상태 줄에 보인다.
- 앱에는 마이크 권한이 들어 있다. 녹음하는 플러그인이 쓴다. macOS 는 앱에만 마이크를 허용하므로 플러그인이 따로 가질 수 없다. Handler 자신은 마이크를 쓰지 않는다. 녹음을 처음 시작할 때 macOS 가 허용할지 묻는다.

## 플러그인

앱에 딸려 오는 플러그인은 없다. 설치한 것은 설정의 「플러그인」에 나오고, 거기서 켜고 끈다. 만들 때는 [플러그인 가이드](docs/plugin-guide.ko.md)를 따라 한다. 키와 함수는 [docs/plugins.ko.md](docs/plugins.ko.md) 에 모두 있다.

herdr 플러그인은 고치지 않고 넣는다. 설치하기 전에 실행할 명령을 모두 보여 주고 묻는다.

```sh
handler plugin install <소유자>/<저장소>
handler plugin link <폴더>
handler plugin list
```

`min_herdr_version` 이 0.9.5 보다 높은 플러그인은 설치되지 않는다. herdr 와 다르게 도는 곳은 [docs/plugins.ko.md](docs/plugins.ko.md#herdr-플러그인) 에 적어 두었다.

플러그인은 내 계정 권한으로 실행된다. 믿을 수 있는 것만 넣는다.

## 문서

| 문서 | 내용 |
|---|---|
| [문제 해결](docs/troubleshooting.ko.md) | 자주 막히는 곳과 기록 파일의 자리 |
| [서버에서 돌리기](docs/server.ko.md) | 창 없이 돌리고 ssh 로 붙기 |
| [명령](docs/cli.md) | `handler` 명령 전체(영어) |
| [설정](docs/configuration.md) | 설정 전체(영어) |
| [플러그인 가이드](docs/plugin-guide.ko.md) | 자리마다 예를 하나씩 따라 하며 플러그인 만들기 |
| [플러그인 예시](examples/README.ko.md) | 그대로 쓰거나 읽거나 고쳐 쓸 온전한 플러그인 |
| [플러그인](docs/plugins.ko.md) | 만들기, 설치, 나누기를 찾아보는 참고서 |
| [구조](docs/architecture.md), [동작](docs/internals.md) | 코드를 고치려는 사람이 볼 것 |

전체 목록은 [docs/README.md](docs/README.md) 에, 판마다 바뀐 것은 [CHANGELOG.md](CHANGELOG.md) 에 있다.

## 도움받기

먼저 [문제 해결](docs/troubleshooting.ko.md)을 본다. 질문, 버그, 제안을 어디에 올리는지는 [SUPPORT.md](SUPPORT.md) 에 있다. 보안 문제는 이슈로 올리지 말고 [SECURITY.md](SECURITY.md) 를 따른다.

## 고치고 보태기

버그 신고, 번역, 문서, 코드 모두 반긴다. 준비, 시험, 저장소 규칙, PR 보내는 순서는 [CONTRIBUTING.ko.md](CONTRIBUTING.ko.md) 에 있고, 처음 참여하는 사람을 위한 절도 있다. [행동 규범](CODE_OF_CONDUCT.md)을 지켜 준다.

## 라이선스

Handler 는 [Apache License 2.0](LICENSE) 으로 배포한다. herdr 와 다른 프로젝트에서 가져온 것은 [NOTICE](NOTICE) 에 적었고, 라이선스 글은 `licenses` 폴더에 있다.

| 무엇 | 어디서 | 라이선스 | 판 |
|---|---|---|---|
| `packages/daemon/src/agent` 의 감지 규칙과 연동 스크립트, `hooks/handler-agent-state.sh`, `packages/app/assets/sounds`, `packages/cli/assets` | [herdrdev/herdr](https://github.com/herdrdev/herdr) | Apache-2.0 | 0.9.5, `2ecf19a` |

검토 화면에서 보내는 의견은 [plannotator/herdr-annotate](https://github.com/plannotator/herdr-annotate)(MIT) 의 글 꼴을 따른다. npm 패키지의 라이선스는 앱 안의 `THIRD-PARTY-LICENSES.txt` 에 있다. `node scripts/licenses.mjs <파일>` 이 이 파일을 만든다.

# Handler 구조

Handler 는 데몬 하나와 거기에 소켓으로 붙는 클라이언트(Electron 창, `handler` CLI)로 이뤄진다. 데몬은 워크스페이스·탭·칸 구성을 들고, 칸마다 셸(pty)이나 Claude 세션을 맡는다. 창을 닫거나 앱을 다시 띄워도 칸의 프로그램은 그대로 돈다.

기능마다 안에서 하는 일과 저장 위치는 [internals.md](internals.md), 플러그인 만드는 법은 [plugins.ko.md](plugins.ko.md) 에 있다.

## 프로세스 구성

| 프로세스 | 실행 파일 | 하는 일 |
|---|---|---|
| 데몬 | 개발: `node packages/daemon/dist/main.js`. 앱: `Contents/Resources/app/dist/daemon.js` 를 앱 안의 `Handler Helper` 로 실행(`ELECTRON_RUN_AS_NODE=1`) | 소켓 두 개를 열고, 구성을 들고, `@xterm/headless` 로 칸 화면을 계속 그려 둔다. `session.json` 에 구성을 저장한다 |
| holder | `packages/daemon/src/holder/main.ts` | 칸의 셸과 claude 프로세스를 직접 띄우고 맡는다. 데몬이 새 판으로 바뀌거나 죽어도 칸의 프로그램이 끊기지 않게 한다 |
| 창 | Electron | 클라이언트 소켓에 붙어 사이드바·탭 줄·칸을 그린다. 터미널 칸은 xterm.js(WebGL 렌더러)로 보인다 |
| CLI | `packages/cli/dist/main.js`(`handler`) | API 소켓에 요청 한 줄을 보내고 응답을 출력한다 |
| 터미널 화면 | `packages/tui`. `handler` 를 인자 없이 쳤는데 SSH 이거나 화면이 없거나 서버 묶음일 때, 또는 `handler --tui` | 창과 같은 클라이언트 소켓에 붙어 워크스페이스·탭·칸과 대화를 글자로 그린다. 창과 함께 붙을 수 있다. 저장한 컴퓨터도 창처럼 한 목록에 섞고, kitty 그래픽을 받는 단말기에는 그림을 그린다 |
| 휴대폰 연결 | `packages/tui/src/phone`. `handler phone on` 이 만든 `herdr-core` 를 herdr 휴대폰 앱이 ssh 로 부를 때 | 표준 입출력으로 herdr-core 의 JSON-RPC 에 답한다. 클라이언트 소켓에 손님(`client.attach` 의 `guest`)으로 붙어 창의 수에 들지 않고, `pane.watch` 로 고른 칸의 화면만 받는다. 터미널이 아닌 칸은 터미널 화면의 `App` 을 칸 하나로 줄여 그린다. 메서드 표는 [phone.ko.md](phone.ko.md) |

창이 새로 붙으면 데몬은 출력 기록을 다시 흘리지 않고 지금 화면을 보낸다. `@xterm/addon-serialize` 로 화면과 스크롤백을 이스케이프 문자열로 만들어 보내므로, 시퀀스 중간이 잘려 화면이 깨지는 일이 없다. `pane.read` 와 에이전트 상태 감지도 같은 화면을 읽는다.

데몬이 없으면 창이 띄운다. `@handler/shared` 의 `ensureDaemon()` 이 `ping` 으로 확인하고, 응답이 없으면 데몬을 분리된 프로세스로 띄워 소켓이 열릴 때까지 기다린다. 데몬을 띄울 Node 는 `nodeRuntime()` 이 고른다. `HANDLER_NODE` 가 있으면 그 경로, Node 에서 부르면 지금 Node, Electron 에서 부르면 앱 안의 Helper 다. CLI 는 데몬을 띄우지 않는다.

## macOS 앱 (Handler.app)

`npm run package` 가 `dist/Handler.app` 을 만든다(`scripts/package-mac.mjs`). 순서는 다음과 같다.

1. `packages/app` 을 esbuild 로 묶는다(창 메인·preload·화면).
2. 데몬(`packages/daemon/src/main.ts`)과 CLI(`packages/cli/src/main.ts`)를 esbuild 로 파일 하나씩(`dist/daemon.js`, `dist/cli.js`)으로 묶는다. 묶을 수 없는 node-pty 는 `node_modules` 째 넣는다. `@anthropic-ai/claude-agent-sdk` 는 오픈소스가 아니라서 넣지 않고, 데몬이 npm 에서 받아 쓴다(`agent/claude-sdk.ts`). 나눠 주지 않고 혼자 쓸 앱에는 `HANDLER_BUNDLE_CLAUDE_SDK=1` 로 넣을 수 있다. node-pty 는 macOS 사전 빌드만 남기고 `spawn-helper` 에 실행 권한을 준다.
3. `@electron/packager` 로 Electron 을 감싼다. 이름과 실행 파일은 `Handler`, 번들 ID 는 `local.handler.app`, 분류 개발 도구, 아이콘 `packages/app/assets/icon.icns`, asar 를 쓰지 않는다(node-pty 의 `.node`·`spawn-helper` 를 asar 안에서 실행할 수 없음).
4. `Contents/Resources/bin/handler` 에 CLI 실행 스크립트를 넣는다. 스크립트는 자기 위치에서 앱을 찾아 `Handler Helper` 를 `ELECTRON_RUN_AS_NODE=1` 로 돌려 `dist/cli.js` 를 실행하고, `HANDLER_BIN_PATH` 를 자기 경로로 둔다.
5. 환경 변수나 저장소 맨 위의 `.env` 에 `HANDLER_EXTRA_PLUGINS=<폴더>` 를 적으면 그 폴더의 `build.mjs <넣을 폴더>` 를 실행해 내 플러그인을 `Contents/Resources/plugins` 에 넣는다. 그 폴더에 `bin/` 이 있으면 안의 명령을 `Contents/Resources/bin` 에 더하고, `before-install.sh` 가 있으면 `npm run install:app` 이 앱을 바꾸기 전에 실행한다. 데몬이 시작할 때 설정 폴더로 옮겨 설치한다. 적지 않으면 플러그인 없이 묶는다.
6. 「Handler Local Signing」 인증서로 앱과 안의 Helper·프레임워크를 서명한다(`scripts/signing.mjs`). 식별 조건이 번들 ID 와 인증서로 정해져 판이 바뀌어도 같다. 인증서가 없는 맥에서는 임시(ad-hoc) 서명하고 그렇다고 알린다. 임시 서명은 판마다 식별 조건이 바뀌어 macOS 가 권한을 다시 묻는다. Apple 개발자 서명·공증은 하지 않는다.

인증서는 `npm run signing` 이 한 번 만든다(`scripts/make-signing-cert.mjs`, 10년). `~/Library/Keychains/handler-signing.keychain-db` 에 들어 있고, 그 키체인의 비밀번호는 로그인 키체인의 「Handler Local Signing」 항목이다. 이미 있으면 다시 만들지 않는다. 둘 중 하나라도 지우고 새로 만들면 받아 둔 권한이 모두 풀린다. 키체인 검색 목록과 신뢰 설정은 바꾸지 않으므로 `security find-identity -v` 에는 나오지 않는다.

데몬을 Electron 의 `utilityProcess` 로 띄우지 않는 이유는 앱이 끝나면 함께 끝나기 때문이다. Node 를 앱에 따로 넣지 않는 이유는 앱이 100MB 쯤 커지고 Node 를 따로 갱신해야 하기 때문이다.

## 윈도와 리눅스의 앱

`node scripts/package-desktop.mjs --platform <linux|win32> --arch <x64|arm64>` 이 `dist` 에 설치 파일을 만든다. 묶는 앞부분(`scripts/installers/stage.mjs`)은 macOS 와 함께 쓴다. Electron 의 퓨즈에서 `NODE_OPTIONS` 와 `--inspect` 를 끈다. 두 가지가 켜져 있으면 다른 프로그램이 데몬에게 창으로 확인받은 앱 안에서 제 코드를 돌려, 창에서만 되는 메서드를 부를 수 있다. macOS 는 창을 확인하는 방법이 달라 끄지 않는다.

| 파일 | 깔리는 자리 |
|---|---|
| 윈도 `exe`(NSIS) | `%LOCALAPPDATA%\Programs\Handler` |
| 윈도 `zip` | 푼 자리에서 그대로 돈다. 명령, 시작 메뉴, 새 판 받기는 없다 |
| 리눅스 `AppImage` | `~/.local/share/handler-app`. 실행하면 여기에 복사하고 이쪽을 켠다. AppImage 는 끝나면 제 파일 시스템을 거두는데, 데몬은 창보다 오래 살아야 하기 때문이다 |
| 리눅스 `deb` | `/opt/Handler`, `/usr/bin/handler` |

- `exe` 와 AppImage 로 깐 것은 판마다 `versions/<판>-<해시>` 에 두고, `current` 가 지금 판을 가리킨다. 윈도에서는 도는 파일을 바꿀 수 없어서다. `current` 는 윈도에서 정션, 리눅스에서 심볼릭 링크다. 명령, 바로가기, `HANDLER_BIN_PATH` 는 모두 `current` 를 거친다.
- 깔기와 지우기는 `packages/app/src/main/setup.ts` 가 한다. 설치 프로그램, AppImage, 앱의 새 판 받기가 모두 이것을 부른다. 바로 앞 판 하나는 남긴다. 그보다 오래된 판은 도는 프로그램이 없을 때 지운다.
- 새 판을 깔면 `current` 를 바꾼 뒤 `handler update --handoff` 로 떠 있는 창과 데몬을 넘긴다. 넘기지 못하면 `current` 를 되돌린다. 칸의 프로그램은 옛 판의 holder 가 계속 맡는다.
- 윈도에서 사용자 `PATH` 에 넣는 것은 `handler.exe` 만 든 `resources\command` 다. `resources\bin` 에는 칸에서 쓰는 `claude.cmd` 도 있어, 넣으면 다른 터미널의 `claude` 까지 Handler 의 것이 된다. `claude.cmd` 는 진짜 `claude` 를 찾을 때 자기와 같은 파일이 있는 폴더를 건너뛴다.
- deb 의 설치 스크립트(`scripts/installers/linux.mjs`)는 새 판을 깐 뒤 도는 데몬마다 그 사용자로 `handler update --handoff` 를 부르고, 지우기 전에는 `handler server stop` 을 부른 다음 남은 프로세스를 끈다.
- 리눅스의 메뉴는 GTK 가 그린다. 정해 둔 GTK 테마가 없으면 `handler-start` 가 어두운 테마를 준다. 이 값은 데몬과 칸의 셸에 넘기지 않는다.
- 제목 줄은 앱이 그린다(`renderer/title-bar.ts`). 메뉴는 그 안에 나오고, 창 단추는 Electron 의 `titleBarOverlay` 다.
- 창, 메뉴, 배지, 트레이, 소리, 마이크처럼 운영체제마다 다른 것은 `main/desktop.ts` 가 고른다.
- 키는 `renderer/command-keys.ts` 가 한 번 바꿔 읽는다. 화면 코드는 세 운영체제에서 모두 `metaKey` 를 보면 된다. 화면 글의 `⌘S` 같은 표시는 `packages/shared/src/os-text.ts` 가 `Ctrl+S` 로 바꾼다. 번역 파일에서 키 이름 뒤에 `@windows`, `@linux`, `@other` 를 붙이면 그 운영체제에서만 쓰는 글이 된다.
- `handler-start` 는 리눅스에서 앱을 켜는 스크립트다. deb 는 `chrome-sandbox` 에 setuid 를 준다. AppImage 로 깐 것은 사용자 이름공간을 쓸 수 있으면 샌드박스를 켜고, 막혀 있으면 `--no-sandbox` 로 켠다.

## 릴리스

`v<판>` 태그를 올리면 `.github/workflows/release.yml` 이 윈도와 리눅스 파일을 만들고, 깔고 켜고 지워 본 뒤 초안 릴리스에 올린다. 태그와 `package.json` 의 판이 다르면 멈춘다. macOS 파일은 맥에서 `.env` 가 없는 깨끗한 폴더로 만들어 같은 초안에 더한다.

```sh
node scripts/installers/mac.mjs
GH_REPO=<주인>/<저장소> bash scripts/installers/draft.sh dist-release
```

`draft.sh` 는 초안을 만든 코드와 지금 폴더의 코드가 다르면 맥 파일을 올리지 않는다. 워크플로가 다른 커밋으로 다시 돌면 초안의 옛 파일을 모두 지우고 새로 올린다. 그러면 맥 파일도 다시 올린다. 이미 연 릴리스에는 아무것도 하지 않는다. 앱은 릴리스에서 `Handler-<판>-<mac|windows>-<칩>.zip` 과 `Handler-<판>-linux-<칩>.AppImage` 를 새 판으로 받으므로 이름을 바꾸지 않는다.

## 서버용 묶음

`npm run package:server -- --target <linux|darwin>-<x64|arm64>` 이 `dist-server/handler-server-<판>-<linux|mac>-<칩>.tar.gz` 를 만든다(`scripts/package-server.mjs`). Electron 없이 데몬, holder, CLI, 셸 파일과 Node 실행 파일을 담는다. 묶는 코드(`scripts/node-bundle.mjs`)는 macOS 앱과 함께 쓴다. Node 는 nodejs.org 에서 받아 `SHASUMS256.txt` 와 맞춰 보고 `dist-server/node` 에 남겨 다음에 다시 쓴다. 가진 실행 파일을 넣으려면 `--node <파일>` 을 준다.

설치, 바꾸기, 지우기는 `packages/cli/src/service.ts` 가 한다.

- 늘 같은 자리 `~/.local/share/handler/server` 에 놓는다. 새 판은 옆에 풀어 두고 폴더 이름을 바꿔 넣는다. 도는 셸이 가진 `HANDLER_BIN_PATH`, `PATH`, `ZDOTDIR` 이 그대로 맞는다.
- 도는 데몬이 있으면 `server.live_handoff` 로 새 데몬에 넘긴다. 새 데몬이 뜨지 않으면 앞 폴더를 되돌린다.
- systemd 에는 `Type=forking` 과 `PIDFile=daemon.pid` 로 등록한다. 넘겨주는 데몬이 끝나기 직전에 새 데몬의 번호를 `daemon.pid` 에 적으므로 systemd 가 새 데몬을 따라간다. `KillMode=process` 라 데몬만 죽었을 때 holder 와 칸이 남고, 다시 뜬 데몬이 이어 받는다.
- 서비스가 등록된 리눅스에서는 `ensureDaemon()` 도 `systemctl --user start` 로 띄운다(`packages/shared/src/server-service.ts`). 데몬이 서비스 밖에서 뜨면 죽었을 때 systemd 가 되살리지 않는다.
- launchd 에는 로그인할 때 `handler server start` 를 한 번 부르는 일로 등록한다. 데몬이 죽었을 때 다시 띄우지는 않는다.
- 설치할 때 `HANDLER_CONFIG_DIR` 가 있으면 등록 글에도 적는다. 지울 때 데몬은 죽고 holder 만 남아 있으면 데몬을 먼저 띄워 칸까지 끝낸다.

스스로 켜진 서비스에는 언어 설정이 없을 수 있다. 그러면 셸이 한글 입력을 버리므로 `LC_CTYPE=C.UTF-8` 을 준다. 리눅스에서는 `ps` 와 `lsof` 를 부르지 않고 `/proc` 을 읽는다(`packages/daemon/src/linux`). `windowOnly` 메서드는 창이 없는 곳에서 늘 거절한다.

## 윈도

운영체제마다 다른 것은 `packages/shared/src/os`(명령 돌리기, 프로그램 찾기, 소켓 주소)와 `packages/daemon/src/os.ts`(프로세스 표)가 고른다. 윈도 코드는 `packages/daemon/src/windows` 에 있다.

- 소켓은 이름 있는 파이프다. 이름은 herdr 와 같이 `\\.\pipe\<소켓 경로>` 이고, 256자를 넘으면 경로의 해시로 줄인다. 소켓 경로에는 데몬의 pid 를 적은 파일을 둔다. 클라이언트는 그 pid 가 살아 있을 때만 파이프에 붙는다. 데몬이 없는 동안 다른 사용자가 같은 이름의 파이프를 만들어 두어도 붙지 않는다.
- Node 는 파이프의 권한을 정하지 못해 누구나 읽기로 붙을 수 있게 만든다. 그래서 `windows/pipe.ts` 가 윈도 함수로 직접 만든다. 지금 계정과 SYSTEM 만 열 수 있고, 네트워크에서 오는 연결은 받지 않는다. 관리자 권한으로 띄운 데몬에는 관리자 권한인 프로그램만 붙는다.
- 윈도 함수는 `koffi` 로 부른다. 정의는 `windows/native.ts` 한 파일에 있고 윈도에서만 불러온다. `ps` 와 `lsof` 대신 이것으로 프로세스, 작업 폴더, 환경 변수, 열린 포트를 읽는다.
- 칸은 node-pty 에 든 ConPTY(`conpty.dll`)로 띄운다. holder 가 맡으므로 데몬이 새 판으로 바뀌어도 칸의 프로그램이 이어진다. macOS 와 리눅스에서는 새 데몬이 칸을 이어받을 때 높이를 한 줄 줄였다 되돌려 화면을 다시 그리게 한다. 윈도에서는 하지 않는다. ConPTY 는 크기가 바뀌면 커서 위치를 묻고, 답이 늦으면 그사이 나온 줄을 덮는다.
- 셸은 `[terminal] default_shell`, PowerShell 7, Windows PowerShell, cmd 차례로 고른다. `default_shell` 에는 경로나 이름을 쓴다. `git-bash` 와 `wsl` 도 된다. PowerShell 은 프로세스의 작업 폴더를 바꾸지 않아, 프롬프트가 지금 폴더를 OSC 9;9 로 알린다.
- npm 이 만든 `.cmd` 는 안에서 부르는 프로그램을 찾아 직접 띄운다. 다른 배치 파일에는 cmd 가 명령으로 읽을 글자(`" % ! ^ & | < >`)나 줄바꿈이 든 인자를 넘기지 않고 오류를 낸다.
- SSH 로 들어와 띄운 데몬은 접속을 끊으면 함께 끝나므로, 그때는 WMI 로 접속 밖에 띄운다.

## 창에서 온 요청 확인

`windowOnly` 메서드는 앱 창에서 온 연결만 부를 수 있다. 윈도와 리눅스에서는 창이 표로 증명한다(`packages/daemon/src/window-passes.ts`, `packages/shared/src/window-pass.ts`).

1. 앱을 누르면 먼저 뜬 프로세스가 데몬에 `app.open_window` 를 부르고 끝난다. 이 요청은 누구나 할 수 있고 1초에 한 번만 받는다.
2. 데몬이 함께 설치된 앱을 띄우고, 물려준 통로로 32바이트 표를 한 번 보낸다. 표는 데몬과 그 창의 메모리에만 있다.
3. 창은 연결마다 `client.prove` 로 서로 확인한다. 임의의 수에 표로 만든 HMAC 을 주고받고, 표는 소켓으로 보내지 않는다.
4. 데몬이 새 판으로 바뀌면 살아 있는 창의 표를 물려주는 통로로 새 데몬에 넘긴다.

macOS 는 소켓에 붙은 프로세스의 실행 파일과 서명을 본다(`plugins/app-window.ts`).

## 폴더

```
packages/
  shared/   프로토콜 타입, 설정(config.ts), 경로(paths.ts), 소켓 클라이언트, 데몬 띄우기
  daemon/
    src/state.ts     워크스페이스·탭·칸 모델. pty 없이 도는 순수한 코드
    src/daemon.ts    모델을 바꾸고 칸을 띄우고 이벤트를 낸다
    src/server.ts    소켓 두 개
    src/methods/     메서드 모음 (index.ts 가 모두 등록)
    src/agent/       터미널 칸의 에이전트 감지, runtime/ 은 Claude 칸, providers/ 는 다른 에이전트의 대화 칸
    src/holder/      칸 프로그램을 맡는 프로세스
    src/linux/       리눅스에서 프로세스 정보와 휴지통을 다루는 코드
    src/plugins/     플러그인 정보 파일, 설치, 명령 실행, popup
    src/import/      herdr 의 설정, 단축키, 워크스페이스, 플러그인 가져오기
    src/ext/         화면이 파일·git·대화 기록을 물어보는 메서드
    src/search/      검색 색인
    src/settings/    설정 화면이 읽고 쓰는 Claude 설정 파일
    src/schedules/   예약 실행
    shell/           칸 셸이 읽는 zsh 설정과 칸 안에서 쓰는 명령
  tui/      터미널 안에 그리는 화면. 대화 자료를 읽는 코드(shared/src/talk)는 창과 함께 쓴다
  cli/      handler 명령
  app/
    src/main/        Electron 메인 프로세스
    src/preload/     화면에 여는 소켓 다리
    src/renderer/    화면. panes/ 는 칸 종류별 렌더러
scripts/    묶기, 설치, 시험. server/ 는 서버용 묶음에 들어가는 셸 파일
```

## Electron 창

창은 세 부분이다.

| 부분 | 파일 | 하는 일 |
|---|---|---|
| 메인 프로세스 | `packages/app/src/main/main.ts`, `main/host.ts` | `ensureDaemon()` 으로 데몬을 확인하거나 띄우고, 클라이언트 소켓에 붙는다. 데몬 이벤트를 한 차례(`setImmediate`)씩 모아 화면에 보낸다. 설정 파일을 `@handler/shared` 의 `loadConfig()` 로 읽고 다시 읽는다(데몬의 `config_reloaded` 이벤트, `Cmd+Shift+,`, 화면의 `reload_config` 키). macOS 메뉴 막대(앱·Edit(Copy `Cmd+C`, Paste `Cmd+V`)·Window·Help)를 둔다. 다른 Cmd 키는 메뉴에 걸지 않고 화면으로 보낸다. 탭 줄 command 항목과 `type = "shell"` 키 명령을 로그인 셸 환경으로 `/bin/sh -lc` 실행한다(환경 변수 `HANDLER_SOCKET_PATH`·`HANDLER_ACTIVE_WORKSPACE_ID`·`HANDLER_ACTIVE_TAB_ID`·`HANDLER_ACTIVE_PANE_ID`·`HANDLER_ACTIVE_PANE_CWD`). macOS 알림(누르면 그 칸), `afplay` 알림음(기본음 `packages/app/assets/sounds/`), 워크스페이스별 git 브랜치·앞섬/뒤처짐을 맡는다. 창을 모두 닫으면 소켓만 닫고 앱을 끝낸다. 데몬은 그대로 둔다 |
| preload | `packages/app/src/preload/expose.ts`(`window.ts`, 옛 메인용 `preload.ts`) | 화면에 `window.handler`(`bridge.ts` 의 `HandlerBridge`)만 연다. 화면은 Node 를 쓰지 않는다(`contextIsolation`, `sandbox`). 화면 묶음에서 `@handler/shared` 는 `import type` 으로만 쓴다(값을 가져오면 Node 모듈이 묶음에 들어가 빌드가 깨진다) |
| 화면 | `packages/app/src/renderer/` | 아래 표 |

| 화면 파일 | 하는 일 |
|---|---|
| `app.ts` | 시작, 데몬 이벤트 받기(`agent_` 로 시작하는 이벤트는 다시 받지 않고 흘림), 키 처리(prefix·navigate·resize·copy 모드, Cmd 조합 옮기기, `[[keys.command]]` 네 종류), 에이전트 상태 알림(`ui.toast`)·소리, 창 제목, 모바일 배치 |
| `store.ts` | 지금 스냅샷·레이아웃·설정·단축키 표·화면 값(`client.ui_state.set` 로 저장)을 든다 |
| `keys.ts` | 키 문법, 등록 순서, 충돌 규칙, `Cmd` 조합을 prefix 키로 옮기는 표 |
| `actions.ts` | 단축키 동작(설정 `keys.*` 의 이름) |
| `sidebar.ts`, `tabbar.ts`, `panes-view.ts` | 사이드바, 탭 줄(오른쪽 항목 포함), 칸 영역·테두리·이름표·모드 막대 |
| `layers.ts`, `overlays.ts` | 겹창 스택·입력칸·이름 입력·확인 창·우클릭 메뉴·알림, 도움말·Goto·worktree·전역 메뉴·popup |
| `screens.ts`, `screens.css` | 가운데 전체를 쓰는 화면(대시보드·설정)의 여닫기. 한 번에 하나만 뜨고 이름은 `store.screen` 에 있다. 새 화면은 `registerScreen(이름, {view, render, opened, key, …})` 로 등록한다 |
| `settings/` | 설정 화면(아래 「설정 화면」 절) |
| `copymode.ts` | 복사 모드(xterm 버퍼 위에서 이동·검색·고르기) |
| `theme.ts`, `palettes.ts` | 테마 색표와 덮어쓰기 |
| `plugin-host.ts` | 플러그인 화면 붙일 자리(아래 절) |

칸 안은 칸 종류별 렌더러가 그린다. `panes/registry.ts` 의 `registerPaneRenderer(kind, factory)` 로 종류마다 렌더러를 등록한다. factory 는 `(paneId, bridge, info)` 를 받고, 렌더러는 `element`, `screen`, `output`, `layout`, `focus`, `dispose` 와 선택 항목 `update`, `handleKey`, `paste`, `copySelection` 을 갖는다.

- `terminal`(`panes/terminal.ts`): xterm.js 6 에 WebGL 렌더러·fit·unicode11·web-links 애드온을 붙인다. 칸 상자 크기가 바뀌면 `pane.set_size`, 스크롤 위치가 바뀌면 `pane.set_scroll {offset_from_bottom}` 을 보낸다. 입력은 `pane.write`. 링크를 Ctrl(또는 Cmd)+클릭하면 `pane.link.activate`, 휠은 `ui.mouse_scroll_lines` 줄씩, 끌어 고르면 `ui.copy_on_select` 대로 바로 복사한다. 프로그램이 보낸 OSC 52 는 클립보드에 쓰고 읽기 요청(`?`)에는 답하지 않는다. 파일을 끌어 놓으면 따옴표를 붙인 경로를 붙여 넣는다. Cmd+F 는 찾기 막대(`panes/terminal-find.ts`), Cmd+A 는 모두 고르기다. 링크는 웹 주소, 편집기 주소(`link-schemes.ts`), 실제로 있는 파일 경로(`panes/terminal-links.ts`)를 알아본다. Option 키는 `terminal.option_as_alt`(off·on·left·right)를 따른다.
- `agent`(`panes/agent/`): Claude 대화 칸. `panes/agent/index.ts` 가 스스로 등록한다.
- `plugin`(`panes/plugin.ts`): 플러그인 화면 칸. 아래 절.

탭을 바꾸거나 칸을 나눠 화면을 다시 그릴 때 렌더러는 새로 만들지 않는다. 렌더러의 DOM 요소를 숨긴 보관 상자(`#holder`)로 옮겼다가 새 칸 상자로 다시 옮긴다. 그래서 보이지 않는 탭의 칸도 출력을 계속 받아 화면이 최신이다.

## 여러 컴퓨터를 한 창에

`endpoints.json` 에 저장한 컴퓨터마다 앱의 메인 프로세스(터미널 화면은 그 프로세스)가 ssh 로 붙고, 창은 이 맥의 데몬과 상대 데몬의 워크스페이스를 한 목록으로 받는다. 화면 코드는 데몬이 하나인 것처럼 돈다. 앱과 터미널 화면이 함께 쓰는 코드는 `packages/shared/src/joined/` 이고, 앱의 `main/far.ts` 와 터미널 화면의 `app.ts` 가 `joined/saved.ts` 의 `JoinedMachines` 를 하나씩 둔다. 앱의 화면 쪽은 `renderer/origin.ts`, `far-panes.ts`, `far-bridge.ts`, `machine-group.ts` 다. 이 맥의 데몬에서 온 것으로 확인된 ID 에만 이 맥의 통로를 준다(`origin.ts` 의 `isHere`). 확인되지 않은 ID 의 요청은 5초까지 붙들었다가 거절한다.

| 파일 | 하는 일 |
|---|---|
| `joined/saved.ts` | 저장한 컴퓨터의 목록을 1초마다 다시 읽고, 연결마다의 상태를 알리고, 이 컴퓨터의 연결에 다른 컴퓨터를 합친다 |
| `joined/link.ts` | 컴퓨터 하나와의 연결. 상대의 `handler` 나 `herdr` 를 찾고, 꺼져 있는 Handler 데몬을 띄우고, 상대의 소켓을 이 맥의 임시 소켓에 잇는다. ssh 연결은 포워딩을 모두 끄고 열고, 그 위에 `ssh -O forward` 로 Handler 의 소켓만 더한다. 그래서 사용자의 ssh 설정에 있는 `RemoteForward` 는 듣지 않는다. 끊기면 1초부터 2분까지 간격을 늘려 다시 붙는다. 따로 여는 터널의 로그인이 거절되면 이미 열린 ssh 연결을 함께 쓴다 |
| `joined/connection.ts` | 창 하나가 쓰는 연결. 요청이 가리키는 컴퓨터로 보내고, 상태를 합치고, 상대가 낸 이벤트 가운데 칸과 워크스페이스에 관한 것만 창에 넘긴다 |
| `joined/names.ts` | 이름표. ID 는 `<컴퓨터 8자리>~w1:p2`, 경로는 `/<컴퓨터 이름>:/home/me` 가 된다. 상대가 보낸 ID 에는 늘 이름표를 붙이므로 상대가 이 맥의 칸을 가리킬 수 없다 |
| `joined/shape.ts` | 상대가 보낸 상태와 이벤트의 모양 확인. 아는 칸만 새로 만들어 넘기고, ID 자리가 비었거나 글이 아니면 그 워크스페이스·탭·칸·이벤트를 버린다. 새 칸을 창에 보내려면 여기에도 적는다 |
| `joined/herdr.ts` | 상대가 herdr 일 때 쓰는 연결. 워크스페이스, 탭, 칸, 상태는 herdr 의 API 소켓으로 읽고, 터미널 화면은 칸마다 `herdr terminal session control` 을 ssh 로 띄워 받는다. 에이전트는 터미널 화면으로 보이고, 파일 보기 패널은 쓸 수 없다 |
| `joined/files.ts` | 상대의 파일 찾기와 읽기, 상태 줄 명령 실행, 끌어 놓은 파일 보내기. 모두 상대에서 ssh 로 실행한다 |

터미널 화면은 보는 자리를 화면마다 따로 두므로 상대의 포커스를 옮기지 않고, 상대의 포커스가 바뀌어도 따라가지 않는다(`packages/tui/src/store.ts` 의 `leads`). 이름표가 붙은 ID 에는 늘 `focus: false` 로 보낸다.

### 터미널 화면의 그림

코드는 `packages/tui/src/pictures` 에 있다. 그림은 글자와 함께 `Grid` 에 자리로 적히고(`marks`), 그 위에 글자를 쓰면 그 칸의 표시가 지워진다. `Canvas` 가 남은 칸을 사각형으로 나눠 앞 화면과 다른 것만 단말기에 놓거나 지운다. 그래서 겹친 메뉴와 칸의 끝에서 저절로 잘린다.

단말기가 그림을 받는지는 시작할 때 kitty 의 물음(`a=q`)으로 알아본다. tmux, screen, Terminal.app 에는 묻지 않는다. 그림 자료를 나눠 보내는 동안에는 그림 명령을 끼워 넣지 않는다. ssh 로 들어온 화면에서는 단말기의 답을 기다리며 조금씩 보낸다.

칸에서 나온 그림 명령은 정한 글자만 골라 새로 쓴다. 단말기에게 파일을 열게 하는 `t`, `S`, `O` 는 넘기지 않는다. 대화의 그림 가운데 PNG 가 아닌 것은 앞 바이트로 JPEG, GIF, WebP 인지 보고 시스템의 프로그램으로 바꾼다(`convert.ts`). 바꿀 수 없으면 파일 이름만 보인다.

- `handler --remote` 로 띄운 창(`HANDLER_REMOTE`)은 상대의 데몬만 쓴다. 상대의 데몬을 이 컴퓨터의 판으로 바꾸지 않고, 연결이 끊겨도 이 컴퓨터에 데몬을 띄우지 않는다(`launch.ts` 의 `usesFarDaemon`).
- **윈도에서 연결하는 길**: 윈도의 OpenSSH 는 유닉스 소켓을 열지 못한다. 그래서 `ControlMaster` 도, 소켓으로 받는 `-L` 도 쓸 수 없다. 윈도에서는 `shared/src/ssh-relay.ts` 가 컴퓨터마다 ssh 를 하나만 띄우고, 상대에서 작은 perl 프로그램을 돌려 그 표준 입출력 하나로 명령과 소켓 연결을 모두 나른다. 프로그램은 ssh 로 보내고 상대에 파일을 남기지 않는다. 상대에 `sh` 와 `perl` 이 있어야 한다.
  - 한 덩이는 종류 1바이트, 통로 번호 4바이트, 길이 4바이트, 내용이다. 보내는 쪽은 `r`(명령), `s`(소켓), `d`(내용), `e`(입력 끝), `k`(그만), 받는 쪽은 `o`(소켓 열림), `d`(출력), `x`(오류 출력), `c`(끝과 종료 코드), `f`(열지 못함)다. 큰 내용은 32KB 로 잘라 통로끼리 번갈아 보낸다.
  - 어느 길을 쓸지는 `os.ssh.sharesOneConnection` 이 정한다. 맥과 리눅스에서 `HANDLER_SSH_RELAY=1` 을 주면 윈도의 길을 쓴다. `HANDLER_SSH_PROGRAM` 은 ssh 대신 부를 프로그램이다. 둘 다 시험용이다.
  - 앱은 이쪽에 소켓을 만들지 않고 통로에 바로 붙는다. `handler --remote` 는 창이 다른 프로세스라서 `daemon/src/listen.ts` 로 본인만 여는 소켓(윈도에서는 이름 있는 파이프)을 만든다. 터미널에서 부르면 비밀번호와 새 키를 ssh 가 한 번 묻는다. 저장한 컴퓨터는 묻지 않고 키로만 들어간다.
  - ssh 가 낸 오류는 `shared/src/ssh-problem.ts` 가 쉬운 글로 바꾸고 괄호에 원문을 붙인다.
  - 시험은 `scripts/smoke-one-ssh.mjs`(창 없음), `scripts/e2e-one-ssh.mjs`(창. `--shared` 를 주면 맥의 길)다. 윈도에서는 `smoke-windows-more.mjs` 가 같은 `one-ssh.mjs` 를 돌린다. 진짜 ssh 로그인은 아직 확인하지 못했다.
- 다른 컴퓨터의 워크스페이스를 보는 동안에는 이 맥의 데몬에서 초점이 바뀌어도(`handler tab focus` 등) 창이 따라가지 않는다. 일부러 그렇게 둔다. 따라가면 상대의 칸에 치던 글이 이 맥의 칸으로 들어간다. 창에서 이 맥의 워크스페이스를 고르면 다시 따라간다.
- 이 맥에서 상대로만 잇는다. 상대에게는 이 맥으로 오는 통로가 없다. 상대가 알려 준 소켓 경로에 `$` 나 `%` 가 있으면 붙지 않는다. ssh 가 이 맥의 환경 변수로 바꿔 읽기 때문이다. ssh 에는 필요한 환경 변수만 넘기고, 사용자의 ssh 설정에 켜져 있어도 ssh 열쇠와 화면(X11)을 상대에 넘기지 않는다.
- 상대의 칸을 그리는 코드는 `bridgeOf(칸)` 이 준 통로를 쓴다. 이 통로로 부른 명령과 파일은 상대의 것이다. 상대의 대화가 적은 경로를 눌러도 이 맥의 같은 경로가 열리지 않는다.
- 고른 워크스페이스가 있는 컴퓨터가 「지금 컴퓨터」다. 칸이나 워크스페이스를 밝히지 않은 `workspace.create` 같은 요청은 그 컴퓨터로 간다. 서로 다른 컴퓨터의 칸을 함께 가리키는 요청은 거절한다.
- 끊긴 컴퓨터의 워크스페이스는 마지막 모습으로 흐리게 남는다. 볼 수는 있고 칠 수는 없다.
- 상대가 Handler 면 두 컴퓨터의 `PROTOCOL_VERSION` 이 같아야 한다.
- 시험은 `TEST_SSHD=1 node scripts/e2e-far.mjs` 다. `TEST_SSHD=1` 이 없으면 `sshd` 를 띄우지 않고 멈추고, `run-all` 도 건너뛴다. `scripts/far-machine.mjs` 가 macOS 의 `sshd -i` 를 한 프로세스로 띄워 진짜 ssh 로 붙는다. 듣는 포트를 열지 않고 `~/.ssh` 와 `/etc/ssh` 의 설정과 열쇠를 쓰지 않는다. `--herdr=<실행 파일>` 을 주면 상대를 herdr 로 띄운다.

## 새 판 확인

`main/updates.ts` 가 묶은 앱에서 켠 지 1분 뒤와 그 뒤 6시간마다 `[update] releases` 주소를 읽는다. 기본값은 비어 있고, 비어 있거나 `version_check = false` 면 접속하지 않는다. 주소는 `https://api.github.com/repos/<주인>/<저장소>/releases` 처럼 GitHub 의 릴리스 목록을 주는 곳이다. 저장소가 없으면(404) 아무 말도 하지 않는다. 메뉴의 「업데이트」는 바로 확인한다.

릴리스에 `Handler-<판>-mac-<arm64|x64>.zip` 이 있으면 창에서 설치할 수 있고, 없으면 릴리스 쪽을 연다. 설치는 GitHub 가 준 sha256 과 크기, 묶음 ID 와 판 번호, 코드 서명을 확인한 뒤 앱 폴더를 바꾸고 「업데이트」와 같은 길로 창을 넘긴다. 지금 앱이 인증서로 서명돼 있으면 새 앱도 같은 인증서여야 한다. 넘기지 못하면 옛 앱을 제자리에 돌려놓는다.

## 설정 화면

사이드바 「설정」, 메뉴 「설정…」(`Cmd+,`), `prefix+s`, 사이드바 전역 메뉴로 열고, 가운데 전체에 뜬다. 코드에서 한 쪽을 바로 열 때는 `renderer/settings/index.ts` 의 `openSettingsPage(page, cwd?, find?)` 를 부른다. 워크스페이스 메뉴의 「워크스페이스 설정…」, 검색 결과, Claude 칸의 `/hooks`·`/skills` 도 이 함수로 연다.

- 다른 화면으로 옮기면 설정은 숨기만 하고 보던 쪽·스크롤·저장하지 않은 값을 그대로 든다. Esc, X, 사이드바 「설정」을 다시 눌러 닫을 때만 저장하지 않은 값을 버릴지 묻고 비운다. 닫으면 설정을 열기 전에 보던 화면으로 돌아간다.
- 창을 새 판으로 넘길 때는 `settingsState()` 가 쪽·폴더·스크롤·저장하지 않은 값·치던 글을 넘기고 `restoreSettings()` 가 되살린다(`handover.ts`). 저장 중이거나 확인 창이 떠 있으면 넘기기를 미룬다. 쪽 안에서만 드는 값은 그 쪽의 `save()` 가 돌려주고, 새 창에서 쪽 함수의 셋째 인자로 받는다.
- `index.ts` 가 화면 틀·왼쪽 메뉴·폴더 고르기·키·저장 막대를 맡고, 쪽마다 `page-*.ts` 가 `Page` 를 돌려준다. `render` 말고는 모두 선택 항목이다. `back`(Esc 로 한 단계 뒤로), `handleKey`, `grabKey`(앱 단축키보다 먼저 받는 키, 단축키 입력에 쓴다), `refresh`(다른 화면에 갔다 돌아왔을 때 다시 읽기), `save`, `dispose`. 새 쪽은 `page.ts` 의 `PageId` 와 `index.ts` 의 `NAV` 에 더한다.
- 바꾼 값은 `state.ts` 의 `SettingsState` 에 모은다. 「바뀔 내용 보기」가 파일별 diff 를 보이고, 「저장」을 눌러야 파일에 쓴다. MCP 스위치, Handler 플러그인, 에이전트 연동, 지금 칸의 모델·effort·권한 모드는 누르면 바로 적용되고 화면에 그렇게 적혀 있다.
- Claude 파일은 데몬의 `settings.*` 가 읽고 쓴다. config.toml 은 메인 프로세스가 `handler:config-preview`·`handler:config-apply` 로 읽고 쓴다. 미리 본 뒤 파일이 바뀌었으면 둘 다 쓰지 않는다.
- 토큰·비밀번호·API 키로 보이는 값은 화면으로 보내기 전에 `‹숨김 …›` 로 바꾸고(`shared/src/mask.ts`), 저장할 때 원래 값으로 되돌린다.
- 용량 쪽은 메인 프로세스의 `handler:storage`·`handler:storage-clean`(`main/storage.ts`)을 쓴다. 7일보다 오래된 파일만 휴지통으로 옮긴다.
- 알림과 오류 기록 쪽은 `notification.log`·`server.errors` 를 읽는다. 창이 알림을 띄우지 않기로 한 이유는 `handler:notification-record` 로 남긴다.

| 메서드 | 인자 | 결과 |
|---|---|---|
| `settings.overview` | cwd | `settings_overview` {settings[], docs[], skills[], plugins[], plugin_hooks[], trusted[], claude_json, snippets, errors[]} |
| `settings.file` | cwd, path | `settings_file` {exists, writable, content, hash}. 지침(상위·하위 폴더와 `@경로` 로 불러오는 파일 포함)·규칙·메모리·스킬·에이전트·출력 스타일·`keybindings.json`·`snippets.json` 만 연다. 불러오는 파일은 실제 위치까지 `.md` 일 때만 writable 이다 |
| `settings.nested` | cwd | `settings_nested` {docs[], partial}. 하위 폴더의 `CLAUDE.md`·`CLAUDE.local.md`·`.claude/rules` 와 그 파일이 불러오는 파일. 폴더 3만 개까지 보고 1분 동안 기억한다. 홈 폴더에서는 찾지 않는다 |
| `settings.preview` | cwd, changes[] | `settings_preview` {files[{path, exists, before, after, hash, reformats}]} |
| `settings.apply` | cwd, changes[], expect{경로: hash} | `settings_applied` {paths, reloaded, waiting}. 임시 파일에 쓰고 바꿔 넣는다. 하나라도 실패하면 모두 되돌린다. 플러그인·스킬을 바꿨으면 떠 있는 세션을 다시 읽힌다 |
| `settings.snippets` | — | `settings_snippets` {path, snippets[{name, text}]}. 「자주 쓰는 지시」 |

### MCP 서버

대화의 `/mcp`, 설정의 「MCP 서버」, 터미널 화면의 `/mcp` 가 같은 메서드(`daemon/src/settings/mcp.ts`)와 같은 상태(`shared/src/mcp.ts` 의 `McpDesk`)를 쓴다. `pane_id` 를 주면 그 칸의 세션 하나를, `cwd`(와 `profile`)를 주면 그 폴더에서 그 프로필을 쓰는 세션 모두를 다룬다. 세션이 없으면 훅을 끈 세션을 잠깐 띄운다. 설정 파일은 그 세션의 `CLAUDE_CONFIG_DIR` 에서 읽는다.

| 메서드 | 인자 | 결과 |
|---|---|---|
| `mcp.list` | pane_id 또는 cwd·profile, probe | `mcp_list` {source(pane·probe·null), profile, servers[], problems[], claude_json}. 세션이 알려 준 상태에 설정 파일의 서버를 합친다. `deniedMcpServers` 에 걸린 서버는 `blocked` 다 |
| `mcp.toggle` / `mcp.reconnect` | 위와 같음, name(없으면 모두), enabled | `mcp_changed` {changed, failed[], status, error} |
| `mcp.sign_in` | 위와 같음, name | `mcp_sign_in` {url, paste}. 로그인이 끝나면 그 세션에 연결하고, 같은 프로필의 다른 세션에서 로그인을 기다리던 같은 서버도 다시 연결한다 |
| `mcp.finish_sign_in` / `mcp.cancel_sign_in` | 위와 같음, name, address / name | `ok`. 브라우저가 돌아올 수 없는 곳에서는 돌아온 주소를 붙여 넣는다 |
| `mcp.sign_out` | 위와 같음, name | `mcp_signed_out` {url}. 같은 프로필의 다른 세션에서도 끊긴다. claude.ai 커넥터는 claude.ai 에서 끊으므로 주소를 준다 |

- 연결은 서버가 답하지 않으면 30초까지 걸린다. 그래서 창 연결에서 `mcp.*` 는 칸과 서버마다 따로 된 줄에서 돌고 다른 요청을 막지 않는다.
- 로그인 주소는 `mcp.sign_in` 의 답에만 있다. 목록, 오류, 기록에 나가는 글에서는 주소의 `?` 뒤와 토큰을 지운다.

## 소켓과 프로토콜

소켓은 두 개다.

| 소켓 | 경로 | 연결 방식 | 쓰는 곳 |
|---|---|---|---|
| API 소켓 | `~/.config/handler/handler.sock` | 연결마다 요청 한 줄, 응답 한 줄 뒤 닫는다. `events.subscribe` 만 연결을 열어 두고 이벤트를 흘린다 | CLI, 칸 안의 스크립트·훅, 플러그인 |
| 클라이언트 소켓 | `~/.config/handler/handler-client.sock` | 연결을 열어 두고 요청을 여러 줄 보낸다. 데몬은 응답과 함께 모든 이벤트와 칸 출력을 보낸다 | Electron 창 |

두 소켓 모두 권한은 0600 이다. 같은 경로에 살아 있는 데몬이 있으면 새 데몬은 뜨지 않고, 죽은 데몬이 남긴 소켓 파일은 지우고 연다. `HANDLER_SOCKET_PATH` 로 API 소켓 경로를 바꾸면 클라이언트 소켓은 `<이름>-client.sock` 으로 따라간다. `HANDLER_CONFIG_DIR` 로 설정 폴더 전체를 바꿀 수 있다(시험용).

메시지는 줄마다 JSON 하나다(NDJSON).

```
요청   {"id":"cli:api:snapshot","method":"session.snapshot","params":{}}
성공   {"id":"cli:api:snapshot","result":{"type":"session_snapshot","snapshot":{...}}}
실패   {"id":"t2","error":{"code":"pane_not_found","message":"pane w9:p9 not found"}}
이벤트 {"event":"pane_created","data":{"type":"pane_created","pane":{...}}}
```

### 구현한 메서드

메서드는 `Daemon.registerMethods({"이름": (params, ctx) => 결과})` 로 등록하고, 모음은 `packages/daemon/src/methods/index.ts` 의 `registerAllMethods` 다. 오류는 `throw new ApiFailure(code, message)` 로 낸다.

| 맡은 곳 | 파일 | 메서드 |
|---|---|---|
| 서버·창 | `methods/server.ts` | `ping`, `server.stop`, `server.live_handoff`(앱 모드 오류), `server.reload_config`, `server.ssh_agent.register`(API 소켓 연결이 열려 있는 동안 임대, `ssh-agent.ts`), `notification.show`, `product_announcement.dismiss`, `release_notes.dismiss`, `command.invoke`, `client.window_title.set`·`clear`, `client_shell.surface.set`, `session.snapshot` |
| 워크스페이스 | `methods/workspaces.ts` | `workspace.create`(kind)·`list`·`get`·`focus`·`rename`·`move`·`move_block`·`report_metadata`·`close`(worktree 묶음 규칙)·`set_kind`. `kind` 는 `team` 이거나 플러그인이 맡는 종류의 이름이다 |
| worktree | `methods/worktrees.ts` | `worktree.list`·`create`·`open`·`remove`(git) |
| 탭 | `methods/tabs.ts` | `tab.create`·`list`·`get`·`focus`·`rename`·`move`·`close` |
| 칸 | `methods/panes.ts` | `pane.split`·`list`·`current`·`get`·`focus`·`close`·`rename`·`input.set`·`send_text`·`send_keys`·`send_input`·`read`·`clear`·`scroll`·`edit_scrollback`·`layout`·`process_info`·`neighbor`·`edges`·`focus_direction`·`resize`·`swap`·`zoom`·`move` |
| 배치 | `methods/layouts.ts` | `layout.export`·`apply`·`set_split_ratio`(`path` 는 bool 배열) |
| 이벤트 | `methods/events.ts`, `server.ts` | `events.subscribe`(API 소켓 첫 요청), `pane.wait_for_output` |
| 복사 모드 | `methods/copy.ts` | `pane.selection.read`·`copy_motion`·`copy_search`(행은 스크롤백 맨 위부터) |
| 에이전트 | `agent/` | `agent.*`, `pane.report_agent*`, `pane.release_agent`, `pane.clear_agent_authority`, `pane.report_metadata`, `events.wait`, `integration.*`, `server.*agent_manifests` |
| 플러그인 | `plugins/` | `plugin.*`, `pane.link.*`, `popup.close` |
| herdr 에서 가져오기 | `import/` | `import.herdr.preview`(가져올 수 있는 것), `import.herdr.run`(고른 것을 가져옴) |

ID 는 `w_N`·숫자 순번·`<ws>:t<번호>`·`<ws>-<번호>` 옛 형식도 받는다(`methods/params.ts`). 칸을 다른 워크스페이스로 옮기면 새 ID 가 되고 옛 ID 로도 찾는다. 칸 좌표·나눔 ID(`split_<n>_<path>`)·이웃·크기 조절은 `layout.ts` 가 계산한다. 요청은 연결 하나에 하나이고, `params` 가 없으면 `invalid request: missing field \`params\`` 다.

`pane.send_input` 의 글자는 셸이 붙여넣기 괄호 모드(bracketed paste)를 켜 두었으면 `ESC[200~ … ESC[201~` 로 감싸 보낸다. 그래서 글자 끝의 `\r` 은 실행되지 않고, 명령을 실행하려면 `keys: ["Enter"]` 를 함께 보낸다. `pane.send_text` 는 글자를 그대로 보낸다. `pane.send_input` 의 글이 `claude …` 명령이고 Enter 가 붙으면 `daemon.claudeCommandHandler` 가 그 칸을 GUI agent 칸으로 바꾼다. `pane.send_keys` 의 키 이름 규칙(`ctrl+c`, `C-c`, `shift+tab`, `up`, `f5` 등)은 `keys.ts` 에 있다. 키를 바이트로 바꾸는 방식은 xterm 기본 방식만 넣었고, kitty 키보드 방식은 넣지 않았다.

`events.subscribe` 의 구독 이름은 이벤트 이름의 첫 `_` 를 `.` 로 바꾼 것이다(`pane_created` 는 `pane.created`). 지금 내는 이벤트는 `workspace_created`·`workspace_renamed`·`workspace_focused`·`workspace_closed`·`tab_created`·`tab_renamed`·`tab_focused`·`tab_closed`·`pane_created`·`pane_updated`·`pane_focused`·`pane_closed`·`pane_exited`·`layout_updated` 다.

### 창이 쓰는 메서드와 이벤트

GUI 창은 칸의 원래 출력과 픽셀 크기에 맞춘 터미널 크기가 필요하다. 아래 메서드와 이벤트가 그것을 맡는다.

| 이름 | 종류 | 하는 일 |
|---|---|---|
| `client.attach` | 메서드(클라이언트 소켓) | 칸마다 `pane_screen` 이벤트를 먼저 보내고, 응답으로 스냅샷과 탭별 레이아웃 트리(`tab_layouts`)를 보낸다. 그 뒤로 이 연결에 모든 이벤트와 `pane_output` 이 흐른다 |
| `pane.write` | 메서드 | 키 입력을 가공하지 않고 pty 에 그대로 쓴다. 창의 xterm.js `onData` 가 쓴다. 응답을 보내지 않는다 |
| `pane.set_size` | 메서드 | 칸의 pty 와 화면 크기(`cols`, `rows`)를 바꾼다. 응답을 보내지 않는다 |
| `client.state` | 메서드 | 스냅샷과 탭별 레이아웃 트리를 돌려준다. 창이 이벤트를 받은 뒤 구성을 다시 받을 때 쓴다 |
| `client.shown_panes.set` | 메서드 | 창이 지금 사람에게 보이는 칸(`pane_ids`)을 알린다. 창이 앞에 없거나, 화면이 꺼졌거나, 대시보드 같은 화면이 열려 있으면 빈 목록이다. 데몬은 이 목록으로 끝난 칸이 `done` 인지 `idle` 인지 정한다. 응답은 쓰지 않는다 |
| `tab.set_area` | 메서드 | 탭 영역의 칸 단위 크기를 알려 준다. `pane.layout`·`session.snapshot` 의 칸 위치(`rect`) 계산에 쓴다. 알려 주지 않으면 200×50 으로 계산한다 |
| `pane_screen` | 이벤트 | 칸의 지금 화면과 스크롤백(`data`), 크기(`cols`, `rows`). 창은 받은 칸의 xterm 을 비우고 `data` 를 쓴다 |
| `pane_output` | 이벤트 | 칸 pty 의 원래 출력(`data`, 문자열). API 소켓에서는 `events.subscribe` 에 `{"type":"pane.output","pane_id":"w1:p1"}` 를 주면 받는다 |
| `kind` | `PaneInfo` 필드 | 칸 종류 `terminal` 또는 `agent` |

창이 붙을 때 화면이 빠지거나 겹치지 않게, 데몬은 칸마다 화면 쓰기가 끝나길 기다린 뒤(`write("", 콜백)`) 같은 차례 안에서 화면을 직렬화하고 그 칸의 출력 전송을 켠다. Node 는 한 스레드라 그 사이에 출력이 끼지 않는다. 새 칸이 생기면 `pane_created` 다음에 그 칸의 `pane_screen` 이 오고 그 뒤로 `pane_output` 이 온다.

## 데이터 모델

### ID

- 워크스페이스 `w<번호>`, 탭 `<워크스페이스 ID>:t<번호>`, 칸 `<워크스페이스 ID>:p<번호>`.
- 번호는 문자 `123456789ABCDEFGHJKMNPQRSTVWXYZ0` 를 1부터 세는 32진 표기다. 1은 `1`, 10은 `A`, 32는 `0`, 33은 `11` 이다. `@handler/shared` 의 `encodePublicNumber` 가 만든다.
- 워크스페이스 번호는 데몬 전체 카운터, 탭·칸 번호는 워크스페이스마다의 카운터다. 닫아도 번호를 다시 쓰지 않는다. 카운터는 `session.json` 에 저장해 데몬을 다시 띄워도 이어진다.
- `WorkspaceInfo.number`·`TabInfo.number` 는 화면 순서(1부터)이고 ID 의 번호와 다르다.

### 구성

```
SessionState
  workspaces[]      순서대로 (사이드바 순서)
    id, label, activeTabId, nextPaneNumber, nextTabNumber
    tabs[]          순서대로 (탭 줄 순서)
      id, label, focusedPaneId, zoomed
      root: LayoutNode
  panes: Map<칸 ID, PaneState>
    id, workspaceId, tabId, kind(terminal|agent), terminalId, cwd, label
  focusedWorkspaceId, nextWorkspaceCounter
```

`LayoutNode` 의 잎은 `{"type":"pane","pane_id":"w1:p1"}`, 나눔은 `{"type":"split","direction":"right"|"down","ratio":0.5,"first":…,"second":…}` 다. `right` 는 좌우로 나눈 것(first 가 왼쪽), `down` 은 상하로 나눈 것(first 가 위)이다. `layout.set_split_ratio` 의 `path` 는 뿌리에서 그 나눔까지 `false`(first)·`true`(second)를 이은 배열이고, 뿌리는 빈 배열이다.

칸을 닫으면 그 칸의 형제가 부모 나눔 자리를 차지한다. 탭의 마지막 칸을 닫으면 탭이 닫히고, 워크스페이스의 마지막 탭을 닫으면 워크스페이스가 닫힌다. 워크스페이스가 하나도 남지 않으면 데몬이 홈 폴더로 새 워크스페이스를 만든다. 칸의 셸이 끝나면(`exit`) 데몬이 `pane_exited` 를 내고 칸을 닫는다.

새 워크스페이스 이름은 첫 칸 작업 폴더의 마지막 이름, 새 탭 이름은 순서 번호다. 화면에는 `auto_label`(Claude 칸의 제목)을 보이고, 사이드에 포커스가 있어도 Claude 칸의 제목을 쓴다. 화면 코드는 `store.tabName()` 으로 읽는다.

## 칸 환경 변수

데몬은 칸 셸을 로그인 셸(`$SHELL -l`, 없으면 `/bin/sh -l`)로 띄우고 아래를 넣는다. 셸이 자기 설정을 읽은 뒤에도 칸 안에서 쓰는 명령(`shell/bin` 의 `claude`·`handler`)이 PATH 맨 앞에 오게 한다. zsh 는 `shell/zsh` 설정으로, bash 는 첫 `PROMPT_COMMAND` 로, fish 는 `-C` 로 한다. 물려받은 `FPATH` 는 로그인 셸에 넘기지 않는다. 셸이 켜질 때마다 자기 폴더를 덧붙여 값이 계속 길어지고, 값이 달라지면 zsh 가 완성 목록을 처음부터 다시 만들어 1초 넘게 걸린다.

| 변수 | 예 |
|---|---|
| `HANDLER_ENV` | `1` |
| `HANDLER_WORKSPACE_ID` | `w1` |
| `HANDLER_TAB_ID` | `w1:t1` |
| `HANDLER_PANE_ID` | `w1:p2` |
| `HANDLER_SOCKET_PATH` | `/Users/me/.config/handler/handler.sock` |
| `HANDLER_BIN_PATH` | `handler` CLI 경로(CLI 로 데몬을 띄웠을 때만) |
| `TERM`, `COLORTERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION` | `xterm-256color`, `truecolor`, `handler`, `0.2.0` |

데몬은 물려받은 환경에서 `HANDLER_*`·`HERDR_*` 를 모두 지운 뒤 `HANDLER_*` 를 새로 넣는다. 켜진 플러그인의 `[pane.env]` 도 더한다(`plugins/pane-additions.ts`). `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID` 등 자식 에이전트 표시 변수도 지운다.

## 세션 저장

구성이 바뀌면 0.5초 뒤 `~/.config/handler/session.json` 에 저장한다(`persist.ts`). 터미널에 입력이나 출력이 있는 동안은 2초마다, 6초 넘게 조용하면 10초마다 칸 셸의 지금 작업 폴더도 읽어 적는다. 파일은 임시 파일에 쓴 뒤 이름을 바꿔 덮는다.

데몬이 다시 뜨면 이 파일로 워크스페이스·탭·칸 구성과 ID 카운터를 되살린다. holder 가 칸 프로그램을 아직 돌리고 있으면 다시 붙고, 없으면 적어 둔 폴더에서 새 셸을 띄운다.

## 에이전트 상태

`packages/daemon/src/agent/` 가 칸마다 에이전트 종류와 상태를 정한다. 등록은 `methods/index.ts` 의 `installAgentTracker(daemon)` 한 줄이고, 데몬의 `paneInfoHooks`·`agentInfos`·`agentRuntimeSink` 자리에 붙는다.

| 파일 | 하는 일 |
|---|---|
| `manifests/*.toml`, `bundled.ts` | 화면 글로 에이전트를 알아보는 규칙 22개(출처와 라이선스는 `manifests/NOTICE.md`). `node scripts/gen-agent-manifests.mjs` 가 규칙과 Claude 훅(`hooks/handler-agent-state.sh`)을 `bundled.ts` 로 묶는다 |
| `regex.ts` | 규칙의 Rust 정규식을 JS `RegExp`(u 플래그)로 바꾼다. `\x{..}`→`\u{..}`, 앞머리 `(?i)`·`(?m)`·`(?s)`→플래그, `\A`·`\z`→경계 lookaround, `\w`·`\b`·`\d`→유니코드판, `.`→`[^\n]` |
| `manifest.ts` | 규칙 읽기·검사·영역(region)·평가·explain. 출처는 내장본 → 원격 캐시(`<상태 폴더>/agent-detection/remote/<종류>.toml`) → 로컬 덮어쓰기(`~/.config/handler/agent-detection/<종류>.toml`). 상태 폴더는 `~/.local/state/handler`(옛 이름 `handle` 폴더가 있으면 그 폴더), `HANDLER_CONFIG_DIR` 가 있으면 `<그 폴더>/state` |
| `manifest-update.ts` | 원격 카탈로그 받기. 주소는 `HANDLER_AGENT_DETECTION_MANIFEST_CATALOG_URL` 이고 기본값이 없다. 비어 있으면 `server.update_agent_manifests` 가 `agent_manifest_update_unavailable` 오류를 낸다 |
| `agents.ts` | 에이전트 24종 이름표와 프로세스 판별. Claude 는 `ps` 의 이름이 버전 번호(예 `2.1.346`)라 argv[0] 으로 판별한다. 환경 힌트는 `HANDLER_AGENT=<종류>` |
| `process.ts` | `ps` 로 칸 셸의 전경 그룹(`tpgid`), 그룹 프로세스(`-g`), 인자, 환경 힌트(`-E`)를 읽는다. 차례마다 칸 셸 전부를 `ps` 한 번으로 묻는다 |
| `detector.ts` | 감지 루프. 칸마다 300ms(idle 확인 중 100ms). 4초 넘게 입력과 출력이 없는 칸은 2초, 에이전트 없이 로그만 나오는 칸은 1초마다 보고, 조용하던 칸에 입력이나 출력이 오면 바로 본다. working→idle 은 100ms 마다 세 번 또는 700ms 확인, 에이전트를 찾은 뒤 3초 유예, 6번 놓쳐야 사라짐, Ctrl+Z 로 뒤로 간 에이전트는 유지. `terminal.title`(OSC 0/2)과 OSC 9;4 진행을 규칙의 `osc_title`·`osc_progress` 로 쓴다. 새 터미널은 차례마다 스스로 붙인다 |
| `terminal-state.ts` | 칸 하나의 판정: 화면 감지 결과, 훅 보고(`pane.report_agent`) 권한, 세션 보고, 해제, 이름, `agent start` 관리 단계, 공식 출처(`herdr:claude` 등) 규칙 |
| `tracker.ts` | 칸별 판정을 모아 `seen`(done = idle 인데 안 봄. 창이 `client.shown_panes.set` 으로 알린 칸만 본 것으로 치고, 알리지 않는 옛 창이면 고른 탭의 칸을 본 것으로 친다), `state_change_seq`·`completion_seq`, 이벤트(`pane_agent_detected`·`pane_agent_status_changed`), PaneInfo·AgentInfo 필드를 채운다. 탭·워크스페이스 상태는 `shared/src/status.ts` 의 `groupStatus`(blocked > working > 한도로 멈춤 > done > idle > unknown)가 이 값을 모은다. 보류한 칸은 빼고, 한도로 멈춘 상태가 이기면 `agent_limit` 를 함께 준다. 칸 판정을 PaneState 의 `agentName`·`managedAgentKind`·`agentSession`·`agentResume`·`agentUnseen` 에 적어 세션 파일에 남긴다 |
| `methods.ts` | `agent.*`, `pane.report_agent`·`report_agent_session`·`release_agent`·`clear_agent_authority`·`report_metadata`, `events.wait`, `server.agent_manifests`·`reload_agent_manifests`·`update_agent_manifests`, `integration.*` |
| `integration.ts` | `integration.*`. claude 만 설치·제거한다(`$CLAUDE_CONFIG_DIR` 또는 `~/.claude` 의 `hooks/handler-agent-state.sh` 와 `settings.json` 의 SessionStart 훅). 다른 16종은 목록에만 나온다 |
| `runtime-port.ts` | agent 칸(Agent SDK 런타임)과의 경계 |

agent 칸과 terminal 칸은 같은 값을 낸다. terminal 칸은 화면 감지로, agent 칸은 런타임이 `reportRuntimeStatus(paneId, {agent, status, sessionId, sessionStartSource})` 로 보고한 값으로 정한다. `agent.prompt`·`send_keys`·`read` 는 칸에 런타임이 있으면 런타임으로, 없으면 pty 로 보낸다. `agent.start` 는 kind 가 claude 면 칸 종류와 관계없이 `provider.start` 로 보내 GUI agent 칸으로 연다. 다른 kind 는 셸에 명령을 넣는다.

## Claude 칸

agent 칸은 터미널에 `claude` CLI 를 띄우지 않는다. 데몬이 칸마다 Claude Agent SDK(`@anthropic-ai/claude-agent-sdk`, 판은 `agent/claude-sdk.ts` 의 `CLAUDE_SDK`)의 스트리밍 입력 `query()` 를 하나 들고, 창은 SDK 메시지를 받아 대화·카드·입력창을 GUI 로 그린다(`packages/app/src/renderer/panes/agent/`). 데몬 쪽 코드는 `packages/daemon/src/agent/runtime/` 이다.

| 파일 | 하는 일 |
|---|---|
| `session.ts` | `AgentPaneSession`: 칸 하나의 SDK 세션. 입력 대기열, 메시지 기록, `canUseTool`·`onElicitation`·`onUserDialog` 대기 요청, 상태(starting·idle·working·blocked·exited), 키·글 입력, 되감기, `!` 셸 모드, 입력 기록(`~/.claude/history.jsonl`) |
| `host.ts` | `AgentPaneHost`: 칸 ID → 세션 표. `daemon.agentPanes` 에 들어가고 `agent.ui.*` 메서드를 등록한다. 추적기(`daemon.agentRuntimeSink`)에 `AgentRuntimeProvider` 로 붙어 상태를 보고하고 `agent.prompt`·`agent.read`·`agent.send_keys`·`agent.start` 를 받는다 |
| `claude-args.ts` | `claude` 명령 줄과 인자를 SDK 옵션으로 바꾼다(`--session-id`·`--resume`·`--fork-session`·`-c`·`--permission-mode`·`--dangerously-skip-permissions`·`--model`·`--effort`·`--fallback-model`·`--append-system-prompt`·`--system-prompt`·`--add-dir`·`--allowedTools`·`--disallowedTools`·`--settings`·`--agent`, 위치 인자는 첫 프롬프트). 모르는 옵션은 `invalid_request` |
| `render.ts` | 대화를 Claude Code 화면 글 모양(`> 사용자`, `⏺ 답`, `⏺ Bash(명령)`, `  ⎿  결과`, 「Do you want to proceed?」 와 `❯ 1. Yes` 선택지)으로 옮긴다. `pane.read`·`agent.read` 가 이 글을 낸다. 화면 글을 읽는 스크립트와 플러그인이 이 글을 쓴다 |
| `remote.ts` | `RemoteControl`: 칸 하나의 원격 제어 연결 상태와 실패 이유 문구 |
| `held-process.ts` | holder(데몬 밖 프로세스)가 맡은 claude 를 쓰는 경계 `ProcessHolder`. 구현은 `packages/daemon/src/holder/link.ts` |
| `activity.ts` | 마지막 답·질문의 첫머리(`agent_gist`), 하위 에이전트(`agent_helpers`), 멈춤 감지(`agent_stuck`) |
| `asked.ts` | 사람이 마지막으로 말한 뒤에 물은 것(`agent_asks`)과 지금 차례가 시작한 시각(`agent_since`) |
| `limit.ts` | 사용량 한도로 멈췄는지(`agent_limit`) 판정하고, 예약한 세션을 이어 갈 때가 됐는지 정한다 |
| `todos.ts` | 세션별 할 일 목록. `agent-todos/<세션 ID>.json` 에 저장 |
| `team-rules.ts` | 워크스페이스 지침과 플러그인이 더한 규칙을 이미 열린 세션에 넘길지 정한다. 무엇을 넘겼는지와 훅을 등록한 claude 의 PID 는 `agent-rules/<세션 ID>.json` 에 저장 |
| `report.ts` | 세션 복사본에게 보고서를 쓰게 해 `agent-reports/<칸 이름>-<시각>.md` 로 저장 |
| `transcript-memory.ts` | 복제할 때 읽은 기록 파일을 60초 들고 있다가, 다시 물으면 그 뒤에 늘어난 줄만 읽는다 |
| `executable.ts` | 엔진 실행 파일을 찾는다. `HANDLER_CLAUDE_EXECUTABLE` → 데몬 PATH(`HANDLER_SHELL_BIN` 과 shim 은 건너뜀) → `~/.local/bin/claude` 등. 못 찾으면 SDK 동봉본 |

세션 옵션: `systemPrompt: {type:'preset', preset:'claude_code'}`(생략하면 Claude Code 시스템 프롬프트가 아니다), `settingSources: ['user','project','local']`(훅·CLAUDE.md·스킬·권한·MCP 가 터미널 Claude Code 와 같다), `includePartialMessages`, `forwardSubagentText`, `enableFileCheckpointing`, `promptSuggestions`, `agentProgressSummaries`, `perTaskStopAffordance`. 새 세션은 데몬이 UUID 를 만들어 `sessionId` 로 넘기므로 세션 ID 를 바로 안다. 환경은 칸 셸과 같은 `paneEnvironment()` 에 `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`(이것이 있어야 `system/session_state_changed` 가 온다)을 더하고 PATH 에서 shim 폴더를 뺀다.

워크스페이스 지침과 플러그인이 더한 규칙(`talks.ts` 의 `rulesFor`)은 claude 를 띄울 때 시스템 프롬프트에 붙인다. 그 뒤에 바뀌거나 꺼진 것은 사람이 친 말의 `UserPromptSubmit` 훅에서 `additionalContext` 로 한 번 넘긴다(`session.ts` 의 `passRules`). 기록 파일에는 사용자 메시지가 아니라 `hook_additional_context` 첨부로 남는다. 대화가 요약되면 다음 말에 다시 넘긴다. claude 는 답을 못 받은 훅이 있을 때 훅 목록이 실린 `initialize` 를 다시 받으면 그 말을 막는다. 그래서 훅을 등록한 claude 의 PID 를 `agent-rules/<세션 ID>.json` 의 `hooked` 에 적어 두고, 데몬이 같은 claude 를 이어받을 때는 `initialize` 에서 훅 목록을 뺀다(`held-process.ts` 의 `withoutHooks`). 앞서 등록한 훅이 그대로 남아 새 데몬으로 온다. 밀린 출력에 있던 훅에는 빈 답을 보낸다(`hookAnswers`). 등록하는 훅의 종류나 순서를 바꾸면 `session.ts` 의 `hookedBy` 가 만드는 글도 함께 바꾼다. 그 글이 다른 claude 를 이어받으면 새 훅 목록을 보내고, claude 는 앞서 등록한 목록을 새 것으로 바꾼다. 밀린 출력에 훅이 있으면 이어받을 때는 보내지 않고, 차례가 끝나 밀린 말이 없을 때 `renewHooks` 가 SDK 의 `reinitialize()` 로 새 목록을 등록한다.

`--settings` 의 글과 훅을 끄는 설정은 명령줄에 남지 않게 표준 입력으로 보낸다(`settingsDelivery: 'initialize'`, `claude` 2.1.327 이상). 업데이트할 때 이어받는 claude 는 설정을 이미 들고 있고 받았다고 다시 답하지 않아서, 그때는 `'argv'` 로 둔다. `'initialize'` 로 두면 SDK 가 세션을 끝낸다.

칸이 agent 칸이 되는 길은 다섯이다.

1. `agent.ui.open {placement, ...}`: 새 칸(split·tab·workspace)을 agent 칸으로 연다.
2. `agent.start {kind:'claude', pane_id, args}`: 셸 칸을 agent 칸으로 바꾸고 `args` 를 SDK 옵션으로 연다.
3. `pane.send_input` 의 글이 `claude …` 명령이고 Enter 가 있으면(`daemon.claudeCommandHandler`, CLI `pane run`): 칸에 치지 않고 agent 칸으로 바꾼다(clone.sh).
4. 칸 셸에서 사람이 `claude` 를 치면 `packages/daemon/shell/bin/claude`(shim)가 `handler agent ui-open --pane $HANDLER_PANE_ID -- <인자>` → `agent.ui.convert` 를 부른다. `-p`·`--print`·`--version`·`--help`, `mcp`·`config`·`doctor` 등 하위 명령, 표준 입출력이 터미널이 아닐 때는 shim 폴더를 뺀 진짜 claude 를 exec 한다.
5. 데몬이 다시 뜰 때: `session.json` 에 agent 칸(`handler_kind: "agent"`, 없으면 공식 Claude 세션 ID 나 claude 재개 명령이 있는 칸)으로 저장된 칸을 `persist.ts` 의 `restoredKind()`가 agent 칸으로 되살리고, 엔진이 `--resume` 으로 같은 대화를 다시 연다. `session.resume_agents_on_restore` 가 false 면 지난 대화만 읽고 exited 로 두며, 글을 보내면 그때 연다. 칸마다 `startup_per_agent_delay_ms` 씩 늦춰 연다.

데몬은 칸마다 `PaneState.agentRun`(`session.json` 의 `handler_agent_run`)에 `{stopped, turn, tasks, queued}` 를 적어 둔다. `turn` 은 턴 도중이거나 승인 카드가 떠 있다는 뜻이고, `tasks` 는 돌고 있는 백그라운드 작업의 설명, `queued` 는 보냈지만 모델이 아직 읽지 않은 글과 그림이다. 다시 뜬 데몬은 이 값으로 끊긴 칸을 안다.

- `turn` 이거나 `tasks` 가 있으면 대화 기록에 끊김 표시(`system/informational`, `tag: handler_interrupted`)를 남긴다. 표시는 `agent-attachments/<세션 ID>.jsonl` 에 저장해 다음에 열 때도 보인다.
- `session.continue_interrupted_on_restore`(기본 true)가 켜져 있으면 이어서 하라는 사용자 메시지(「[Handler 자동 메시지]」로 시작)를 보낸다. 글은 `agent/runtime/interruption.ts` 에 있다. `queued` 는 그 뒤에 이어 보낸다. 꺼져 있으면 보내지 않고 끊김 표시에 글을 적는다. `resume_agents_on_restore` 가 false 면 표시만 남긴다.
- `stopped` 는 `agent.ui.close`(`/exit`)로 끝낸 칸이다. agent list 와 이름에서 빠지고, 데몬이 다시 떠도 끝난 채로 둔다. 글을 보내면 같은 대화로 열린다.

claude 프로세스는 holder 가 띄우고 stdin·stdout 을 연다. 데몬이 새 판으로 넘어가거나(`server.live_handoff`) 갑자기 죽어도 claude 는 계속 돈다. 다시 뜬 데몬은 칸마다 다음 순서로 붙는다.

1. `holder.has(칸 ID)` 가 참이면 끊긴 턴으로 보지 않고 바로 붙는다. 폴더 신뢰, `resume_agents_on_restore`, 시작 간격은 보지 않는다.
2. 대화 기록 파일을 읽고, `agentRun` 의 `turn` 과 `queued` 로 상태를 되살린다.
3. holder 가 쌓아 둔 stdout 을 차례로 처리한다. 기록 파일에서 이미 읽은 메시지는 uuid 로 걸러 두 번 넣지 않는다. 글자 조각(`stream_event`)은 풀지 않고 넘긴다. 마지막 사용자 메시지를 보낼 때 `mark()` 를 불러 그 앞의 출력은 holder 가 버린다.
4. 새 `query()` 를 열면서 `spawnClaudeCodeProcess` 가 도는 프로세스를 돌려준다. 기다리던 승인·질문 카드는 SDK 가 같은 요청 ID 로 다시 준다.

`server.stop` 으로 끄면 claude 에 SIGTERM 을 보내므로 다음에 뜰 때는 끊긴 턴으로 이어 간다. 넘기는 순간 떠 있던 MCP elicitation 카드와, `pane.send_text` 로 넣고 보내지 않은 글은 넘어가지 않는다.

`session.keep_agents_alive`(기본 false)를 켜면 데몬은 살아 있는데 claude 만 갑자기 꺼졌을 때 2초 뒤 같은 대화로 다시 띄운다. 하던 일이 있었으면 끊김 표시를 남기고 이어서 하라고 보낸다. 칸마다 6시간에 3번까지다.

세션 ID 는 `PaneState.agentSession = {source:'herdr:claude', agent:'claude', kind:'id', value}`, 다시 열 인자는 `agentResume.argv = ['claude','--resume',ID, '--model',…, '--effort',…, '--permission-mode',…]` 로 저장한다.

`pane.read`·`pane.send_text`·`pane.send_keys`·`pane.send_input` 은 agent 칸이면 세션으로 간다. `send_text` 의 `\r` 은 Enter, 키는 Enter(카드가 있으면 고른 선택지, 없으면 입력창 보내기)·Esc(카드 거절, 일하는 중이면 중단)·Up·Down·숫자(카드 선택지)·Ctrl+C·Backspace·Shift+Tab(권한 모드 순환)이다. `pane.read` 의 `detection` 은 `source: sdk`, 지금 상태, 떠 있는 카드를 낸다.

### 다른 에이전트의 대화 칸

Codex, Gemini 처럼 Claude 가 아닌 에이전트의 대화 칸은 `packages/daemon/src/agent/providers/` 가 맡는다. 터미널 화면을 읽지 않고 에이전트가 공식으로 내는 연결을 쓴다.

| 파일 | 하는 일 |
|---|---|
| `catalog.ts` | 에이전트 표. 실행 파일, 인자, 연결 종류, 로그인 명령, 설치 안내 주소를 한 줄에 적는다 |
| `packages/shared/src/agent-link.ts` | 연결이 지킬 약속. 플러그인도 이 타입으로 연결을 만든다. `acp-link.ts`(ACP), `codex-link.ts`(`codex app-server`), `pi-link.ts`(`pi --mode rpc`)가 지킨다 |
| `acp-extras.ts` | ACP 에 없는 그 에이전트만의 확장(Grok, Amp, Antigravity, Qwen Code, Kiro) |
| `agent-files.ts` | 에이전트마다 지시 파일과 설정 파일이 있는 자리 |
| `talk-writer.ts` | 연결이 받은 것을 Claude 칸과 같은 메시지 모양으로 바꾼다. 그래서 창은 한 가지 모양만 그린다 |
| `session.ts` | 대기 줄, 승인, 중단, 할 일, 이어 열기. 어느 연결이든 같다 |
| `panes.ts` | 칸을 열고 닫고 저장한다. `host.ts` 가 이 칸들의 `agent.ui.*` 요청을 여기로 넘긴다 |

ACP 를 지원하는 에이전트를 더하려면 `agents.ts` 에 이름을, `packages/shared/src/agent-names.ts` 에 화면 이름을, `catalog.ts` 에 한 줄을 더한다.

에이전트마다 할 수 있는 일이 다르다. 기능 이름은 `packages/shared/src/agent-features.ts` 한 곳에 있다. 연결은 기능을 따로 선언하지 않는다. `AgentLink` 에 그 일을 하는 함수가 있으면 기능이 켜지고, `session.ts` 의 `features` 가 그것을 `AgentUiState.features` 로 낸다. Claude 칸도 같은 값을 낸다. 창과 터미널 화면은 어느 에이전트인지 묻지 않고 `agentCan(state, 기능)` 을 묻는다. 데몬은 `agent/desk.ts` 로 칸의 주인을 찾아 부르고, 그 칸에 없는 요청에는 `unsupported` 로 답한다.

거절할 때 쓴 글은 에이전트가 일하는 중에 말을 읽을 수 있으면 먼저 넣고 거절한다. 읽을 수 없으면 거절한 뒤 대기 줄 맨 앞에 둔다. 답까지 멈추는 거절이면 언제나 대기 줄 맨 앞에 두고 멈춘 뒤에 보낸다. 대화에 남기지 않고 묻기(`/btw`, `/report`)는 대화를 복제해 묻고 복제한 것을 지운다. 이때 온 승인은 모두 거절한다. Codex 의 되돌리기는 그 메시지 앞까지만 담은 새 대화를 만들어 옮긴다. 파일은 되돌리지 않는다. 답하는 도중에 끼워 넣은 말과 압축은 에이전트가 세는 차례에 들지 않으므로 빼고 센다. 대화를 다시 열 때 말에 번호를 붙이지 않는 에이전트는 글 조각 하나를 말 하나로 본다. 에이전트의 `/` 명령은 글 맨 앞에 와야 하므로 지침과 메모를 붙이지 않고 그대로 보낸다. 워크스페이스 지침이 바뀌면 다음 말에 한 번 붙인다. 그림을 돌려주지 않는 에이전트가 있어 ACP 칸에 붙인 그림은 `<세션>/agent-pictures` 에 30일 둔다. 승인 카드에는 에이전트가 준 선택지(`AgentUiRequest.choices`)가 그대로 나온다. Codex 는 명령과 파일 수정마다 묻는 방식으로 연다. 답하는 중에 실행 방식을 바꾸면 그 답은 앞 방식으로 끝난다(`turn_mode`). 그 사이에 보낸 말은 하던 답에 붙이지 않고 다음 답으로 보낸다.

승인 카드에는 명령과 인자, 실행 폴더, 고칠 파일과 내용이 모두 나온다. 아는 자리에 들지 않는 값은 받은 그대로 카드에 붙인다(`acp-tools.ts` 의 `rest`).

승인을 받을지는 에이전트가 정한다. Pi 는 확장이 물을 때만 묻고 나머지 명령과 수정은 묻지 않고 실행한다. ACP 에이전트도 자기 설정에 따라 묻지 않을 수 있다. 고를 실행 방식이 없는 칸은 `AgentUiState` 의 `approval` 로 알리고, 창은 상태 줄에 「묻지 않고 실행」이나 「승인은 … 설정대로」를 늘 보인다.

에이전트가 보낸 메시지 하나를 풀다가 난 오류는 그 칸에만 알리고 오류 기록에 남긴다. 연결은 끊지 않는다.

칸의 에이전트, 대화 번호, 모델, 실행 방식은 `session.json` 의 `handler_agent_chat` 에 저장한다. 다시 열 때 에이전트에게 앞 대화를 받아 그린다. Handler 가 다시 켜지면 하던 답은 끊기고, 보내지 못한 말은 입력칸으로 돌아온다. 앞 대화를 이어 열지 못하는 에이전트는 새 대화로 연다.

실행 파일이 없으면 설치 안내를 보인다. 본체는 있고 연결 프로그램만 없는 에이전트(Amp, Letta Code)는 터미널 칸으로 연다. `handler agent start --kind <종류>` 는 herdr 처럼 터미널 칸에서 띄우고, `--view chat` 을 주면 대화 칸으로 연다. `--kind claude` 는 늘 대화 칸이다.

에이전트마다 되는 것의 표는 `scripts/fixtures/agents/parity.json` 에 있다. `scripts/smoke-agent-parity.mjs` 는 에이전트마다 가짜 서버를 띄워 표의 「됨」을 모두 해 보고, 표와 다르거나 오간 메시지가 공개 스키마와 다르면 실패한다. `docs/agents.md` 는 `node scripts/agent-table.mjs` 가 이 표에서 만든다.

시험은 `providers/fake/` 의 가짜 서버로도 한다. `scripts/smoke-agent-kinds.mjs` 는 데몬까지, `scripts/e2e-agent-kinds.mjs` 는 창까지 본다.

### `agent.ui.*` 메서드와 이벤트

타입과 이름 상수는 `packages/shared/src/agent-pane.ts`(`AGENT_UI_METHODS`, `AGENT_UI_EVENTS`, `AGENT_UI_CONTROL_OPS`).

| 메서드 | params | 결과 |
|---|---|---|
| `agent.ui.open` | placement, target_pane_id, workspace_id, direction, ratio, focus, cwd, label, model, effort, permission_mode, resume, fork_session, session_id, prompt | `agent_ui_opened` {pane} |
| `agent.ui.convert` | pane_id, argv(claude 뒤 인자) | `pane_info` |
| `agent.ui.history` | pane_id, pictures? | `agent_history` {messages[{seq,message}], state, requests}. `pictures` 가 `"later"` 면 도구 결과의 그림 자리에 `source: {type: "later", media_type, message, index, width?, height?, at?}` 를 넣는다. `agent.ui.earlier` 도 같다 |
| `agent.ui.send` | pane_id, text, images?, priority? | ok. 일하는 중이면 바로 SDK 에 넘기고, 모델이 읽을 때까지 `state.queued` 에 둔다. `priority` 가 없거나 `next` 면 도구 사이에 끼워 넣고, `now` 면 답을 끊고 보내고(도구 실행 중이면 도구가 끝난 뒤), `later` 면 턴이 끝난 뒤 보낸다. `!` 로 시작하면 셸 모드 |
| `agent.ui.todos` | pane_id | `agent_todos` {list{items[{id,text,status,source,created_at,sent_at?,done_at?}], auto}}. status 는 proposed·todo·sent·done |
| `agent.ui.todo` | pane_id, op | `agent_todos`. op 는 `{add}`·`{remove}`·`{edit:{id,text}}`·`{approve}`·`{move:{id,to}}`·`{done}`·`{send_next:true}`·`{send_now}`·`{auto}` 가운데 하나. 일하는 중의 `send_next` 는 `later` 로 줄 선다. `auto`(기본 꺼짐)면 턴이 끝날 때마다 하나씩 보내고, 중단하거나 오류로 끝난 턴이면 꺼진다. 보낸 항목은 다음 사용자 메시지가 갈 때 done 이 된다. Claude 답의 줄 머리에 있는 `[todo]`·`[proposal]` 은 proposed 로 들어간다 |
| `agent.ui.report` | pane_id | `agent_report` {path, text(마크다운)}. 세션 복사본이 Read·Glob·Grep 만 써서 쓴다. 훅과 MCP 는 끄고 본 대화에는 남기지 않는다. 다 쓸 때까지 응답하지 않는다. 오류는 `agent_report_busy`·`agent_report_failed` |
| `agent.ui.draft` | pane_id, text, mode(replace·append) | ok. 이벤트 `agent_draft` |
| `agent.ui.respond` | pane_id, request_id, result(PermissionResult·ElicitationResult·UserDialogResult) | ok |
| `agent.ui.interrupt` / `close` | pane_id | ok |
| `agent.ui.set_model` / `set_effort` / `set_permission_mode` | pane_id, model / effort / mode | ok |
| `agent.ui.set_profile` | pane_id, profile, force? | ok. 같은 대화를 그 프로필로 다시 연다. 프로필은 플러그인이 `registerClaudeProfiles` 로 주는 것이라 그런 플러그인이 없으면 `profile_not_found` 다. 일하는 중이거나 승인을 기다리면 `agent_busy`, 백그라운드 작업이 돌면 `force` 없이는 `agent_tasks_running`(글에 작업 이름)이다. 지금 프로필은 `state.profile` 이고 `agent.ui.open` 도 `profile` 을 받는다. 복제한 칸은 원본의 프로필을 물려받고, 데몬을 다시 띄워도 남는다 |
| `agent.ui.remote` | pane_id, enabled | `agent_remote` {remote{status, url, name, reason}}. 원격 제어를 켜거나 끈다. status 는 off·connecting·on·lost·failed 이고 바뀌면 `agent_state` 의 `state.remote` 로 온다. 켜지 못하면 오류가 아니라 `failed` 와 한국어 이유로 답한다 |
| `agent.ui.remote_all` | enabled | `agent_remote_all` {changed, failed}. 떠 있는 Claude 칸을 하나씩 모두 켜거나 끈다 |
| `agent.ui.commands` | pane_id | `agent_commands` {commands, models} |
| `agent.ui.unqueue` | pane_id | `agent_unqueued` {texts, images}. 아직 모델이 읽지 않은 글과 그림을 되찾는다 |
| `agent.ui.rewind` | pane_id, user_message_uuid, mode?(both·conversation·code), text?, typed? | ok {draft?}. `draft` 는 Claude 가 아닌 칸에서 입력창에 돌려줄 글이다. 답하는 도중에 끼워 넣은 말이면 그 차례의 앞 말을 함께 담는다. 기록 파일의 그 메시지 `parentUuid` 에서 `resumeSessionAt` 으로 다시 열고, `both` 면 `rewindFiles` 도 부르고, 그 글을 입력창으로 되돌린다. `text` 를 주면 입력창을 건드리지 않고 그 글을 원래 메시지의 그림과 함께 이어서 보낸다. 압축 전 메시지면 `forkSession` 으로 그 앞까지 새 세션에 복사해 연다 |
| `agent.ui.files` | pane_id, query, limit | `agent_files`(다운로드 폴더의 최근 파일은 `downloaded_at` 이 붙어 앞에 온다) |
| `agent.ui.input_history` | pane_id, limit | `agent_input_history` |
| `agent.ui.trust` | pane_id, accept | ok. 폴더 신뢰 전에는 세션을 열지 않는다(state.trust_required) |
| `agent.ui.sessions` | pane_id | `agent_sessions` (SDK `listSessions`) |
| `agent.ui.resume` | pane_id, session_id, fork_session | ok. 같은 칸에서 다른 세션으로 바꿔 연다 |
| `agent.ui.recent_folders` | cwd?, limit?(기본 40) | `agent_folders` {cwd, folders[{path, name, last_used, repo, worktree}]}. Claude 세션 기록과 열린 칸의 폴더를 최근 순으로 준다. 없어진 폴더는 뺀다. `cwd` 를 주면 그 폴더가 맨 앞이다 |
| `agent.ui.fork_info` | pane_id, message_uuid? | `agent_fork_info` {info{session_id, name, label, cwd, model, effort, permission_mode, draft, busy, prompts, last, left, left_text}}. 지금 복제하면 어디까지 넘어가고 무엇이 남는지 알려 준다. 아무것도 만들지 않는다 |
| `agent.ui.fork` | pane_id, placement(right·down·tab), message_uuid?, focus?, label?, prompt? | `agent_ui_forked` {pane, session_id, source_session_id, info}. 세션을 복제해 새 칸에 연다. 끝난 메시지 위치(`resumeSessionAt`)를 정해 `forkSession` 으로 열고, 결과가 없는 도구 실행은 뺀다. `message_uuid` 가 요청이면 그 앞까지 넘기고 그 글을 `agent_history.opening_draft` 로 주고, 답이면 그 답까지 넘긴다. 압축 앞의 메시지는 SDK `forkSession(upToMessageId)` 로 기록 파일을 새로 만든다. 대화 기록에 `tag: "handler_forked"` 표시를 남긴다 |
| `agent.ui.control` | pane_id, op, args | `agent_control` {result}. op 는 Query 메서드 이름 |
| `agent.ui.attach_image` | pane_id, path, caption | `agent_image_attached` {uuid, path}. 그림(png·jpg·gif·webp, 20MB 이하)을 데이터 폴더 `agent-attachments/files/` 에 복사하고 `agent-attachments/<세션 ID>.jsonl` 에 적어 대화 기록에 `handler_image` 항목으로 넣는다. Claude 의 대화 맥락에는 넣지 않는다. 재시작 뒤에도 넣을 때 마지막이던 user·assistant 메시지 뒤에 나온다 |
| `agent.ui.image` | pane_id, uuid, tool_use_id?, index?, at? | `agent_image` {media_type, data}. 없으면 `image_not_found`. 나중에 받을 도구 결과 그림은 `uuid` 에 `message` 를, `tool_use_id` 에 그 결과의 ID 를 넣고 `index`·`at` 를 그대로 돌려준다 |
| `agent.ui.rate_limits` | pane_id | `agent_rate_limits` {windows{five_hour, seven_day: {used_percentage, resets_at}}}. 그 칸의 프로필이 가장 최근에 받은 한도 값 |
| `agent.ui.limit_resume` | pane_id, on | ok. 한도로 멈춘 칸을 한도가 풀리면 이어서 하게 하거나(`on: true`) 취소한다. 한도로 멈춘 칸이 아니면 `agent_not_limited` |
| `agent.ui.usage` | (없음) | `agent_ui_usage` {sessions[{pane_id, session_id, model, total_cost_usd, model_usage}], rate_limit, account}. SDK result 의 비용·모델 사용량은 한 query 안에서 누적값이라 마지막 값을 쓰고, query 를 다시 열면 앞의 값에 더한다. 데몬 재시작 전 비용은 0 부터 다시 계산한다 |

이벤트: `agent_message` {pane_id, seq, message(SDK 메시지 그대로, stream_event 포함)}, `agent_request` {pane_id, request}, `agent_request_resolved` {pane_id, request_id, by}, `agent_state` {pane_id, state}, `agent_draft` {pane_id, text, mode}, `agent_todos` {pane_id, list}.

agent 칸의 `PaneInfo` 에는 다음이 더 실리고, 바뀌면 `pane_updated` 가 나간다. 값이 없으면 필드가 빠진다.

- `agent_gist`: 카드가 떠 있으면 그 질문, 아니면 마지막 답의 첫머리(140자). 표, 목록 기호, 결과 파일 줄, 플러그인이 `registerTalkPatterns` 의 `routine` 으로 알린 말은 뺀다. 일하는 동안에는 이번 차례에 나온 말만 쓰고, 새 말이 나올 때마다 바꾼다.
- `agent_asks`: 사람의 답을 기다리는 질문 목록 `[{id, uuid, text, line, at}]`. `id` 와 `at` 은 처음 물은 답의 것이고, `uuid`·`text`·`line` 은 마지막으로 물은 답의 것이다. `text` 는 끝 문단 전체, `line` 은 물은 문장이다. 인용을 달아 답한 질문은 하나씩 빠지고, 인용 없이 말하면 모두 빠진다.
- `agent_requests`: 답하지 않은 승인·고르기 창 `[{id, tool, text}]`. 먼저 뜬 것이 앞이고, `id` 는 `agent_request` 이벤트의 요청 ID 다.
- `agent_since`: 일하는 중이면 지금 차례가 시작한 시각. 뒤에서만 돌면 가장 먼저 시작한 작업의 시각.
- `agent_step`: 답을 쓰는 중이고 할 일 목록에 하는 중인 것이 있으면 그 글과 `(끝난 수/전체)`.
- `agent_limit`: 사용량 한도로 멈춰 있으면 `{kind, resets_at, resume}`. `kind` 는 SDK 의 한도 종류(`five_hour`·`seven_day`·`overage` 등), `resets_at` 은 풀리는 시각(unix 초), `resume` 은 풀리면 이어서 하도록 예약했는지다. `agent_status` 는 바뀌지 않고 `idle`·`done` 그대로다. `agent get`·`agent list` 에도 같은 필드가 나온다.
- `agent_helpers`: 하위 에이전트와 백그라운드 작업 `{id, name, kind, status, background}`. 끝난 것은 다음 사용자 메시지가 갈 때 빠진다. `agent.ui` 상태의 `helpers` 와 같다.
- `agent_stuck`: 일하는 중에 같은 도구를 같은 입력으로 5번 잇달아 부르면 `{kind:"repeat", tool, count}`, 메시지가 30분 없으면 `{kind:"quiet", since}`.

## 화면이 쓰는 데몬 메서드 `ext.*`

창의 화면 코드는 Node 를 쓰지 않으므로 파일·git·대화 기록을 데몬에 물어 받는다. 코드는 `packages/daemon/src/ext/`, 등록은 `ext/register.ts` 에 있다. 결과 `type` 은 `ext_…` 다.

| 메서드 | 하는 일 | 쓰는 화면 |
|---|---|---|
| `ext.fs.tree {root, ignored?}` | 폴더 파일 목록. git 저장소면 `git ls-files -co --exclude-standard` | 파일 뷰어, 문서 검토 |
| `ext.fs.read {path, max_bytes?}` | 파일 내용(2MB, 바이너리 판정) | 파일 뷰어, 문서 검토 |
| `ext.fs.write` | 파일 저장. 화면이 읽은 글과 디스크를 비교해 다르면 저장하지 않고 차이와 합친 글을 돌려준다(`ext/save.ts`) | 사이드의 폴더 |
| `ext.fs.search {root, query, limit?, ignored?, timeout_ms?, search_id?}` | 내용 검색(smartcase, 2000줄까지). git 저장소는 `git grep`, 나머지는 `rg` 로 모든 하위 폴더를 찾는다. 줄 수를 넘으면 `truncated`, 60초 안에 끝나지 않으면 `stopped`, `ext.fs.search.stop {search_id}` 으로 멈추면 `cancelled` 다. 결과는 경로와 줄 순서다 | 검색 화면, 파일 뷰어 `s` |
| `ext.fs.complete {prefix, cwd}` | 폴더 이름 완성 | 파일 뷰어 경로 입력 창 |
| `ext.git.status {root, base: head\|merge-base}` | 파일별 M·A·D·? 와 기준(main·master·origin/main·origin/master 의 merge-base) | 파일 뷰어 |
| `ext.git.diff`, `ext.git.workdiff`, `ext.git.worktrees` | 파일 diff, 커밋 안 한 변경 전체, worktree 목록 | 파일 뷰어, 사이드의 「변경」 |
| `ext.pane.activity` | 칸마다 마지막으로 움직인 때, 상태가 바뀐 때, 기다리는 승인 | 대시보드 |
| `ext.agent.replies {pane_id\|path}` | 칸 세션의 최근 답(사람 질문 사이 assistant 글) | 사이드의 검토 화면 |
| `ext.agent.flow {pane_id\|path}` | 본 에이전트·하위 에이전트(`<세션>/subagents/`)·도구 호출 | 플러그인 |
| `ext.agent.sessions {cwd?, limit?}` | `~/.claude/projects` 의 최근 세션(파일 앞 128KB·뒤 256KB만 읽음) | 검색 |
| `ext.conversation.search {query, session_id?, limit?, hits?, kept?}` | 대화 기록에서 찾기. 색인으로 찾고(`docs/internals.md` 「검색 색인」), 색인이 없거나 `session_id` 의 기록이 색인보다 새로우면 `rg` 로 찾는다. 결과의 `agent` 가 대화를 한 에이전트, `opens` 가 이어 열 수 있는지다. `kept` 로 파일에 둔 대화(`files`)와 데이터베이스에 둔 대화(`databases`)를 따로 찾는다 | 검색 화면 |
| `ext.conversation.read {path, session_id, at?, near?}` | 대화 하나의 메시지 400개. `near` 로 찾은 글을 주면 그 둘레를, 없으면 마지막을 준다 | 검색 화면 |
| `ext.usage.claude {refresh?}` | 세션이 받은 한도 값과, 플러그인이 `registerUsageSource` 로 준 자료 가운데 나중 것 읽기 | 대시보드, 사용량 화면 |
| `ext.pane.talk {pane_id, count?}` | 대화 칸의 마지막 말과 도구, 기다리는 승인 | 검색 화면의 미리보기 |
| `ext.pane.ages {pane_ids}` | 칸 전경 프로세스 실행 시간 | 퍼지 이동 |

칸 세션은 `PaneState.agentSession`(`kind: id|path`)으로 찾고, 없으면 칸 폴더의 가장 최근 대화 기록을 쓴다. 플러그인 칸 화면 인자(`params`)에 `cwd` 를 넣으면 데몬이 플러그인 폴더로 덮어쓰므로 다른 이름(`scope_cwd` 등)을 쓴다.

## 확장 지점

- **메서드**: `Daemon.registerMethods({"이름": (params, ctx) => 결과})` 로 등록하면 두 소켓에서 모두 쓸 수 있다. 오류는 `throw new ApiFailure(code, message)` 로 낸다.
- **이벤트**: 데몬이 낸 이벤트는 구독·창·플러그인이 같은 흐름으로 받는다.
- **칸 렌더러**: `panes/registry.ts` 의 `registerPaneRenderer(kind, factory)`.
- **가운데 화면**: `screens.ts` 의 `registerScreen(이름, …)`.
- **플러그인**: 데몬 안에 플러그인 코드를 불러들이지 않고 프로세스로 돌린다. 플러그인이 데몬을 죽이지 않게 하려는 것이다. 형식과 붙일 수 있는 자리는 [plugins.ko.md](plugins.ko.md) 에 있다.

## 알아 둘 것

- node-pty 사전 빌드의 `spawn-helper` 는 실행 권한 없이 설치된다. 권한이 없으면 칸 셸이 `posix_spawnp failed` 로 뜨지 않으므로 루트 `package.json` 의 `postinstall` 이 권한을 준다. npm 은 `allowScripts` 에 적힌 판의 설치 스크립트만 돌리므로, node-pty 판을 바꾸면 그 줄도 바꾼다.
- 칸 셸을 띄우지 못하면 칸을 지우지 않고 이유를 `PaneInfo.restore_error` 에 넣는다. 화면은 이유와 「다시 열기」를 보인다.
- 화면 묶음에서 `@handler/shared` 의 값을 가져오면 Node 모듈이 묶음에 들어가 빌드가 깨진다. `import type` 으로 쓰거나 `@handler/shared/quote` 처럼 나눠 둔 입구로 가져온다.

# 문제 해결

[English](troubleshooting.md) · 한국어

## 먼저 볼 것

```sh
handler --version
handler status
handler config check
```

`handler status` 는 데몬이 도는지 보여 주고, `handler config check` 는 `config.toml` 에 틀린 곳이 있는지 찾는다.

| 기록 | 어디 |
|---|---|
| 데몬 기록 | `~/.config/handler/daemon.log` |
| 오류 | `~/.config/handler/errors.jsonl` |
| 같은 오류와 지난 알림 | 설정의 「알림과 오류 기록」 |

기록에는 경로와 작업하던 글이 들어 있을 수 있다. 남에게 보내기 전에 읽어 본다.

## 설치하고 켜기

### macOS 가 확인할 수 없는 앱이라고 하거나 「Windows의 PC 보호」 창이 뜬다

Apple 과 Microsoft 의 인증서로 서명하지 않아서다. 받은 파일이 릴리스의 `SHA256SUMS` 와 같은지 본 뒤 [설치하기](../README.ko.md#설치하기)대로 연다.

### 새 판을 설치할 때마다 macOS 가 권한을 다시 묻는다

macOS 는 서명을 보고 권한을 기억하는데, 내려받은 앱은 판마다 서명이 다르다. 소스에서 만들어 쓴다면 `npm run signing` 을 한 번 돌린다. 그 뒤로 만든 앱은 같은 인증서로 서명되어 다시 묻지 않는다.

### `handler` 명령을 찾을 수 없다

- **Windows, Linux**: 터미널을 새로 연다. 설치할 때 열려 있던 터미널은 아직 이 명령을 모른다.
- **Windows zip**: Handler 의 칸 밖에서는 `handler` 명령을 쓸 수 없다. exe 로 설치한다.
- **macOS**: [설치하기](../README.ko.md#설치하기)에 적힌 대로 명령을 한 번 이어 준다.
- macOS 와 AppImage 에서는 `~/.local/bin` 이 `PATH` 에 있어야 한다.

### Linux 에서 앱이 켜지지 않는다

glibc 2.28 이상이 있어야 하고, Alpine 처럼 musl 을 쓰는 배포판에서는 돌지 않는다. `ldd --version` 으로 확인한다.

### AppImage 가 Chromium 샌드박스 없이 돈다

Ubuntu 24.04 처럼 사용자 이름공간을 막아 둔 배포판이다. 샌드박스를 켜 두려면 deb 로 설치한다.

## Claude 대화

### 「claude 명령이 없습니다」

[Claude Code](https://code.claude.com/docs) 2.1.327 이상을 설치하고 칸을 다시 연다. Handler 는 `PATH`, `~/.local/bin/claude`, `~/.claude/local/claude` 차례로 찾는다.

### Agent SDK 를 받으라고 하거나 받지 못한다

「Agent SDK 받기」를 누르거나 `handler claude-sdk install` 을 돌린다. SDK 는 npm 에서 받는다. npm 이 막힌 곳이면 `HANDLER_NPM_REGISTRY` 에 다른 npm 서버의 주소를 적는다. 받은 파일의 해시가 Handler 소스에 적힌 것과 다르면 버린다. 중간 서버가 패키지를 바꾸면 그럴 수 있다.

### Claude 가 로그인하지 않았다고 한다

Handler 에는 로그인 화면이 없다. 터미널에서 `claude` 를 켜서 거기서는 답하는지 본다. 어떤 로그인을 쓰는지는 [Claude 로그인](../README.ko.md#claude-로그인)에 있다.

### 다른 에이전트가 열리지 않거나 이상하게 돈다

먼저 터미널에서 그 에이전트를 설치하고 로그인한다. 실제 프로그램으로 시험한 것은 Claude 뿐이다. 겪은 일을 에이전트의 이름, 버전과 함께 [알려 주면](https://github.com/jinhyeokfang/handler/issues/new?template=bug.yml) 도움이 된다.

## 칸과 데몬

### 칸이 멈추고 「다시 열기」가 나온다

칸의 프로그램을 맡은 프로세스가 꺼졌거나 셸이 뜨지 못했다. 까닭은 칸에 나온다. 「다시 열기」를 누르면 셸을 새로 켜거나 같은 대화를 이어 연다. 자꾸 되풀이되면 `daemon.log` 의 끝을 본다.

### 창이 붙지 못하거나 무언가 멈춰 있다

`handler server stop` 은 데몬을 끄고 **칸에서 돌던 프로그램도 모두 끝낸다.** 그 뒤에 Handler 를 다시 켜면 워크스페이스, 탭, Claude 대화가 돌아온다.

### 개발용으로 따로 띄운 것이 소켓을 열지 못한다

소켓 경로가 104바이트를 넘으면 macOS 가 열지 못한다. `HANDLER_CONFIG_DIR` 에 `/tmp/handler-dev` 처럼 짧은 경로를 준다.

## 새 판

### 「새 버전을 찾을 주소가 없습니다」

주소를 정하기 전에는 Handler 가 새 판을 찾으러 어디에도 접속하지 않는다. 이 저장소에서 받으려면 `~/.config/handler/config.toml` 에 적는다. `[update]` 절이 이미 있으면 그 안에 `releases` 줄만 더한다.

```toml
[update]
releases = "https://api.github.com/repos/jinhyeokfang/handler/releases"
```

`handler server reload-config` 를 돌린 뒤 메뉴의 「업데이트」를 누른다. 새 파일을 내려받아 덮어 설치하고 다시 켜도 된다. deb 와 Windows zip 은 늘 이렇게 바꾼다.

## 그래도 안 되면

[SUPPORT.md](../SUPPORT.md) 에 물어볼 곳이 있다.

# 서버에서 돌리기

[English](server.md) · 한국어

집이나 회사에 늘 켜 두는 컴퓨터에서 창 없이 돌리고, 폰이나 다른 컴퓨터에서 ssh 로 붙어 쓸 수 있다. 네트워크 포트는 열지 않는다. 서버에 ssh 로 들어올 수 있는 사람만 쓴다.

리눅스(x64, arm64, glibc 2.28 이상)와 macOS 에서 돈다. Alpine 처럼 musl 을 쓰는 리눅스에서는 돌지 않는다. Ubuntu(x64)와 Amazon Linux 2023(arm64)에서 시험했다. Handler 는 메모리를 200MB 쯤 쓰고, Claude Code 는 따로 4GB 이상을 권한다.

## 설치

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

새 판으로 바꿀 때도 새 묶음을 서버에 두고 같은 줄을 실행한다. 리눅스에서는 `config.toml` 의 `[update]` 에 있는 `releases` 에 `https://api.github.com/repos/jinhyeokfang/handler/releases` 를 적어 두고 `handler update` 로 받아서 바꿀 수도 있다. 이 값은 처음에 비어 있다. macOS 서버용 묶음은 릴리스에 없다. 어느 쪽이든 돌던 명령과 대화는 끊기지 않는다.

## 서버의 Claude 준비

서버에 [Claude Code](https://code.claude.com/docs) 를 설치하고, [Claude 로그인](../README.ko.md#claude-로그인)대로 API 키나 클라우드 제공자를 정한다. 브라우저가 없는 서버에서 `claude auth login` 으로 로그인할 때는 나온 주소를 폰이나 다른 컴퓨터의 브라우저에서 열고, 받은 코드를 서버 터미널에 붙여 넣는다. 다른 에이전트는 저마다의 로그인 명령을 쓴다.

## 폰에서 붙기

ssh 앱으로 서버에 들어가 `handler` 를 치면 터미널 안에 전체 화면이 뜬다. 좁은 화면에서는 한 칸씩 보인다. 앱을 닫거나 연결이 끊겨도 서버의 일은 계속 돈다.

herdr 의 휴대폰 앱으로도 붙을 수 있게 만들었다. 컴퓨터에서 `handler phone on` 을 실행한 뒤 앱에 그 컴퓨터를 더한다. 진짜 앱으로는 아직 확인하지 못했다. 순서는 [phone.ko.md](phone.ko.md) 에 있다.

## 다른 컴퓨터의 창에서 붙기

`handler machine add <ssh 주소>` 로 서버를 더하면 서버의 워크스페이스가 지금 컴퓨터의 창에 함께 나온다. 서버만 따로 열려면 `handler --remote <ssh 주소>` 를 쓴다. 둘 다 잇는 방법을 마지막으로 바꾼 뒤로는 아직 진짜 ssh 로 확인하지 못했다. 윈도에서 연결할 때 상대는 맥이나 리눅스여야 하고 `perl` 이 있어야 한다. `handler machine add` 로 더한 컴퓨터에는 ssh 키로만 들어간다. 비밀번호로 한 로그인을 윈도에서는 이어 쓸 수 없기 때문이다. 처음에는 터미널에서 `ssh <ssh 주소>` 로 한 번 들어가 상대의 키를 확인한다. 윈도에서는 아직 돌려 보지 못했다.

창에서만 받는 플러그인 기능(`windowOnly`)은 서버에서 거절한다. 부른 쪽이 사람이 보는 창인지 서버가 확인할 수 없어서다.

## 백업

세 폴더를 복사해 둔다.

- `~/.config/handler`: 설정, 워크스페이스와 탭, 플러그인
- `~/.local/state/handler`: 플러그인이 쌓은 자료. 메모 등
- `~/.claude/projects`: Claude 대화

로그인 정보는 백업에서 뺀다. `~/.claude/.credentials.json` 은 옮기지 않는다. 플러그인이 `~/.config/handler` 나 `~/.local/state/handler/plugins` 에 로그인 정보를 두는지도 확인한다.

## 지우기

```sh
handler server uninstall
```

프로그램과 자동 시작 등록을 지우고 돌던 세션을 끝낸다. 설정과 대화는 남는다. 설정까지 지우려면 `~/.config/handler` 와 `~/.local/state/handler` 를 지운다. 두 폴더에 로그인 정보가 있을 수 있으니 서버를 넘기기 전에는 꼭 지운다.

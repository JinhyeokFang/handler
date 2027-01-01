# 휴대폰의 herdr 앱으로 쓰기

[herdr 의 휴대폰 앱](https://herdr.dev/mobile)(iPhone, iPad, Android)으로 Handler 의 워크스페이스와 탭, 터미널, Claude 대화를 볼 수 있게 한다. 앱은 ssh 로 컴퓨터에 들어와 `herdr-core` 라는 명령과 말한다. Handler 가 같은 규격으로 대신 답한다.

아직 진짜 휴대폰 앱으로 확인하지 못했다. 앱이 보내는 명령 줄과 첫 요청은 herdr 의 공개 이슈에서 확인했고, 그 차례대로 보내는 시험은 통과했다. 앱 1.0.9 를 기준으로 만들었다. 앱 없이 쓰려면 ssh 앱으로 들어가 `handler` 를 친다.

## 붙이는 순서

1. 컴퓨터가 ssh 를 받게 한다. macOS 는 시스템 설정 → 일반 → 공유 → 「원격 로그인」을 켠다. 리눅스는 OpenSSH 서버를 켠다.
2. 컴퓨터에서 `handler phone on` 을 실행한다. 앱이 찾는 `~/.local/bin/herdr-core` 가 생긴다. herdr 의 진짜 `herdr-core` 가 이미 있으면 그대로 두고 그 자리를 알려 준다.
3. 휴대폰과 컴퓨터가 서로 닿는지 본다. 집 밖에서 쓰려면 VPN 처럼 ssh 로 닿는 길이 있어야 한다. Handler 는 네트워크 포트를 열지 않는다.
4. herdr 앱에서 컴퓨터를 더한다. 주소와 사용자 이름은 ssh 로 들어갈 때 쓰는 것을 적는다. 앱이 만든 키를 컴퓨터의 `~/.ssh/authorized_keys` 에 넣는다.

`handler phone status` 는 켜져 있는지 알려 주고, `handler phone off` 는 만든 것을 지운다.

Windows 에서는 아직 되지 않는다.

## 보이는 것

- **Spaces**: 워크스페이스와 탭이 같은 이름으로 나온다. 앱에서 이름과 순서를 바꾸면 Handler 에서도 바뀐다.
- **Inbox**: Claude 와 다른 에이전트가 나온다. 일하는 중, 끝남, 답 기다림을 구분한다. 사용량 한도로 멈춘 것은 쉬는 중으로 나온다.
- **터미널 칸**: 그대로 보고 글자를 친다.
- **Claude 칸**: `handler --tui` 와 같은 대화 화면이 나온다. 말을 보내고 승인 창에 답할 수 있다.

휴대폰에서 칸을 열면 그 칸은 휴대폰 크기로 줄고, 닫거나 연결이 끊기면 창의 크기로 돌아간다.

앱에서 새 터미널을 열면 그 워크스페이스에 새 탭이 생긴다. 명령이 `claude` 이면 대화 칸으로 바뀐다. 앱에서 터미널을 닫으면 Handler 의 칸도 닫힌다.

## 할 수 있는 일의 범위

앱이 할 수 있는 일은 ssh 로 들어온 사용자가 이미 할 수 있는 일을 넘지 않는다. Handler 는 아래 메서드만 답한다. 창에서만 부를 수 있는 플러그인 기능은 이 길로 부를 수 없다.

## 메서드

`herdr-core` 0.1.23 의 규격([hc.openrpc.json](../packages/tui/src/phone/hc.openrpc.json))에 있는 49개 가운데 21개에 답한다. 나머지는 규격의 `unknown_method`(-32601) 오류로 답한다.

| 메서드 | 답 |
|---|---|
| `hello` | 판, 컴퓨터 이름, 답하는 메서드를 알린다 |
| `server.status` | 붙어 있는 시간과 칸의 수를 알린다 |
| `network.status` | 들어간 네트워크가 없다고 답한다 |
| `machine.list` | 빈 목록. 이 컴퓨터의 칸만 보인다 |
| `templates.list` | 빈 목록 |
| `terminal.list`, `terminal.get` | 칸의 목록과 상태 |
| `terminal.attach` | 칸의 화면. 터미널 칸은 나오는 글자를 그대로, 나머지는 대화 화면을 보낸다 |
| `terminal.run` | 새 탭이나 새 워크스페이스에서 시작한다. `wait` 는 받지 않는다 |
| `terminal.kill` | 칸을 닫는다 |
| `terminal.rm` | 이 연결에서 닫힌 칸이면 지웠다고 답한다. 살아 있는 칸에는 `live` 로 답한다 |
| `terminal.label` | 읽은 표시는 Handler 에도 남긴다. 「읽지 않음」으로 되돌리는 것은 받기만 하고 바꾸지 않는다. 고정 같은 다른 이름표는 저장해 모든 연결에 보인다 |
| `terminal.read` | 화면과 지난 글 |
| `terminal.send` | 말을 보낸다. 답을 기다리는 칸에는 `blocked` 로 답한다. `wait` 는 받지 않는다 |
| `terminal.keys`, `terminal.interrupt` | 키를 누르고, 하던 일을 멈춘다 |
| `terminal.put` | 사진 같은 파일을 Handler 의 설정 폴더에 둔다. 칸이 닫히면 지운다 |
| `machine.exec` | 명령 하나를 돌린다. 앱이 새 워크스페이스의 폴더를 고를 때 쓴다 |
| `doc.get`, `doc.set` | `herdr-app` 문서는 워크스페이스와 탭으로 바꿔 준다. 다른 문서는 그대로 둔다 |
| `events.subscribe` | 칸이 생기고 바뀌고 없어지는 것을 알린다. `children_of` 는 받지 않는다 |

답하지 않는 것은 다음과 같다.

| 메서드 | 이유 |
|---|---|
| `server.stop`, `server.restart` | 휴대폰에서 Handler 전체를 끄는 일이 된다 |
| `network.leave`, `network.login.start`, `network.login.wait`, `network.login.cancel`, `network.invite.create`, `network.invite.list`, `network.invite.cancel`, `network.relays` | herdr 의 네트워크 기능이고 Handler 에는 없다 |
| `machine.add`, `machine.connect`, `machine.rename`, `machine.rm`, `machine.access`, `machine.block`, `stream.check`, `stream.open` | 다른 컴퓨터를 거쳐 가는 길이다. Handler 는 `handler machine` 으로 따로 잇는다 |
| `terminal.put_begin`, `terminal.put_chunk`, `terminal.put_finish`, `terminal.put_abort` | `herdr-core` 끼리 큰 파일을 나눠 보낼 때 쓴다 |
| `terminal.keep` | Handler 의 칸은 늘 남아 있어 켜고 끌 것이 없다 |
| `terminal.wait` | 스크립트가 끝나기를 기다릴 때 쓴다. `handler agent wait` 가 같은 일을 한다 |
| `file.read`, `file.write`, `file.edit` | 앱이 쓰는 것을 확인하지 못했다. 파일을 고치는 길을 미리 열지 않는다 |
| `rpc.discover` | 규격 전체를 돌려주는 것이라, 답하지 않는 메서드까지 있는 것처럼 보인다 |

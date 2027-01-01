# 함께 만들기

[English](CONTRIBUTING.md) · 한국어

버그 신고, 번역, 문서, 플러그인, 코드 모두 도움이 된다. 한국어와 영어 가운데 편한 말로 쓴다.

- [처음 참여한다면](#처음-참여한다면)
- [준비](#준비)
- [떼어 놓고 띄우기](#떼어-놓고-띄우기)
- [시험](#시험)
- [저장소 규칙](#저장소-규칙)
- [번역](#번역)
- [본체에 넣을 것과 플러그인으로 만들 것](#본체에-넣을-것과-플러그인으로-만들-것)
- [커밋과 변경 기록](#커밋과-변경-기록)
- [PR 보내기](#pr-보내기)

## 처음 참여한다면

코드를 몰라도 할 수 있는 일이 많다.

- **버그를 알린다.** 원인을 짐작한 글보다 다시 일으키는 순서가 더 도움이 된다. [버그 양식](https://github.com/jinhyeokfang/handler/issues/new?template=bug.yml)에 적는다.
- **Claude 말고 다른 에이전트나, 시험하지 못한 컴퓨터에서 써 본다.** 실제 프로그램으로 시험한 에이전트는 Claude 뿐이고, Intel 맥용 앱은 Intel 맥에서 켜 보지 못했다. 잘 된다는 소식도 반갑다.
- **번역을 고치거나 언어를 더한다.** [번역](#번역)을 본다.
- **문서를 고친다.** 작은 것은 GitHub 의 연필 단추로 고쳐도 된다.

코드를 고치려면 [good first issue](https://github.com/jinhyeokfang/handler/labels/good%20first%20issue) 가 붙은 이슈를 먼저 보고, 맡겠다고 이슈에 적는다. 어느 폴더에 무엇이 있는지는 [docs/architecture.md](docs/architecture.md#폴더) 에 있다.

## 준비

Node.js 24 이상, git, `python3` 가 있어야 한다. macOS 에서는 `xcode-select --install` 로 `python3` 와 git 을 설치한다. 타입 검사, 저장소 규칙 검사, 단위 시험은 macOS, Linux, Windows 에서 돈다. 화면 시험은 macOS 에서 돌린다.

```sh
git clone https://github.com/jinhyeokfang/handler.git
cd handler
npm ci
npm run build
```

## 떼어 놓고 띄우기

`npm run dev` 는 빌드하고 앱을 띄운다. 그대로 돌리면 설치해 둔 Handler 와 같은 설정 폴더와 데몬을 쓰므로, 고치는 동안에는 폴더를 따로 준다.

```sh
HANDLER_CONFIG_DIR="$PWD/.tmp/dev" npm run dev
```

`.tmp` 는 git 이 보지 않는다. 저장소가 깊은 폴더에 있으면 `/tmp/handler-dev` 처럼 짧은 경로를 준다. 소켓 경로가 104바이트를 넘으면 macOS 가 열지 못한다.

앱을 닫아도 데몬은 남는다. 다 썼으면 끈다.

```sh
HANDLER_CONFIG_DIR="$PWD/.tmp/dev" node packages/cli/dist/main.js server stop
```

## 시험

| 명령 | 하는 일 |
|---|---|
| `npm run typecheck` | 타입 검사 |
| `npm run check:rules` | 저장소 규칙과 번역 검사 |
| `npm test` | 빌드와 단위 시험 |
| `npm run smoke` | 화면을 차례로 열어 콘솔 오류와 빈 화면을 찾는다 |
| `node scripts/e2e-editor.mjs` | 화면 시험 하나. `scripts/e2e-*.mjs`, `scripts/smoke-*.mjs` 를 하나씩 돌릴 수 있다 |
| `npm run test:all` | 위의 것을 모두 돌리고 앱까지 묶는다. 오래 걸린다 |

PR 을 올리면 GitHub 가 리눅스, 윈도, macOS 에서 타입 검사, 저장소 규칙 검사, 단위 시험을 돌린다. CodeQL 로 코드의 보안 문제를 찾고, 새로 더한 패키지에 알려진 취약점이 있는지도 본다.

화면 시험은 먼저 `npm run build` 를 해야 하고 창을 띄운다. 설정 폴더와 홈 폴더를 `.tmp` 에 따로 만들어 쓰므로 쓰던 앱은 건드리지 않는다. Claude 가 필요한 시험은 가짜 서버(`scripts/mock-anthropic.mjs`)에 붙어서 사용량을 쓰지 않는다. 진짜 로그인이 있어야 하는 시험은 `scripts/needs-login.txt` 에 적혀 있고 `test:all` 이 건너뛴다. 따로 돌리면 내 계정의 사용량을 쓴다.

새 화면 시험은 `scripts/test-env.mjs` 의 `testEnv` 로 시작하고 `scripts/run-all.mjs` 의 목록에 넣는다.

## 저장소 규칙

`npm run check:rules` 가 아래를 찾는다.

- 프로그램을 이름으로 끄지 않는다(`pkill`, `killall`, `pgrep`). 내가 띄운 PID 만 끈다.
- 시험은 실제 설정 폴더를 가리키지 않는다.
- 사람이 보는 글은 번역 파일을 거친다.
- 앱에 들어가는 npm 패키지의 라이선스는 `scripts/licenses.mjs` 의 목록에 있는 것이어야 한다.
- `docs/cli.md` 와 `docs/configuration.md` 는 원본과 같아야 한다. `packages/cli/assets` 의 `help.json` 이나 `default-config.toml` 을 고쳤으면 `node scripts/docs-reference.mjs` 를 돌린다.

검사하지 않지만 지키는 것도 있다.

- 고친 동작에는 시험을 함께 넣는다. 시험을 통과시키려고 조건을 느슨하게 하지 않는다.
- 동작이 바뀌면 `docs/` 의 그 부분도 고친다.
- 가져온 코드를 더하면 `licenses` 에 라이선스 글을 두고 `NOTICE` 와 `README.md`, `README.ko.md` 의 표에 적는다.
- 시험 이름과 시험이 내는 글은 영어로 쓴다. 시험이 여는 화면은 한국어라서 화면에서 찾는 글은 한국어로 둔다.
- 시험의 예시 값에 실제 사람, 회사, 고객, 비밀 값을 쓰지 않는다.

## 번역

사람이 보는 글은 모두 `packages/shared/src/locales` 에 있고 언어마다 파일 하나다. 기준은 `ko.json` 이다.

언어를 더하려면 `en.json` 을 `ja.json` 처럼 언어 코드 이름으로 복사하고 값을 번역한다. Handler 가 파일을 스스로 찾고 설정에 그 언어가 나온다. 셸 스크립트가 읽는 `packages/daemon/shell/side/locales` 와 `packages/daemon/shell/clone/locales` 에도 같은 이름의 파일을 더한다.

코드에서는 `tr("window.copied")` 나 `tr("dashboard.changed_files", { count })` 로 쓴다. 언어마다 말 순서가 다르므로 문장을 조각내 잇지 않고 문장 하나에 키 하나를 둔다.

| 번역 파일에 쓰는 꼴 | 나오는 글 |
|---|---|
| `{name}` | 값 |
| `{count:n}` | 1,200 처럼 자릿점을 넣은 수 |
| `{count#file\|files}` | 수에 맞는 낱말. 그 언어의 복수형을 `Intl.PluralRules` 가 주는 순서로 적는다 |
| `{name:을}` | 값과 받침에 맞는 조사. 을, 은, 이, 과, 으로 |
| `{{name}}` | 글자 `{name}` |

날짜와 수는 `formatDate`, `formatNumber` 로 낸다. 데몬과 메인 프로세스는 언어가 바뀌어도 다시 뜨지 않으므로 `tr` 의 결과를 담아 두지 않고 글을 낼 때마다 부른다.

`node scripts/check-i18n.mjs` 가 빠진 번역, 쓰이지 않는 글, 번역 파일을 거치지 않은 글을 찾는다. 한국어 문장을 읽는 정규식처럼 코드에 남아야 하는 한글은 까닭과 함께 `scripts/i18n-exceptions.json` 에 적는다.

시험에서 HOME 을 바꿀 때는 `scripts/own-home.mjs` 의 `ownHome` 을 쓴다. 임시 홈에는 로그인 키체인이 없어, 그냥 바꾸면 Claude Code 가 로그인 정보를 쓰려 할 때마다 macOS 가 키체인 창을 띄운다. Electron 은 `--use-mock-keychain` 을 붙여 띄운다. 둘 다 `npm run check:rules` 가 찾는다.

`node scripts/check-machines.mjs` 는 `HandlerBridge` 를 받는 앱 코드가 창 전체가 함께 쓰는 변수에 값을 기억하는 곳을 찾는다. 다른 컴퓨터의 칸은 통로를 따로 받으므로 이런 값은 `PerBridge`(`renderer/per-bridge.ts`)에 둔다. 함께 써도 되는 값은 까닭과 함께 `scripts/machine-exceptions.json` 에 적는다.

## 본체에 넣을 것과 플러그인으로 만들 것

| 본체 | 플러그인 |
|---|---|
| herdr 에 있는 기능 | 특정 회사, 서비스, 일하는 방식에 맞춘 기능 |
| 터미널과 에이전트를 쓰는 데 누구나 필요한 것 | 바깥 서비스와 잇는 것 |
| 여러 플러그인이 쓸 연결 자리 | 없어도 본체를 쓰는 데 지장이 없는 화면과 명령 |

어느 쪽인지 애매하면 플러그인으로 먼저 만든다. 만드는 법은 [docs/plugins.ko.md](docs/plugins.ko.md) 에 있다. 플러그인으로 할 수 없는 일이면 어떤 연결 자리가 필요한지 이슈에 적는다.

## 커밋과 변경 기록

- 커밋 메시지는 영어로 쓰고, 무엇이 바뀌는지 말하는 동사로 시작한다(예: “Show the branch in the tab menu”). 첫 줄은 70자 안쪽으로 쓴다. 까닭이 뻔하지 않으면 한 줄 띄우고 적는다.
- 상관없는 변경은 PR 을 나눈다. PR 은 커밋 하나로 합쳐지고 PR 제목이 커밋 메시지가 된다.
- Handler 를 쓰거나 플러그인을 만드는 사람이 알아챌 변경이면 [CHANGELOG.md](CHANGELOG.md) 의 “Unreleased” 아래에 영어로 한 줄을 더한다. 고친 파일이 아니라 이제 무엇을 할 수 있는지, 무엇이 제대로 되는지를 쓴다.
- git 은 커밋마다 이름과 메일 주소를 남기고 이 저장소는 공개돼 있다. 주소를 보이고 싶지 않으면 [GitHub 가 주는 주소](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address)를 쓴다.

## PR 보내기

1. 큰 변경은 먼저 이슈로 무엇을 왜 바꾸는지 적는다.
2. 저장소를 포크하고 브랜치를 만든다.
3. 고치고 시험을 더한다.
4. `npm run typecheck`, `npm run check:rules`, `npm test` 와 고친 화면의 시험을 돌린다.
5. PR 에 바뀐 동작과 돌린 시험을 적는다. 화면이 바뀌었으면 고치기 전과 뒤의 그림을 넣는다.

보낸 코드는 이 저장소와 같은 Apache License 2.0 으로 배포된다.

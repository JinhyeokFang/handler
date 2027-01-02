# Handler 플러그인 만들기

[English](plugin-guide.md) · 한국어

Handler 는 작은 본체에 꽂을 자리를 많이 낸 앱이다. 플러그인은 화면, 탭, 단축키, 셸 명령, 뒤에서 도는 일을 더한다. 화면의 어느 조각이든 바꾸고, 창 전체를 다시 배치하고, 칸 안에서 3D 게임을 돌릴 수도 있다. 앱을 고치거나 다시 묶지 않는다.

이 글은 따라 만들면서 배우는 글이다. 키와 함수를 하나씩 찾아볼 때는 [플러그인 참고서](plugins.ko.md)를 본다.

이 글은 Handler 0.2.0 에 맞춰 썼다. 0.1.0 에 없는 것에는 「0.2.0 부터」라고 적거나 그 부분의 첫머리에 밝혔다.

| 하려는 것 | 볼 곳 |
|---|---|
| 5분 안에 하나 만들어 켜기 | [첫 플러그인](#첫-플러그인) |
| 무엇을 어디에 쓰는지 알기 | [플러그인의 구조](#플러그인의-구조) |
| 떠오른 것에 맞는 자리 찾기 | [어느 자리를 쓰나](#어느-자리를-쓰나) |
| Handler 를 다른 앱처럼 바꾸기 | [앱 전체를 뜯어고치기](#앱-전체를-뜯어고치기) |
| 짧은 예를 베껴 쓰기 | [창 안의 자리](#창-안의-자리), [창 밖의 자리](#창-밖의-자리) |
| 설정, 단축키, 번역 더하기 | [어느 플러그인에나 필요한 것](#어느-플러그인에나-필요한-것) |
| 안 되는 이유 찾기 | [고장 찾기](#고장-찾기) |
| 남에게 나눠 주기 | [올리고 새 판 내기](#올리고-새-판-내기) |
| 플러그인이 무엇까지 할 수 있는지 알기 | [권한과 보안](#권한과-보안) |
| 온전한 플러그인 읽기 | [예시](../examples/README.ko.md) |

## 첫 플러그인

메뉴와 단축키로 굴리는 주사위를 만든다. Handler 와 그 안의 터미널 칸 하나면 된다. 아래 명령은 macOS 와 Linux 용이다. Windows 에서는 같은 파일 둘을 편집기로 만든다.

### 1. 폴더 만들기

플러그인은 폴더다. 안에 매니페스트 `handler-plugin.toml` 이 있고, 대개 스크립트 `app.js` 가 함께 있다.

```sh run=first
mkdir -p ~/dice
cd ~/dice

cat > handler-plugin.toml <<'END'
id = "my.dice"
name = "주사위"
version = "0.1.0"
platforms = ["macos", "linux", "windows"]

[app]
script = "app.js"
END

cat > app.js <<'END'
export function activate(api) {
  const { h } = api.ui;

  api.registerScreen({
    id: "main",
    title: "주사위",
    icon: "sparkle",
    create() {
      const face = h("p", { style: "font-size: 64px; margin: 0 0 16px" }, "?");
      const roll = () => (face.textContent = String(1 + Math.floor(Math.random() * 6)));
      const button = h("button", { class: "plugin-button", type: "button", onclick: roll }, "굴리기");
      return { element: h("div", { class: "plugin-page-body" }, face, button) };
    },
  });
}
END
```

### 2. 켜기

```sh run=first
handler plugin check ~/dice
handler plugin link ~/dice
```

`check` 는 마지막 줄에 `no problems` 를 출력한다. `link` 를 하면 왼쪽 메뉴에 「주사위」가 생긴다. 누르고 「굴리기」를 누른다.

![한 번 굴린 주사위 화면](../examples/images/ko/guide-first.png)

`link` 는 그 폴더를 있는 자리에서 쓴다. 앞으로도 이 파일을 고치면 된다. 앱을 다시 켜지 않아도 된다.

### 3. 켠 채로 고치기

`app.js` 를 아무 편집기로나 열어 `* 6` 을 `* 20` 으로 바꾸고 저장한다. 0.5초쯤 뒤에 Handler 가 플러그인을 다시 부른다. 터미널에서 바꾸려면 이렇게 한다.

```sh run=first
sed -i.bak 's/\* 6)/* 20)/' ~/dice/app.js
```

다시 굴린다. 이제 20면 주사위다.

### 4. 단축키와 설정 더하기

매니페스트에 동작과 설정을 하나씩 더한다. 동작은 검색이나 단축키로 부르는 일이다.

```sh run=first
cat >> ~/dice/handler-plugin.toml <<'END'

[[actions]]
id = "roll"
title = "주사위 굴리기"
key = "prefix+u"

[[settings]]
key = "sides"
title = "면의 수"
type = "number"
default = 6
END

cat > ~/dice/app.js <<'END'
export function activate(api) {
  const { h } = api.ui;
  const roll = () => 1 + Math.floor(Math.random() * api.settings.get("sides"));

  api.registerScreen({
    id: "main",
    title: "주사위",
    icon: "sparkle",
    create() {
      const face = h("p", { style: "font-size: 64px; margin: 0 0 16px" }, "?");
      const show = () => (face.textContent = String(roll()));
      const button = h("button", { class: "plugin-button", type: "button", onclick: show }, "굴리기");
      return { element: h("div", { class: "plugin-page-body" }, face, button) };
    },
  });

  api.registerAction("roll", () => api.ui.toast(`주사위 눈은 ${roll()}`));
}
END
```

`Ctrl+B` 를 누르고 `U` 를 누른다. 나온 눈을 구석에 알려 준다. `Shift` 를 두 번 누르고 「굴리기」를 치면 같은 동작이 검색에도 나온다. 설정의 「플러그인」에서 「면의 수」를 100 으로 바꿔 본다.

![주사위 눈을 알리는 글](../examples/images/ko/guide-first-action.png)

### 5. 끄기

```sh run=first
handler plugin disable my.dice
handler plugin enable my.dice
```

끄면 플러그인이 더한 것이 모두 사라진다. `handler plugin unlink my.dice` 는 목록에서만 빼고 폴더는 그대로 둔다.

고치고, 저장하고, 본다. 플러그인 만들기는 이것의 되풀이다. 아래는 모두 무엇을 어디에 놓을 수 있는지에 관한 이야기다.

다음에는 `handler plugin new my.idea ~/my-idea --kind screen` 으로 파일을 한꺼번에 만든다. `--kind` 는 Handler 0.2.0 부터 있다. 종류는 `screen`, `theme`, `game`, `command`, `wrap` 이고, 적지 않으면 `screen` 이다.

## 플러그인의 구조

### 코드가 도는 곳 셋

| 부분 | 매니페스트 | 도는 곳 | 쓰는 데 |
|---|---|---|---|
| 창 | `[app]` | Handler 창마다, 웹 페이지처럼 | 눈에 보이는 것 |
| 명령 | `[[methods]]`, `[[actions]]`, `[[events]]`, `[[startup]]`, `command` 가 있는 `[[panes]]` | 부를 때마다 새 프로세스 | 파일 읽기, 프로그램 실행, 네트워크. 아무 언어나 된다 |
| 데몬 | `[daemon]` | 터미널을 살려 두는 뒤쪽 프로세스 | 창이 없어도 이어지는 일, 기억해 둘 값, 대화 |

셋이 나뉜 데는 이유가 있다.

- **창은 브라우저 페이지다.** 혼자서는 파일을 읽거나 프로그램을 띄우지 못하고, 닫으면 사라진다. 그래서 저장할 때마다 다시 불러도 탈이 없다.
- **명령은 매번 새로 시작한다.** 죽거나 메모리가 새도 그 프로세스와 함께 끝난다. 하나는 Python 으로, 다음 것은 Go 로 써도 된다.
- **데몬은 멈추지 않는다.** 터미널이 모두 거기에 산다. 가장 많은 일을 할 수 있으니 가장 조심해서 쓴다. Handler 는 오류를 잡아 주고, 시작하지 못한 플러그인을 끄고, 플러그인 때문에 10초쯤 멈춰 있으면 데몬을 다시 띄운다. 그래도 오래 걸리는 일은 다른 프로세스에서 한다.

창에서 시작한다. 파일이나 프로그램이 필요하면 메서드를 더한다. 계속 돌거나 기억해야 할 것이 생겼을 때만 데몬을 쓴다.

### 파일

```text
my-plugin/
  handler-plugin.toml    플러그인에 든 것
  app.js                 창 코드. activate(api) 를 내보낸다
  style.css              모양
  theme.toml             테마
  daemon.js              데몬 코드. activate(api) 를 내보낸다
  find.py                명령. 아무 언어나 된다
  locales/en.json        글
  locales/ko.json
```

꼭 있어야 하는 것은 매니페스트뿐이다. 테마에는 메서드가 없어도 되고, 터미널 게임에는 `app.js` 가 없어도 된다.

`app.js` 는 창이 그대로 읽는 ES 모듈이다. 길어지면 `import "./other.js"` 로 나눈다. npm 패키지를 쓰려면 먼저 한 파일로 묶는다.

### 매니페스트 전체

Handler 가 아는 표를 모두 넣은 매니페스트다. 실제로는 서너 개만 쓴다. 이대로 두어도 `handler plugin check` 를 통과한다.

```toml plugin=manifest file=handler-plugin.toml whole
id = "guide.manifest"
name = "모든 표"
version = "1.2.0"
description = "설정에 보이는 한 줄"
platforms = ["macos", "linux", "windows"]
min_handler_version = "0.2.0"
requires = ["git"]
aliases = ["guide.old-name"]

[plugin_aliases]
"someone.gone" = "guide.manifest"

[pane.env]
GUIDE_PANE = "${HANDLER_PANE_ID}"

[pane.claude_flags]
"--handler-old" = "--handler-new"

[app]
script = "app.js"
style = "style.css"

[daemon]
script = "daemon.js"
events = ["garden.changed"]
tables = ["garden_plants"]

[[methods]]
id = "list"
command = ["git", "--version"]
timeout_ms = 5000

[[commands]]
name = "garden"
script = "command.js"
help = "정원 돌보기"

[[actions]]
id = "open"
title = "정원 열기"
description = "식물을 모두 보입니다"
key = "prefix+shift+f"
config_key = "guide_garden"
contexts = ["global"]

[[panes]]
id = "garden"
title = "정원"
placement = "popup"
width = "70%"
height = 30

[[link_handlers]]
id = "plant"
title = "식물 열기"
pattern = '^https://plants\.example\.com/\d+$'
action = "open"

[[events]]
on = "tab.created"
command = ["git", "--version"]

[[startup]]
command = ["git", "--version"]

[[build]]
command = ["git", "--version"]

[[settings]]
key = "season"
title = "계절"
description = "색이 바뀝니다"
type = "select"
default = "spring"
options = ["spring", { value = "autumn", label = "가을" }]

[[config_keys]]
section = "garden"
key = "folder"
type = "text"
title = "정원 폴더"
folder = true

[config.ui]
mouse_scroll_lines = 5
```

| 항목 | 뜻 |
|---|---|
| `id`, `name`, `version` | 꼭 쓴다. ID 는 `내이름.기능` 꼴로 짓고 바꾸지 않는다. 설정과 단축키가 ID 에 매여 있다 |
| `description`, `platforms`, `min_handler_version` | 설정에 보일 설명과, 설치할 수 있는 곳 |
| `requires` | 있어야 하는 프로그램. 하나라도 없으면 켜지지 않고, 무엇이 없는지 설정에 나온다 |
| `aliases`, `[plugin_aliases]` | 이름을 바꾼 뒤에도 통해야 하는 옛 이름 |
| `[pane.env]`, `[pane.claude_flags]` | 새 칸에 넣을 환경 변수와, Claude 칸의 Handler 옵션에 붙일 다른 이름 |
| `[app]`, `[daemon]` | 내 코드. `events` 는 데몬 코드가 내는 이벤트, `tables` 는 다른 플러그인에서 읽는 표 |
| `[[methods]]` | 화면이 `api.call` 로 부르는 명령 |
| `[[commands]]` | 새 `handler` 명령 |
| `[[actions]]` | 검색이나 단축키로 부르는 일 |
| `[[panes]]` | 탭, 팝업, 터미널 프로그램 |
| `[[link_handlers]]` | 터미널에서 누르면 내 동작을 부르는 링크 |
| `[[events]]`, `[[startup]]`, `[[build]]` | 이벤트가 생길 때, 데몬이 켜질 때, 내려받은 뒤에 돌릴 명령 |
| `[[settings]]` | 설정의 「플러그인」에서 바꾸는 값 |
| `[[config_keys]]` | `config.toml` 에 더하는 항목 |
| `[config.*]` | Handler 설정의 기본값. 사용자가 `config.toml` 에 쓴 값이 이긴다 |
| 그 밖의 표 | 다른 플러그인에 줄 자료 |

표마다 쓸 수 있는 키는 [참고서](plugins.ko.md#정보-파일)에 모두 있다.

## 어느 자리를 쓰나

| 하고 싶은 것 | 쓰는 것 | 볼 곳 |
|---|---|---|
| 마음먹고 여는 큰 화면 | `registerScreen` | [메뉴의 화면](#메뉴의-화면) |
| 날마다 보는 요약 | `registerSection`, `registerDashboardPage` | [대시보드](#대시보드) |
| 지금 일하는 폴더에 관한 것 | `registerSideView` | [사이드](#사이드) |
| 여러 개 열거나 터미널 옆에 두는 것 | `tab` 을 준 `registerView` | [탭](#탭) |
| 잠깐 묻고 사라지는 것 | 팝업으로 여는 `registerView`, `api.ui.prompt`, `api.ui.confirm` | [팝업](#팝업) |
| 짧은 사실 하나를 늘 보이기 | `setTabBarItem`, `setStatus`, `setScreenBadge` | [작은 표시](#작은-표시) |
| 내 것을 쉽게 찾게 하기 | `registerSearch` | [검색](#검색) |
| 탭이나 고른 글에 할 일 | `registerTabMenu`, `registerTextMenu` | [오른쪽 클릭 메뉴](#오른쪽-클릭-메뉴) |
| 워크스페이스마다 한마디 | `registerTeamWork`, `registerTeamRecords` | [사이드바와 대시보드의 워크스페이스](#사이드바와-대시보드의-워크스페이스) |
| 나중에 답해도 되는 질문 | `registerWaiting` | [답을 기다리는 질문](#답을-기다리는-질문) |
| 에이전트 대화에 덧붙이기 | `registerTaskSection`, `registerTalkLine` | [대화 옆](#대화-옆) |
| 작업을 시작할 때 고를 것 | `registerNewTaskOption` 과 `talks.opener` | [새 작업 창](#새-작업-창) |
| 워크스페이스마다 다른 값 | `registerTeamField` 와 `registerTeamSetting` | [워크스페이스 설정](#워크스페이스-설정) |
| 더 나은 설정 화면 | `registerSettingsPage` | [설정의 쪽](#설정의-쪽) |
| 목록에서 빼 둘 터미널 | `registerWorkspaceKind` | [다른 종류의 워크스페이스](#다른-종류의-워크스페이스) |
| Handler 화면의 조각을 바꾸거나 감싸기 | `registerPart` | [조각 바꾸고 감싸기](#조각-바꾸고-감싸기) |
| 일어나는 일을 바꾸거나 막기 | `intercept` | [일어나기 전에 끼어들기](#일어나기-전에-끼어들기) |
| 창을 다르게 배치하기 | `registerLayout` | [내 배치](#내-배치) |
| 터미널을 다른 데 놓거나 그림으로 쓰기 | `mountPane`, `mirrorTerminal` | [어디에나 놓는 터미널](#어디에나-놓는-터미널) |
| 게임, 3D, 소리 | 캔버스를 쓰는 `registerView` | [칸 안의 게임](#칸-안의-게임) |
| 색, 간격, Handler 의 말 바꾸기 | `theme.toml`, `app-locales` | [모양과 말](#모양과-말) |
| ssh 로도 되는 터미널 프로그램 | `command` 가 있는 `[[panes]]` | [터미널 프로그램](#터미널-프로그램) |
| 파일 읽기, 프로그램 실행, 네트워크 | `[[methods]]` | [메서드](#메서드) |
| 무슨 일이 생기면 움직이기 | `[[events]]`, `onEvent`, `api.events.on` | [이벤트](#이벤트) |
| 터미널의 링크를 누르면 움직이기 | `[[link_handlers]]` | [터미널의 링크](#터미널의-링크) |
| 셸 명령 더하기 | `[[commands]]` | [`handler` 명령](#handler-명령) |
| 창이 없어도 계속 일하기 | `[daemon]` | [데몬 안의 코드](#데몬-안의-코드) |

## 창 안의 자리

아래 예는 모두 그 자리에서 되는 가장 작은 코드다. 해 보려면 주사위 폴더의 `app.js` 를 그 코드로 바꾸고, 매니페스트 줄이 있으면 `handler-plugin.toml` 끝에 붙인다. 이 글의 플러그인은 모두 저장소의 시험이 실제로 켜 본다.

어디서나 같은 것이 셋 있다.

- `register…` 와 `set…` 함수는 되돌리는 함수를 준다. 플러그인을 끄면 모두 저절로 되돌아가므로 쓸 일은 드물다.
- `h(태그, 속성, ...자식)` 은 요소를 만든다. 누를 때 할 일은 `onclick` 으로 적는다. 다시 그릴 때는 새 요소를 만들어 `api.ui.patch(대상, 요소들)` 를 부른다. 포커스와 스크롤 자리가 그대로 남는다.
- `order` 가 50 보다 작으면 Handler 의 것보다 앞에, 아니면 뒤에 놓인다.

### 메뉴의 화면

왼쪽 메뉴에 제 단추가 있는 화면이다. `create` 는 처음 열 때 한 번, `opened` 는 열 때마다 돈다.

```js plugin=screen file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerScreen({
    id: "plants",
    title: "화분",
    icon: "sparkle",
    order: 30,
    create({ saved }) {
      let count = saved ?? 2;
      const text = h("p");
      const draw = () => {
        text.textContent = `물 줄 화분 ${count}개`;
        api.setScreenBadge("plants", { count, title: text.textContent });
      };
      const water = () => {
        count = Math.max(0, count - 1);
        draw();
      };
      draw();
      return {
        element: h(
          "div",
          { class: "plugin-page" },
          h("header", { class: "plugin-page-head" }, h("h1", {}, "화분")),
          h("div", { class: "plugin-page-body" }, text, h("button", { class: "plugin-button", type: "button", onclick: water }, "하나 물 주기")),
        ),
        handleKey: (event) => event.key === "w" && (water(), true),
        save: () => count,
      };
    },
  });
}
```

![메뉴에 숫자가 붙은 화면](../examples/images/ko/guide-screen.png)

- `plugin-page`, `plugin-page-head`, `plugin-page-body` 클래스를 쓴다. 머리 줄이 없으면 내용이 창 단추 밑에서 시작하고, 거기를 잡아 창을 옮길 수도 없다.
- `menuBar: true` 를 주면 「보기」 메뉴에도 나온다. 메뉴 막대에 내 명령을 더하려면 `api.setMenuBar([{ label: "모두 물 주기", run: water }])` 를 쓴다(0.2.0 부터).
- **흔한 실수:** 자료를 `create` 에서만 읽는다. 두 번째로 열 때 옛 자료가 나온다. `opened` 에서 읽는다.
- **흔한 실수:** `handleKey` 가 모든 키에 `true` 를 준다. Handler 의 단축키까지 먹어 버린다. 내가 쓴 키에만 준다.

### 대시보드

`registerSection` 은 대시보드 첫 쪽에 한 덩이를, `registerDashboardPage` 는 맨 윗줄에 쪽 하나를 더한다.

```js plugin=dashboard file=app.js
export function activate(api) {
  const { h } = api.ui;
  const PLANTS = [["고사리", "그늘을 좋아합니다"], ["선인장", "한 달에 한 번 물을 줍니다"]];

  api.registerSection("dashboard", {
    id: "plants",
    title: "화분",
    order: 10,
    create({ dashboard }) {
      const row = ([name, note]) => dashboard.row(`plant:${name}`, "", () => dashboard.showPanel(name, "", h("p", { style: "padding: 16px" }, note)), name);
      return { element: h("div", {}, ...PLANTS.map(row)) };
    },
  });

  api.registerDashboardPage({
    id: "calm",
    title: "쉬어 가기",
    create() {
      const element = h("div", { style: "padding: 28px; font-size: 20px" });
      return { element, opened: () => void (element.textContent = `지금은 ${new Date().toLocaleTimeString("ko-KR", { timeStyle: "short" })}. 숨을 고르세요.`) };
    },
  });
}
```

![대시보드의 한 덩이와 윗줄에 더한 쪽](../examples/images/ko/guide-dashboard.png)

- `dashboard.row` 로 만든 줄은 화살표와 Enter 로도 고른다. `showPanel` 은 오른쪽 자리를 연다.
- 제 단축키와 기억할 상태가 있는 쪽은 `registerScreen` 에 `group: "dashboard"` 를 준다(0.2.0 부터). 메뉴 대신 대시보드의 탭이 된다. 함께 쓰는 제목 줄을 그리는 법은 [참고서](plugins.ko.md#대시보드의-쪽)에 있다.
- **흔한 실수:** 다른 곳에 놓은 덩이에서 `dashboard` 를 쓴다. 대시보드 밖에서는 `null` 이다.

### 사이드

터미널이나 대화 옆 사이드의 탭이다. `folder()` 는 그 칸이 있는 폴더이므로 지금 프로젝트에 관한 것은 여기에 둔다.

```js plugin=side file=app.js
export function activate(api) {
  const { h, shortenHome } = api.ui;

  api.registerSideView({
    id: "where",
    title: "여기",
    icon: "folder",
    create({ folder }) {
      const element = h("div", { class: "plugin-page-body" });
      return { element, render: () => void (element.textContent = `지금 폴더는 ${shortenHome(folder())}`) };
    },
  });

  api.registerAction("where", () => api.ui.openSideView("where"), { title: "지금 어느 폴더인가" });
}
```

![사이드에 더한 화면](../examples/images/ko/guide-side.png)

- 사이드 화면은 탭으로도 열린다. 따로 할 일은 없다.
- **흔한 실수:** `folder()` 를 `create` 에서 한 번만 읽는다. 사용자가 폴더를 옮기면 바뀐다. `render` 에서 읽는다.

### 탭

새 탭 목록에서 「터미널」 옆에 나오는 화면이다. 여러 개 열 수 있고, 앱을 다시 켜도 돌아온다.

```toml plugin=tab file=handler-plugin.toml
[[panes]]
id = "banner"
title = "배너"
placement = "tab"
```

```js plugin=tab file=app.js
export function activate(api) {
  const { h } = api.ui;

  const createBanner = ({ saved, params, changed }) => {
    const field = h("input", { value: saved?.text ?? params?.text ?? "안녕하세요", style: "width: 100%; border: 0; background: none; font-size: 15vmin; text-align: center" });
    field.addEventListener("input", changed);
    return {
      element: h("div", { style: "display: grid; height: 100%; align-items: center" }, field),
      focus: () => field.focus(),
      tab: () => ({ title: field.value || "배너", badge: { text: String(field.value.length), tone: "plain" }, kept: { text: field.value } }),
      dispose: () => field.remove(),
    };
  };

  api.registerView("banner", createBanner, { tab: { title: "배너", icon: "sparkle", detail: "큰 글씨로 쓰기" } });
  api.registerAction("welcome", () => api.ui.openTab("banner", { text: "환영합니다" }), { title: "환영 배너 열기" });
}
```

![탭에 연 배너](../examples/images/ko/guide-tab.png)

- `tab()` 은 탭 이름, 배지, `kept` 를 준다. `kept` 는 앱을 다시 켠 뒤 `saved` 로 돌아온다. 다시 읽게 하려면 `changed()` 를 부른다.
- **흔한 실수:** 상태를 함수 밖의 변수에 둔다. 열린 탭이 모두 같은 값을 쓰게 된다. 함수 안에 둔다.
- **흔한 실수:** 비밀번호나 받아 온 자료를 `kept` 에 넣는다. 디스크에 글자 그대로 남는다.

### 팝업

같은 `registerView` 를 `placement` 만 바꿔 쓴다. 팝업은 질문 하나나 짧은 일 하나에 알맞다.

```toml plugin=popup file=handler-plugin.toml
[[panes]]
id = "coin"
title = "동전"
placement = "popup"
width = 40
height = 10

[[actions]]
id = "toss"
title = "동전 던지기"
```

```js plugin=popup file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerView("coin", ({ close }) => {
    const side = Math.random() < 0.5 ? "앞면" : "뒷면";
    const button = h("button", { class: "plugin-button", type: "button", onclick: close }, "닫기");
    const element = h("div", { style: "display: grid; height: 100%; place-content: center; gap: 12px; font-size: 24px" }, side, button);
    return { element, focus: () => button.focus(), dispose: () => element.remove() };
  });

  api.registerAction("toss", () => api.request("plugin.pane.open", { plugin_id: api.id, entrypoint: "coin" }));
}
```

![터미널 위의 팝업](../examples/images/ko/guide-popup.png)

- 글 한 줄만 받을 때는 `await api.ui.prompt("이름?")`, 예와 아니요를 물을 때는 `await api.ui.confirm("지울까요?", "되돌릴 수 없습니다.", "지우기")` 를 쓴다. 매니페스트에 적을 것이 없다.
- **흔한 실수:** `registerView` 의 이름이 `[[panes]]` 의 `id` 와 다르다. 화면을 찾지 못했다는 글이 든 팝업이 열린다.
- **흔한 실수:** 팝업을 하나 더 연다. 한 번에 하나만 열린다.

### 작은 표시

사실 하나를 늘 보이게 두는 방법은 셋이다. 탭 줄 오른쪽의 글, 메뉴 맨 아래의 요소, 그리고 [위에서 본](#메뉴의-화면) 메뉴 단추의 숫자다.

```js plugin=signs file=app.js
export function activate(api) {
  const { h } = api.ui;
  let days = 3;
  let remove = () => undefined;

  function draw() {
    const previous = remove;
    remove = api.setTabBarItem({ text: `🌱 ${days}일째`, title: "하루가 지나면 누르세요", onClick: grow });
    previous();
  }

  function grow() {
    days += 1;
    draw();
  }

  draw();
  api.setStatus(h("button", { class: "plugin-button", type: "button", onclick: () => api.ui.toast("정원은 괜찮습니다") }, "🌤 화분은 모두 괜찮습니다"));
}
```

![탭 줄의 글과 메뉴 맨 아래의 단추](../examples/images/ko/guide-signs.png)

- 플러그인마다 하나씩이다. 다시 부르면 바뀌고, `null` 을 주면 지워진다.
- **흔한 실수:** 탭 줄의 글을 1초마다 바꾸면서 받은 함수를 부르지 않는다. Handler 는 플러그인을 끌 때까지 그 함수를 모두 남겨 둔다. 위처럼 새것을 먼저 놓고 앞의 함수를 부른다. 그러면 글이 깜빡이지도 않는다.
- **흔한 실수:** `setInterval` 만 쓰고 `api.onDispose(() => clearInterval(timer))` 를 빠뜨린다. 저장할 때마다 타이머가 하나씩 늘어난다.

### 검색

검색 창(`Shift` 두 번)에 내 묶음을 더한다.

```js plugin=search file=app.js
export function activate(api) {
  const PLANTS = ["알로에", "바질", "선인장", "고사리", "민트", "몬스테라"];

  api.registerSearch({
    id: "plants",
    title: "화분",
    async search(query) {
      return PLANTS.filter((name) => name.toLowerCase().includes(query.toLowerCase())).map((name) => ({ id: name, title: name, where: "창가" }));
    },
    open: (item) => api.ui.toast(`${item.title}: 안녕하세요`),
  });
}
```

![검색 창에 나온 식물](../examples/images/ko/guide-search.png)

- 줄에 `file: { path, line }` 을 주면 오른쪽에 그 파일을 미리 보여 준다.
- 찾는 데 오래 걸리면 둘째 인자인 `AbortSignal` 을 넘겨 쓴다. 글자를 더 치면 중단된다.
- **흔한 실수:** 한 글자만 치고 결과를 기다린다. 두 글자부터 찾는다.

### 오른쪽 클릭 메뉴

```js plugin=menus file=app.js
export function activate(api) {
  const NAMES = ["알로에", "바질", "고사리", "민트"];
  const pick = () => NAMES[Math.floor(Math.random() * NAMES.length)];

  api.registerTabMenu({
    id: "plant-name",
    items: (tabId) => [{ label: "식물 이름 붙이기", action: () => void api.request("tab.rename", { tab_id: tabId, label: pick() }) }],
  });

  api.registerTextMenu({
    id: "count",
    items: (text) => [{ label: "낱말 세기", action: () => api.ui.toast(`${text.trim().split(/\s+/).length}낱말`) }],
  });
}
```

![식물 이름이 붙은 탭](../examples/images/ko/guide-menus.png)

- 줄에는 `separator: true`, `disabled`, `checked` 도 쓴다. 그 탭이나 글에 할 일이 없으면 빈 목록을 준다.
- **흔한 실수:** 글 메뉴의 `items` 에서 오래 걸리는 일을 한다. 바로 답해야 한다. 탭 메뉴의 `items` 는 프로미스를 줘도 되지만 메뉴가 그만큼 늦게 뜬다.

### 사이드바와 대시보드의 워크스페이스

`registerTeamWork` 는 워크스페이스 이름 밑에 한 줄을 둔다. `registerTeamRecords` 는 대시보드의 카드에 단추와 대화마다의 글을 더한다.

```js plugin=workspaces file=app.js
export function activate(api) {
  let mood = "☀️ 맑음";

  api.registerTeamWork({
    id: "weather",
    list: () => [{ id: "now", paneId: null, title: "이 워크스페이스의 날씨", line: mood }],
  });

  api.registerTeamRecords({
    id: "weather",
    button: () => ({
      text: "날씨 바꾸기",
      click() {
        mood = mood.includes("맑음") ? "🌧 비" : "☀️ 맑음";
        api.refresh();
      },
    }),
  });
}
```

![워크스페이스 이름 밑의 한 줄과 카드의 단추](../examples/images/ko/guide-workspaces.png)

- 첫 줄만 보인다. 가장 중요한 것을 맨 앞에 둔다.
- **흔한 실수:** 값을 바꾸고 `api.refresh()` 를 부르지 않는다. 이 자리들은 내 함수에 물어서 그리므로, 답이 달라졌는지 Handler 는 알 수 없다.
- **흔한 실수:** `list` 에서 오래 걸리는 일을 한다. 다시 그릴 때마다 돈다. 값을 미리 마련해 두고 바로 준다.

### 답을 기다리는 질문

대시보드의 「답을 기다리는 것」에 한 줄을 더한다. 「대시보드」의 숫자와 알림에도 들어가므로 정말 물을 것에만 쓴다.

```js plugin=waiting file=app.js
export function activate(api) {
  const asked = Date.now();
  let open = true;

  api.registerWaiting({
    id: "water",
    list: () =>
      open
        ? [
            {
              key: "water-fern",
              paneId: null,
              workspaceId: null,
              title: "화분",
              text: "고사리가 말라 보입니다. 물을 줄까요?",
              at: asked,
              options: [{ label: "물 주기", primary: true }, { label: "오늘은 말고" }],
              async answer(text) {
                open = false;
                api.ui.toast(text === "물 주기" ? "고사리가 좋아합니다" : "내일 줍시다");
                api.refresh();
              },
            },
          ]
        : [],
  });
}
```

![대시보드에 나온 질문과 답 둘](../examples/images/ko/guide-waiting.png)

- 아직 읽는 중이면 `null` 을 준다. 그동안 알리지 않고, 사용자가 무시한 줄도 기억해 둔다.
- **흔한 실수:** `key` 가 매번 바뀐다. 무시한 질문이 다시 나온다. 무엇을 묻는지로 `key` 를 만든다.

### 대화 옆

`registerTaskSection` 은 에이전트 대화의 사이드 「작업」에, `registerTalkLine` 은 입력창 바로 위에 한 줄을 더한다.

```js plugin=conversation file=app.js
export function activate(api) {
  const { h } = api.ui;
  const snapshotOf = (paneId) => api.host.snapshot()?.panes.find((pane) => pane.pane_id === paneId);

  api.registerTaskSection({
    id: "companion",
    order: 10,
    create() {
      let pane = null;
      return {
        follow: (paneId) => void (pane = paneId),
        nodes: () => (pane ? [h("section", { class: "tk-section", dataset: { key: "companion" } }, `🌿 곁을 지키는 중: ${api.ui.shortenHome(snapshotOf(pane)?.cwd ?? "")}`)] : []),
      };
    },
  });

  api.registerTalkLine({
    id: "companion",
    line: (paneId) => (snapshotOf(paneId)?.agent === "claude" ? { text: "🌿 화분이 지켜봅니다", title: "작업 열기" } : null),
  });
}
```

![「작업」에 더한 묶음과 입력창 위의 한 줄](../examples/images/ko/guide-conversation.png)

- 묶음마다 `data-key` 를 준다. 다시 그릴 때 같은 요소를 이어 쓴다.
- **흔한 실수:** `line` 에서 오래 걸리는 일을 한다. 보이는 대화마다 1초에 두 번 부른다.

### 새 작업 창

「Claude에게 작업 맡기기…」에 고를 것을 하나 더하고, 대화가 열릴 때 그 답을 쓴다. 고르는 것은 창이 보여 주고 답을 받는 일은 대화가 도는 데몬이 한다.

```toml plugin=new-task file=handler-plugin.toml
[daemon]
script = "daemon.js"
```

```js plugin=new-task file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerNewTaskOption({
    id: "units",
    create() {
      const field = h("select", {}, h("option", { value: "metric" }, "미터와 킬로그램"), h("option", { value: "imperial" }, "피트와 파운드"));
      return { element: h("label", { class: "task-label" }, "단위 ", field), field, values: () => ({ guide_units: field.value }) };
    },
  });
}
```

```js plugin=new-task file=daemon.js
export function activate(api) {
  const units = new Map();

  api.talks.opener("guide_units", {
    check(value) {
      if (!["metric", "imperial"].includes(value)) throw new Error("guide_units must be metric or imperial");
      return value;
    },
    opened: (paneId, value) => units.set(paneId, value),
  });

  api.talks.rules(({ paneId, opening }) => {
    const value = opening ?? units.get(paneId);
    return { prompt: null, rules: value ? `Use ${value} units in your answers.` : null, covered: true };
  });
}
```

![새 작업 창에 더한 줄](../examples/images/ko/guide-new-task.png)

- `values` 가 주는 이름과 `talks.opener` 에 넘기는 이름이 같아야 한다. 겹치지 않게 플러그인 이름으로 시작한다.
- **흔한 실수:** 받은 값을 그대로 믿는다. `check` 에서 확인한다. 오류를 내면 칸이 열리지 않고 이유가 사용자에게 보인다.

### 워크스페이스 설정

워크스페이스마다 다르게 고르는 값이다. 창이 보여 주고, 저장해도 되는 값인지는 데몬이 정한다.

```toml plugin=workspace-setting file=handler-plugin.toml
[daemon]
script = "daemon.js"
```

```js plugin=workspace-setting file=app.js
export function activate(api) {
  api.registerTeamField({
    key: "guide_plant",
    title: "화분",
    description: "이 워크스페이스의 책상에 둡니다",
    unset: "없음",
    options: () => ["알로에", "고사리", "민트"].map((name) => ({ value: name, label: name })),
  });
}
```

```js plugin=workspace-setting file=daemon.js
export function activate(api) {
  api.registerTeamSetting("guide_plant", (value) => (["알로에", "고사리", "민트"].includes(value) ? value : undefined));
  api.registerMethod("guide.plant", ({ workspace_id: id }) => api.teamSettings(String(id)).guide_plant ?? null);
}
```

![워크스페이스 설정에 더한 줄](../examples/images/ko/guide-workspace-setting.png)

- **흔한 실수:** 창 쪽만 등록한다. 고를 수는 있는데 남지 않는다.

### 설정의 쪽

대개는 `[[settings]]` 로 된다. 표나 미리 보기가 필요하거나 Handler 의 설정을 더 쉽게 보여 주고 싶을 때 쪽을 만든다.

```js plugin=settings-page file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerSettingsPage({
    id: "scrolling",
    title: "스크롤",
    words: "휠 트랙패드 속도",
    create({ config, editConfig, render }) {
      const choose = (lines) => () => {
        editConfig("ui", "mouse_scroll_lines", lines);
        render();
      };
      const button = ([label, lines]) => h("button", { class: "plugin-button", type: "button", onclick: choose(lines), "aria-pressed": String(config("ui", "mouse_scroll_lines") === lines) }, label);
      return {
        render: () => [h("p", {}, `휠 한 칸에 ${config("ui", "mouse_scroll_lines")}줄씩 움직입니다.`), h("div", { style: "display: flex; gap: 8px" }, ...[["천천히", 1], ["보통", 3], ["빠르게", 8]].map(button))],
      };
    },
  });
}
```

![설정에 더한 쪽](../examples/images/ko/guide-settings-page.png)

- `editConfig` 는 바꿀 것으로 적어 두기만 한다. 「변경 내용 보기」를 누르고 「저장」을 눌러야 `config.toml` 에 쓴다.
- **흔한 실수:** `config.toml` 을 직접 쓴다. 사용자가 지금 고치던 것이 사라진다.

### 다른 종류의 워크스페이스

목록에 섞이지 않았으면 하는 터미널은 다른 종류의 워크스페이스에 둔다. 그 종류는 내 플러그인이 맡고, 어떻게 들어갈지도 내가 정한다.

```js plugin=kind file=app.js
export function activate(api) {
  const { h, patch } = api.ui;
  const KIND = "guide-doodle";
  const mine = () => (api.host.snapshot()?.workspaces ?? []).filter(({ kind }) => kind === KIND);
  const open = (id) => void api.request("workspace.focus", { workspace_id: id });

  api.registerWorkspaceKind({
    kind: KIND,
    screen: "doodles",
    title: "낙서장",
    words: ["연습장"],
    texts: { rename: "낙서장 이름 바꾸기", close: "이 낙서장을 버릴까요?", newTab: "이 낙서장에 새 탭" },
    bar: (workspace) => [h("strong", {}, `✏️ ${workspace.label}`)],
    open,
  });

  api.registerScreen({
    id: "doodles",
    title: "낙서장",
    icon: "terminal",
    create() {
      const element = h("div", { class: "plugin-page-body" });
      const add = () => void api.request("workspace.create", { kind: KIND, label: `낙서 ${mine().length + 1}`, focus: false });
      const render = () => patch(element, [h("button", { class: "plugin-button", type: "button", onclick: add }, "새 낙서장"), ...mine().map((each) => h("p", { dataset: { key: each.workspace_id } }, h("button", { class: "plugin-button", type: "button", onclick: () => open(each.workspace_id) }, each.label)))]);
      return { element, opened: render, render };
    },
  });
}
```

![목록이 아니라 제 화면에 모인 낙서장](../examples/images/ko/guide-kind.png)

- 플러그인을 끄면 보통 워크스페이스로 보인다. 터미널을 잃어버릴 일이 없다.
- **흔한 실수:** `kind` 에 대문자나 빈칸을 쓴다. 영어 소문자, 숫자, `-`, `_` 만 된다.

### 모양과 말

테마는 `theme.toml` 파일 하나다. 색, 글꼴, 모서리, 그림, 소리, Handler 의 말까지 여기서 정한다. 코드는 쓰지 않는다.

```toml plugin=looks file=handler-plugin.toml
[config.theme]
use = ["my.dice"]
```

```toml plugin=looks file=theme.toml
name = "정원"
base = "dark"

[colors]
background = "#1d1219"
text = "#ffeef6"
accent = "#ff7eb6"

[terminal]
background = "#1d1219"

[shape]
round = 1.8

[texts.ko]
"window.teams" = "정원"
```

![분홍 강조 색, 둥근 모서리, 바뀐 제목](../examples/images/ko/guide-looks.png)

- `text`, `background`, `accent` 셋이면 된다. 나머지 색은 Handler 가 여기서 만들어 낸다.
- `use` 를 쓰면 플러그인을 켜자마자 그 테마가 보인다. 사용자가 이미 고른 테마가 있으면 그것이 남는다. 바꾸는 곳은 설정의 「테마」다.
- 플러그인 없이 테마만 써 볼 수도 있다. 파일을 `~/.config/handler/themes/garden/theme.toml` 에 둔다.
- 저장하면 모든 창이 바로 바뀐다. 없는 이름은 건너뛰고, 몇 번째 줄인지와 가장 비슷한 이름을 설정의 「테마」에서 알려 준다.
- 내 화면에서는 앱의 변수(`var(--hd-text)`, `var(--hd-accent)`, `var(--hd-separator)` 등)를 쓴다. 어느 테마에서나 어울린다. 목록은 [참고서](plugins.ko.md#모양)에 있다.
- 테마 없이 낱말 몇 개만 바꾸려면 플러그인 폴더에 `app-locales/ko.json` 을 둔다. 키는 `packages/shared/src/locales/ko.json` 에 있다. 승인 창의 말은 바꿀 수 없다.
- **흔한 실수:** CSS 에서 Handler 의 클래스 이름에 기댄다. 판마다 바뀔 수 있다. 변수나 `[data-part="sidebar"]` 같은 [조각 이름](#조각-바꾸고-감싸기)을 쓴다.

## 앱 전체를 뜯어고치기

위의 자리들은 Handler 에 무언가를 더한다. 여기부터는 이미 있는 것을 바꾼다. Handler 로 보이지 않는 창까지 만들 수 있다. 저장소를 갈라 내거나 새로 묶을 일은 없다.

테마와 이 부분의 나머지는 모두 Handler 0.2.0 이상에서 된다. 매니페스트에 `min_handler_version = "0.2.0"` 을 적어, 되지 않는 판에 설치되는 일을 막는다.

| 바꾸는 것 | 쓰는 것 |
|---|---|
| 모양과 소리 전부 | [`theme.toml`](#모두-바꾸는-테마) |
| 화면의 한 조각 | [`registerPart`](#조각-바꾸고-감싸기) |
| 누르고 보내고 열 때 일어나는 일 | [`intercept`](#일어나기-전에-끼어들기) |
| 모든 것이 놓이는 자리 | [`registerLayout`](#내-배치) |
| 터미널이 보이는 곳. 그림 속도 된다 | [`mountPane`, `mirrorTerminal`](#어디에나-놓는-터미널) |
| 칸을 게임으로 | [캔버스, WebGL, 소리](#칸-안의-게임) |

잘못 만들어도 빠져나올 수 있다. 플러그인이 화면을 가리거나 창이 멈추면 「보기」 메뉴의 「플러그인과 테마 모두 끄기」를 고르거나 `Cmd+Shift+Option+P`(Windows 와 Linux 는 `Ctrl+Shift+Alt+P`)를 누른다. 다시 누르면 켜진다. 그동안 데몬 코드는 계속 돌지만 요청에는 끼어들지 않는다. Handler 가 켜지다 멈췄으면 다음에 켤 때 안전 모드를 권한다. `--safe-mode` 로 켜도 된다.

### 모두 바꾸는 테마

색은 시작일 뿐이다. 같은 `theme.toml` 로 단추마다 그린 테두리를 두르고, 사이드바 뒤에 움직이는 그림을 깔고, 아이콘을 바꾸고, 에이전트가 끝나면 소리를 낸다.

```toml plugin=theme file=handler-plugin.toml
[config.theme]
use = ["my.dice"]
```

```toml plugin=theme file=theme.toml
name = "영수증"
base = "light"

[colors]
background = "#f4efe2"
text = "#2b2620"
accent = "#b3261e"

[terminal]
background = "#fffdf6"
text = "#2b2620"

[fonts]
text = "Courier New, monospace"
heading = "Courier New, monospace"

[shape]
round = 0
line = 2
shadow = "none"

[parts.button]
fill = "#fffdf6"
border = 2
line = "#2b2620"
shadow = "3px 3px 0 #2b2620"

[parts.team]
on_fill = "#2b2620"
on_text = "#fffdf6"

[motion]
press = 3
appear = "pop"
```

![검정과 미색에 네모난 단추로 바뀐 Handler](../examples/images/ko/guide-theme.png)

| 절 | 바꾸는 것 |
|---|---|
| `[colors]`, `[terminal]`, `[syntax]` | 앱, 터미널, 코드의 색 |
| `[fonts]`, `[shape]`, `[motion]` | 글꼴(파일을 넣어도 된다), 모서리, 간격, 선, 그림자, 움직임 |
| `[backgrounds]` | 창, 사이드바, 대화, 대시보드 등의 뒤에 까는 그림과 무늬. 움직이게 할 수도 있다 |
| `[parts.<이름>]` | 단추, 탭, 칸, 말풍선, 대화 상자 등 마흔 가지가 넘는 것의 테두리와 바탕과 글. `image` 에는 아홉 조각 그림을 쓰므로 손으로 그린 틀이 어느 크기에나 맞는다 |
| `[icons]`, `[status]`, `[cursors]` | 내가 그린 그림. 움직여도 된다 |
| `[sounds]` | 보낼 때, 끝났을 때, 물을 때의 소리 |
| `[stage]` | 창 아래의 띠. 에이전트마다 인물이 하나씩 서고, 일하는 동안 걷는다 |
| `[texts.<언어>]` | Handler 의 말 |

- 그림은 같은 폴더에 둔다. 도트 그림이면 `pixelated = true` 를 더한다. 그래야 번지지 않는다.
- 다른 테마에서 시작하려면 `extends = "example.paper"` 를 쓰고 다른 것만 적는다.
- 승인 창은 어느 테마에서나 읽힌다. 승인 창, 계획, 폴더를 믿을지 묻는 창의 말은 바꿀 수 없다. 「허용」과 「거절」은 늘 단색 바탕에 나온다. 명령과 고친 내용을 비롯해 그 창의 색이 너무 흐리면 Handler 가 고쳐 보인다. 그 창의 글자는 늘 시스템 글꼴이다. 글꼴 파일은 「거절」을 「허용」처럼 그릴 수도 있다.
- 아이콘을 모두 그리려면 픽셀 퀘스트의 [`theme.toml`](../examples/plugins/pixel-quest/theme.toml) 에서 `[icons]` 를 본다. 이름이 빠짐없이 있다.
- 문법이 틀린 `theme.toml` 을 저장하면 창은 마지막으로 되던 모양을 그대로 두고, 설정의 「테마」에 몇 번째 줄인지 보인다.
- macOS 의 신호등 단추, 시스템 메뉴, 확인 창은 운영체제가 그린다. 테마로 바꿀 수 없다.
- Handler 를 도트 게임처럼 바꾼 [픽셀 퀘스트](../examples/plugins/pixel-quest)와 밝은 테마 [종이](../examples/plugins/paper)를 본다.
- **흔한 실수:** 한 곳만 보고 색을 고른다. 설정의 「테마」가 읽기 어려운 글을 모아 보이고 알맞은 색을 권한다.

### 조각 바꾸고 감싸기

화면의 조각에는 `sidebar.team`, `tabs.tab`, `chat.message`, `toast` 처럼 모두 이름이 있다. `registerPart` 는 그 조각을 바꾸거나, 감싸거나, 옆에 무언가를 더한다.

```js plugin=part file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerPart("sidebar.team", {
    place: "wrap",
    create({ props, original }) {
      const level = h("span", { style: "position: absolute; right: 12px; top: 8px; font-size: 11px" });
      const draw = ({ title }) => void (level.textContent = `Lv. ${title.length}`);
      draw(props);
      return { element: h("div", { style: "position: relative" }, original, level), update: draw };
    },
  });

  api.registerPart("sidebar", {
    place: "end",
    create: () => ({ element: h("p", { style: "margin: 8px 16px; font-size: 12px" }, "🌙 안녕히 주무세요") }),
  });
}
```

![레벨이 붙은 워크스페이스와 사이드바 끝의 한 줄](../examples/images/ko/guide-part.png)

| `place` | 하는 일 |
|---|---|
| `replace` | 원래 것 대신 내 것을 보인다. 여럿이 바꾸면 `order` 가 가장 큰 것이 보인다 |
| `wrap` | 원래 요소를 받아 내 것으로 둘러싼다 |
| `before`, `after` | 조각의 앞이나 뒤 |
| `start`, `end` | 조각 안의 맨 앞이나 맨 뒤 |

- 이름을 모르면 검색에서 「화면 조각 살펴보기」를 부르고 아무 데나 가리킨다. 이름, 코드가 받을 값, 붙여 넣을 코드가 나온다. 이름은 [참고서](plugins.ko.md#화면-조각)에 모두 있다.
- `when(props)` 로 한 경우만 고른다. `when: ({ kind }) => kind === "tool"` 을 준 `chat.message` 조각은 도구 줄만 바꾼다.
- CSS 에서도 같은 이름을 쓴다: `[data-part="sidebar.team"] { … }`. 클래스 이름과 달리 판이 바뀌어도 그대로다.
- 조각이 오류를 내면 Handler 가 그 조각만 빼고 원래 것을 되돌린 뒤 파일과 줄 번호를 알려 준다.
- 승인 창(`chat.approval`)에는 `before` 와 `after` 만 된다. CSS 나 그림으로는 「허용」과 「거절」을 가리거나 다른 말로 바꿀 수 없다. 나쁜 뜻을 가진 코드까지 막지는 못하니, 플러그인은 믿는 곳에서만 받는다.
- **흔한 실수:** `update` 에서 모두 새로 그린다. 값이 바뀔 때마다 돈다. 달라진 글만 바꾼다.

### 일어나기 전에 끼어들기

`intercept` 는 사람과 Handler 사이에 선다. `next` 를 부르면 그대로 일어나고, 다른 값을 넘기면 바뀌고, 부르지 않으면 막힌다.

```js plugin=intercept file=app.js
export function activate(api) {
  api.intercept("message.send", async (message, next) => {
    if (!message.text.startsWith("짧게: ")) return next(message);
    await next({ ...message, text: `${message.text.slice(4)}\n\n한 문장으로 답해 주세요.` });
  });

  api.intercept("menu", ({ items }, next) => next({ items: [...items, { label: "손 흔들기", action: () => api.ui.toast("👋") }] }));
}
```

![「짧게:」로 시작한 글에 한 줄이 더 붙어 나간 모습](../examples/images/ko/guide-intercept.png)

| 지점 | 받는 것 |
|---|---|
| `key` | 앱이 쓰기 전의 키. `true` 를 주면 내가 갖는다 |
| `action` | Handler 와 플러그인의 모든 동작. 번호로 탭을 바꾸는 단축키와 검색 열기도 온다 |
| `message.send` | 사람이 쓴 글이 에이전트에게 가기 전. 입력창뿐 아니라 대시보드의 답, 승인 창의 메모, 새 작업의 첫 글도 온다 |
| `message.show` | 그리기 전의 답 |
| `pane.open` | 새 워크스페이스, 탭, 칸 나누기, 대화. 플러그인 탭과 파일·폴더·변경·콘솔 탭도 온다. 이미 있는 칸을 옮기거나 옆 패널을 여는 것은 빠진다 |
| `notification` | 알림 |
| `menu` | 오른쪽 클릭 메뉴의 줄 |
| `request` | 창이 데몬에 시키는 모든 일. 승인에 답하는 것과 `plugin.`, `client.`, `server.` 로 시작하는 것은 빠진다 |

- 명령줄이나 다른 창에서 온 것까지 잡으려면 데몬 코드에서 `api.intercept(메서드, 함수)` 를 쓴다.
- **흔한 실수:** `next` 앞에 `return` 이나 `await` 를 빠뜨린다. 그 뒤의 코드가 너무 일찍 돈다.
- **흔한 실수:** `key`, `message.show`, `notification`, `menu` 에서 오래 걸리는 일을 하거나 `async` 함수를 쓴다. 프로미스를 기다려 주지 않는다. `key`, `message.show`, `menu` 의 `async` 함수는 건너뛰고 오류를 알린다.

### 내 배치

배치는 사이드바, 탭 줄, 칸을 어디에 놓을지 정한다. 빼 버릴 수도 있다.

```js plugin=layout file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerLayout({
    id: "mirrored",
    title: "좌우 바꾸기",
    create({ part }) {
      const element = h("div", { style: "display: grid; height: 100%; background: var(--hd-bg); grid-template: 48px 1fr / 76px 1fr auto" });
      const place = (name, area) => {
        const piece = part(name);
        piece.style.gridArea = area;
        element.append(piece);
      };
      place("tabs", "1 / 2");
      place("panes", "2 / 1 / 3 / 3");
      place("sidebar", "1 / 3 / 3 / 4");
      return { element };
    },
  });
}
```

![오른쪽으로 옮긴 사이드바](../examples/images/ko/guide-layout.png)

- 왼쪽의 76px 은 macOS 의 창 단추가 탭과 겹치지 않게 비워 둔 것이다.
- 사용자는 검색의 「기본 배치로 바꾸기」로 오간다.
- `main` 을 놓지 않으면 대시보드와 설정이 내 배치 위에 열린다. 없어지는 일은 없다.
- **흔한 실수:** 내 요소에 배경을 주지 않는다. Handler 의 조각이 구석까지 덮지는 않아서 빈 곳이 하얗게 보인다. `background: var(--hd-bg)` 를 준다.
- [책상 배치 예시](../examples/plugins/desk-layout)에는 사이드바도 탭 줄도 없다. `mountPane` 으로 칸 하나를 책상 가운데에, 나머지를 그 둘레에 놓는다.

### 어디에나 놓는 터미널

`api.host.mountPane(칸 ID)` 는 진짜 칸이 든 요소를 준다. 원하는 데 놓는다. `api.host.mirrorTerminal(칸 ID)` 는 터미널을 캔버스에 그린다. 늘리고, 기울이고, 3D 화면에 입힐 수 있다.

```toml plugin=mirror file=handler-plugin.toml
[[panes]]
id = "cinema"
title = "영화관"
placement = "tab"
```

```js plugin=mirror file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerView(
    "cinema",
    () => {
      const terminal = api.host.snapshot()?.panes.find(({ kind }) => kind === "terminal");
      const mirror = terminal ? api.host.mirrorTerminal(terminal.pane_id, { scale: 1 }) : null;
      if (mirror) mirror.canvas.style.cssText = "width: 80%; transform: rotateX(24deg); box-shadow: 0 40px 80px #000";
      const element = h("div", { tabindex: "-1", style: "display: grid; height: 100%; place-items: center; perspective: 900px" }, mirror?.canvas ?? "터미널을 먼저 여세요");
      return { element, focus: () => mirror?.focus(), dispose: () => mirror?.dispose() };
    },
    { tab: { title: "영화관", icon: "terminal" } },
  );
}
```

![영화관 화면처럼 뒤로 누운 터미널](../examples/images/ko/guide-mirror.png)

- `focus()` 를 부르면 그 뒤로 친 글자가 그 터미널로 간다. 거기에 치는 동안에는 화면의 `holdsFocus()` 가 `true` 를 주게 한다. 그러지 않으면 Handler 가 내 요소 밖에 있는 포커스를 도로 가져간다.
- WebGL 에서는 `mirror.onPaint` 가 부를 때마다 `mirror.canvas` 를 `texImage2D` 에 넣는다.
- **흔한 실수:** `dispose()` 를 부르지 않는다. 아무도 보지 않는 탭을 계속 그린다.

### 칸 안의 게임

칸은 내 코드가 든 보통 웹 페이지다. 캔버스, WebGL2, WebGPU, 소리, 게임패드, 마우스 잠금, 전체 화면이 되고 WebAssembly 와 작업자 스레드도 된다.

```toml plugin=game file=handler-plugin.toml
[[panes]]
id = "star"
title = "별"
placement = "tab"
```

```js plugin=game file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerView(
    "star",
    () => {
      const canvas = h("canvas", { tabindex: "0", width: 640, height: 400, style: "width: 100%; height: 100%; object-fit: contain; outline: none" });
      const pen = canvas.getContext("2d");
      const keys = new Set();
      const star = { x: 320, y: 200 };
      let frame = 0;

      canvas.addEventListener("keydown", (event) => keys.add(event.key));
      canvas.addEventListener("keyup", (event) => keys.delete(event.key));

      function draw() {
        star.x += (Number(keys.has("ArrowRight")) - Number(keys.has("ArrowLeft"))) * 4;
        star.y += (Number(keys.has("ArrowDown")) - Number(keys.has("ArrowUp"))) * 4;
        pen.fillStyle = "#0b1026";
        pen.fillRect(0, 0, 640, 400);
        pen.font = "40px sans-serif";
        pen.fillText("⭐️", star.x - 20, star.y + 14);
        frame = requestAnimationFrame(draw);
      }

      return {
        element: canvas,
        focus: () => canvas.focus(),
        shown(visible) {
          cancelAnimationFrame(frame);
          if (visible) draw();
        },
        dispose: () => cancelAnimationFrame(frame),
      };
    },
    { tab: { title: "별", icon: "sparkle" } },
  );
}
```

![화살표로 움직이는 별](../examples/images/ko/guide-game.png)

- 모델, 소리, `.wasm` 파일은 플러그인 폴더에 두고 `api.assets.url("sounds/jump.ogg")` 로 주소를 얻는다. 작업자 스레드는 `api.assets.worker("physics.js")` 로 띄운다.
- [블록 세상 예시](../examples/plugins/block-world)는 칸 하나에서 걷고 쌓는 3D 세상이다. 살아 있는 터미널이 서 있어서 다가가 글자를 칠 수 있다.
- 누르고 있는 키는 이 예처럼 내 요소에서 듣는다. `handleKey` 는 한 번 누르는 키에 쓴다. 거기서 `true` 를 주면 내 요소에는 그 키가 오지 않는다.
- **흔한 실수:** 탭이 가려졌는데도 그린다. `shown(false)` 에서 멈춘다. 그러지 않으면 게임 때문에 다른 것이 모두 느려진다.

## 창 밖의 자리

여기 있는 것은 `app.js` 없이 된다. 그래서 대부분 터미널 화면과 서버에서도 된다.

### 터미널 프로그램

터미널에서 도는 프로그램이면 무엇이든 팝업, 나눈 칸, 탭으로 연다.

```toml plugin=terminal file=handler-plugin.toml
[[panes]]
id = "hello"
title = "인사"
placement = "popup"
width = 46
height = 9
command = ["sh", "hello.sh"]

[[actions]]
id = "hello"
title = "터미널에서 인사하기"
command = ["handler", "plugin", "pane", "open", "--plugin", "my.dice", "--entrypoint", "hello"]
```

```sh plugin=terminal file=hello.sh
printf '\n  \033[32m●\033[0m 진짜 터미널에서 인사드립니다.\n\n  Enter 를 누르면 닫힙니다. '
read -r _
```

![팝업에서 도는 터미널 프로그램](../examples/images/ko/guide-terminal.png)

- Esc 까지 모든 키가 프로그램으로 간다. 프로그램이 끝나면 칸이 닫힌다.
- 작업 폴더는 플러그인 폴더다. 사용자가 있는 폴더는 `HANDLER_PLUGIN_CONTEXT_JSON` 의 `workspace_cwd` 에서 읽는다.
- **흔한 실수:** 명령을 한 줄 글로 쓴다. 목록으로 쓰고, 셸은 거치지 않는다. 파이프나 `&&` 가 필요하면 `["sh", "-c", "…"]` 로 쓴다.

### 메서드

메서드는 화면이 부르는 명령이다. 표준 입력으로 JSON 을 받고 표준 출력으로 JSON 을 답한다.

```toml plugin=method file=handler-plugin.toml
requires = ["python3"]

[[methods]]
id = "size"
command = ["python3", "-I", "size.py"]
timeout_ms = 10000
```

```python plugin=method file=size.py
import json
import os
import sys

folder = json.load(sys.stdin)["folder"]
files = [entry for entry in os.scandir(folder) if entry.is_file()]
json.dump({"files": len(files), "bytes": sum(entry.stat().st_size for entry in files)}, sys.stdout)
```

```js plugin=method file=app.js
export function activate(api) {
  api.registerAction(
    "size",
    async ({ focused_pane_cwd: folder }) => {
      try {
        const { files, bytes } = await api.call("size", { folder });
        api.ui.toast(`파일 ${files}개, ${bytes}바이트`);
      } catch (error) {
        api.ui.toast("폴더를 재지 못했습니다", api.ui.errorText(error));
      }
    },
    { title: "이 폴더 재기" },
  );
}
```

![메서드의 답](../examples/images/ko/guide-method.png)

- `requires` 는 맨 위 항목이다. 실제 매니페스트에서는 첫 `[표]` 보다 위에 쓴다.
- 오류를 알리려면 표준 오류에 글을 쓰고 0 이 아닌 코드로 끝낸다. `api.call` 이 그 글로 오류를 낸다.
- 부를 때마다 새로 뜨므로 고치면 바로 반영된다. 다시 부를 필요가 없다.
- **흔한 실수:** `print` 로 중간 값을 찍는다. 표준 출력에는 JSON 값 하나만 있어야 한다. 표준 오류에 쓴다.
- **흔한 실수:** `app.js` 에서 바깥 주소로 `fetch` 를 부른다. 창이 막는다. 메서드에서 한다.

### 이벤트

누가 알아야 하느냐에 따라 방법이 셋이다.

| 듣는 쪽 | 방법 |
|---|---|
| 명령 | 매니페스트의 `[[events]]` |
| 화면 | `api.host.bridge.onEvent(({ event, data }) => …)` |
| 데몬 코드 | `api.events.on("tab.created", (data) => …)` |

```toml plugin=events file=handler-plugin.toml
[[events]]
on = "tab.created"
command = ["sh", "count.sh"]
```

```sh plugin=events file=count.sh
mkdir -p "$HANDLER_PLUGIN_STATE_DIR"
echo "$HANDLER_PLUGIN_EVENT_JSON" >> "$HANDLER_PLUGIN_STATE_DIR/tabs.jsonl"
```

```js plugin=events file=app.js
export function activate(api) {
  api.host.bridge.onEvent(({ event, data }) => {
    if (event === "tab_created") api.ui.toast("새 탭", String(data.tab.label));
  });
}
```

![새 탭을 알리는 글](../examples/images/ko/guide-events.png)

- 매니페스트에는 `tab.created` 로 쓰고, 이벤트에는 밑줄을 쓴 `tab_created` 로 온다.
- 에이전트가 끝난 것을 알려면 `pane.agent_status_changed` 에서 `"done"` 을 찾는다. 이벤트 목록은 [참고서](plugins.ko.md#events-startup-build)에 있다.
- `[[startup]]` 은 창이 열릴 때가 아니라 데몬이 켜질 때 돈다.
- **흔한 실수:** 플러그인 폴더에 파일을 쓴다. 새 판을 받으면 폴더가 통째로 바뀐다. `HANDLER_PLUGIN_STATE_DIR` 에 쓴다.

### 터미널의 링크

모양이 맞는 링크를 브라우저 대신 내 동작으로 보낸다.

```toml plugin=links file=handler-plugin.toml
[[actions]]
id = "plant"
title = "식물 열기"

[[link_handlers]]
id = "plant"
title = "식물 열기"
pattern = '^https://plants\.example\.com/(?P<name>\w+)$'
action = "plant"
```

```js plugin=links file=app.js
export function activate(api) {
  api.registerAction("plant", ({ clicked_url: url }) => {
    if (url) api.ui.toast(`누른 식물: ${url.split("/").at(-1)}`, url);
  });
}
```

![터미널의 링크를 누른 뒤의 알림](../examples/images/ko/guide-links.png)

- 사용자는 Cmd 나 Ctrl 을 누른 채 링크를 누른다.
- **흔한 실수:** 정규식이 너무 넓다. `plants` 만 쓰면 그 낱말이 든 주소를 모두 잡는다. `^https://` 로 시작한다.

### `handler` 명령

명령줄에 `handler <이름>` 을 더한다. 데몬이 꺼져 있어도 된다.

```toml plugin=command file=handler-plugin.toml
[[commands]]
name = "greet"
script = "greet.js"
help = "인사하기"
```

```js plugin=command file=greet.js
export async function run(args, cli) {
  if (args.length === 0) {
    cli.err("쓰는 법: handler greet <이름>");
    return 2;
  }
  cli.out(`${args.join(" ")}님, 안녕하세요!`);
  return 0;
}
```

```console
$ handler greet Ada
Ada님, 안녕하세요!
```

- `cli.request(메서드, 값)` 으로 데몬과 말한다. 내 칸을 열 때 쓴다. [발표 예시](../examples/plugins/slides/command.js)의 `command.js` 를 본다.
- **흔한 실수:** Handler 가 이미 쓰는 이름을 쓴다. Handler 의 명령이 돈다. `handler --help` 로 먼저 본다.

### 데몬 안의 코드

창이 없어도 이어져야 하는 일이나, 부를 때마다 잊으면 안 되는 값이 있을 때 쓴다.

```toml plugin=daemon file=handler-plugin.toml
[daemon]
script = "daemon.js"
events = ["guide.grew"]
```

```js plugin=daemon file=daemon.js
export function activate(api) {
  let leaves = 0;

  api.registerMethod("guide.leaves", () => ({ type: "guide_leaves", leaves }));
  api.events.on("tab.created", () => {
    leaves += 1;
    api.events.publish("guide.grew", { leaves });
  });
}
```

```js plugin=daemon file=app.js
export function activate(api) {
  const show = (leaves) => api.setTabBarItem({ text: `🌿 ${leaves}`, title: "탭 하나에 잎 하나" });

  api.host.bridge.onEvent(({ event, data }) => {
    if (event === "guide_grew") show(data.leaves);
  });
  void api.request("guide.leaves").then(({ leaves }) => show(leaves));
}
```

![데몬이 센 잎](../examples/images/ko/guide-daemon.png)

- 데몬 메서드는 지은 이름 그대로 쓴다. `api.request("guide.leaves")` 로 부른다. `api.call` 은 `[[methods]]` 에 쓴다.
- 내는 이벤트는 `events` 에 적어야 한다. 화면에는 밑줄로 바뀌어 오고, 다른 플러그인은 `[[events]]` 에서 쓴다.
- Node 의 모듈만 쓰고 Handler 의 소스는 부르지 않는다. Handler 에서 필요한 것은 모두 `api` 에 있다. npm 패키지는 파일 안에 묶는다.
- 오래 걸리는 계산은 `api.worker` 나 `api.spawn` 으로 한다.
- **흔한 실수:** 자식 프로세스, 파일 감시, 서버를 열어 두고 닫지 않는다. 저장할 때마다 코드를 다시 부르므로 `api.onDispose` 에서 닫는다.

Handler 0.2.0 에서 셋이 더 생겼다. 껐다 켜도 남는 값, 때맞춰 하는 일, 모든 요청에 끼어드는 것이다.

```toml plugin=keeper file=handler-plugin.toml
[daemon]
script = "daemon.js"
```

```js plugin=keeper file=daemon.js
const HOUR = 60 * 60 * 1000;

export function activate(api) {
  const grow = () => {
    const height = (api.storage.get("height") ?? 0) + 1;
    api.storage.set("height", height);
    return { height };
  };

  api.schedule("grow", { every: HOUR }, grow);
  api.registerMethod("guide.grow", grow);
  api.intercept("tab.create", (request, next) => next({ ...request, params: { label: "🌱", ...request.params } }));
}
```

- `api.storage` 는 JSON 값을 남긴다. 파일을 직접 쓰지 말고 이것을 쓴다. 비밀번호는 넣지 않는다.
- `every` 는 밀리초이고 1000 이상이어야 한다. 하루 중 정한 시각이면 `{ at: "09:30" }` 으로 쓴다. 컴퓨터가 자느라 지나친 일은 깨어난 뒤 한 번만 한다. 데몬을 다시 띄우면 `every` 는 처음부터 다시 센다.
- `api.intercept` 에는 모든 창, 명령줄, 다른 플러그인의 요청이 온다. 승인에 답하는 것과 `plugin.`, `client.`, `server.` 로 시작하는 요청에는 끼어들 수 없다.
- **흔한 실수:** 5초를 `{ every: 5 }` 로 쓴다. 5밀리초라는 뜻이라 오류가 난다.

0.2.0 부터는 새 탭 목록에 에이전트를 더하거나, 내 탭이 열려 있는 동안 할 일을 둘 수도 있다.

```toml plugin=agent file=handler-plugin.toml
[daemon]
script = "daemon.js"

[[panes]]
id = "banner"
title = "배너"
placement = "tab"
command = ["sh", "-c", "echo 환영합니다; read -r _"]
```

```js plugin=agent file=daemon.js
export function activate(api) {
  api.registerAgent({ id: "gardener", name: "정원사", command: "./gardener", args: ["--acp"] });

  api.registerPaneKind("banner", {
    opened(pane) {
      api.log(`배너가 열린 탭: ${pane.tab_id}`);
      return () => api.log("배너가 닫힘");
    },
  });
}
```

- `registerAgent` 는 [Agent Client Protocol](https://agentclientprotocol.com) 로 말하는 프로그램이면 된다. 다른 방식으로 말하는 프로그램은 `connect` 를 더해 연결을 플러그인에서 쓴다([참고서](plugins.ko.md#데몬-안에서-도는-코드)). Handler 의 대화 화면을 그대로 쓴다. `./` 로 시작하는 `command` 는 플러그인 폴더에서 찾으므로, 내가 만든 프로그램을 `gardener` 라는 이름으로 거기에 둔다.
- `registerPaneKind` 에는 내 `[[panes]]` 의 `id` 를 준다. 돌려준 함수는 그 칸이 닫힐 때 돈다.

대화를 따라가거나(`talks.attach`), 대화의 지침에 글을 더하거나(`talks.rules`), 탭에 역할을 주거나(`registerTabRoles`), 세션끼리 주고받은 말을 알아보게 하거나(`registerTalkPatterns`), Claude 설정 폴더와 사용량 자료를 대 주는 것도 데몬에서 한다. 이것들은 [참고서](plugins.ko.md#데몬-안에서-도는-코드)에 있다.

## 어느 플러그인에나 필요한 것

### 설정

`[[settings]]` 에 값을 적으면 Handler 가 입력란을 그리고, 종류를 확인하고, 저장한다.

| 어디서 | 읽기 | 바뀐 것 듣기 |
|---|---|---|
| `app.js` | `api.settings.get("sides")` | `api.settings.onChange(draw)` |
| 명령 | 환경 변수 `HANDLER_PLUGIN_SETTINGS_JSON` | 매번 새로 뜨므로 늘 지금 값을 본다 |
| 셸 | `handler plugin settings my.dice` | |

종류는 `string`, `number`, `boolean`, `select` 다. 단추로 내 설정 자리를 열려면 `api.ui.openSettings()` 를 부른다.

`config.toml` 에 있어야 어울리는 값이면 `[[config_keys]]` 를 쓴다. 그 파일을 git 에 두는 사람이 많다.

### 동작과 단축키

`[[actions]]` 에 적은 동작은 검색에 나오고 단축키를 줄 수 있다. 누가 일하는지는 무엇을 적었느냐에 따라 다르다.

| 적은 것 | 도는 것 |
|---|---|
| 매니페스트의 `command` | 데몬이 돌린다. 창이 없어도, 터미널 화면에서도 된다 |
| `app.js` 의 `registerAction` | 창이 돌린다. 화면을 열 수 있다 |
| 둘 다 | 창에서 부르면 창의 것이 돈다 |

`key` 는 권하는 키다. 창은 그 키가 비어 있을 때만 쓰고, 터미널 화면은 쓰지 않는다. 창과 터미널 화면에서 쓸 키를 직접 정하려면 `config.toml` 에 이렇게 적는다.

```toml run=keys
[[keys.command]]
key = "prefix+g"
type = "plugin_action"
command = "my.dice.roll"
```

`prefix` 는 따로 바꾸지 않았으면 `Ctrl+B` 다. 키는 `prefix+…` 로 정한다. `Cmd` 나 `Ctrl` 과 함께 누르는 키는 이미 쓰이는 것이 많다.

화면을 여는 동작에는 `registerAction` 의 셋째 인자로 `{ screen: true }` 를 준다. 없으면 Handler 가 열린 화면을 먼저 닫으므로, 단축키를 두 번 눌러도 내 화면이 닫히지 않는다.

내 단추에서 동작을 부르려면 `api.runAction` 을 쓴다(0.2.0 부터). Handler 의 동작은 `api.runAction("new_tab")` 처럼 [설정 참고서](configuration.md)에 있는 이름으로, 다른 플러그인의 동작은 `api.runAction("example.focus-timer.toggle")` 처럼 부른다. 검색 창은 `"search"` 다.

셸에서는 `handler plugin action invoke my.dice.roll` 로 부른다.

### 값 남기기

| 무엇을 | 어디에 |
|---|---|
| 사용자가 마음먹고 고르는 것 | `[[settings]]` |
| 화면을 쓰던 모습. 접은 줄, 마지막 색 | `api.storage.set(key, text)`. 창이 모두 함께 쓴다 |
| 탭에 보이는 것 | `tab()` 의 `kept` |
| 다시 부를 때 이어 갈 상태 | `save()`. `saved` 로 돌아온다 |
| 파일 | `HANDLER_PLUGIN_STATE_DIR`. 데몬 코드에서는 `api.paths.state` |

사람이 직접 고치는 파일을 둘 폴더는 `handler plugin config-dir my.dice` 가 알려 준다.

### 여러 언어

글은 `locales/en.json`, `locales/ko.json` 에 두고 `api.t` 로 읽는다.

```json plugin=languages file=locales/en.json
{
  "title": "Plants",
  "count": "{count} {count#plant|plants}"
}
```

```json plugin=languages file=locales/ko.json
{
  "manifest.name": "식물",
  "title": "식물",
  "count": "식물 {count}개"
}
```

```js plugin=languages file=app.js
export function activate(api) {
  api.setTabBarItem({ text: api.t("count", { count: 1 }), title: api.t("title") });
}
```

- `manifest.` 으로 시작하는 키는 매니페스트의 글을 바꾼다. `manifest.actions.roll.title` 처럼 쓴다.
- 지금 언어에 없는 글은 `en.json` 에서 가져온다.
- `{count#plant|plants}` 는 수에 맞는 낱말을 고른다.
- 띄운 프로그램은 `HANDLER_LANGUAGE` 로 언어를 받는다.

### 다른 플러그인과 함께 쓰기

- **기능을 내준다**(0.2.0 부터). `api.provide("weather", "1.2.0", { now: () => "sunny" })` 로 내주면 다른 플러그인이 `api.use("weather", "1.1")` 로 받아 쓴다. 그 판을 내주는 플러그인이 없으면 `null` 이다. 생기고 사라지는 것은 `api.onService` 로 듣는다.
- **코드 대신 자료를 나눈다.** 매니페스트에 `[[garden_plants]]` 같은 표를 둔다. 다른 플러그인의 데몬 코드가 `api.tables("garden_plants")` 로 모든 플러그인에서 읽는다. 그 표를 `tables` 에 적은 플러그인이 설치되기 전에는 `handler plugin check` 가 모르는 키라고 한다.
- **자리를 낸다.** 내 화면에 다른 플러그인이 덩이를 넣게 할 수 있다. `handler-plugin://local/app.js` 의 `new SectionPlace("plants", visible)` 로 자리를 만들면 다른 플러그인이 `api.registerSection("plants", …)` 를 부른다.
- **이벤트를 낸다.** `events` 에 적은 이벤트는 다른 플러그인의 `[[events]]` 명령을 돌릴 수 있다.
- **앱의 부품을 쓴다.** `import { safeMarkdown } from "handler-plugin://local/app.js"` 로 앱이 쓰는 것을 그대로 쓴다. 판마다 이름이 바뀔 수 있으니 `api` 로 되면 `api` 를 쓴다.

### 터미널 화면과 다른 컴퓨터에서

Handler 는 터미널 안에서도 돈다. ssh 로 들어갔을 때 쓴다. 거기에는 브라우저 페이지가 없으므로 창 코드를 부르지 않는다.

| 플러그인의 부분 | 터미널 화면 | 다른 컴퓨터에 붙은 창 |
|---|---|---|
| `command` 가 있는 `[[panes]]`, `[[commands]]`, `[[events]]`, `[[startup]]`, `[daemon]` | 된다 | 된다. 데몬이 도는 컴퓨터에서 돈다 |
| `command` 가 있는 `[[actions]]` | 된다 | 된다 |
| `app.js` 가 맡는 `[[actions]]` | 그 컴퓨터에 창이 열려 있어야 한다 | 부르지 않는다 |
| `app.js` 의 화면, 사이드, 탭, 팝업 | 창을 열라는 글이 나온다 | 부르지 않는다 |

ssh 로도 쓰게 하려면 일은 명령이 하고 `app.js` 는 그것을 편하게 부르는 쪽으로 만든다. [스네이크 예시](../examples/plugins/snake/handler-plugin.toml)에는 창 코드가 없다.

## 고장 찾기

| 보이는 것 | 볼 곳 |
|---|---|
| 아무 일도 없다 | `handler plugin check <폴더>`, 그다음 `handler plugin list`. 켜져 있는가 |
| 설정에 「문제 있음」 | 그 플러그인을 누른다. 오류와 함께 파일과 줄 번호가 나온다 |
| 프로그램이 없다 | `requires` 가운데 찾지 못한 것이 설정에 나온다 |
| 화면이 비었다 | 「보기」 메뉴에서 여는 개발자 도구의 콘솔. 오류는 `plugin <ID>:` 로 시작한다 |
| 명령이 아무 일도 안 한다 | `handler plugin log list --plugin <ID>` 가 출력과 종료 코드를 보여 준다 |
| 메서드의 답이 이상하다 | 직접 돌려 본다: `echo '{"folder":"/tmp"}' \| python3 -I size.py` |
| 데몬 플러그인이 조용하다 | `~/.config/handler/daemon.log`. 플러그인을 껐다 켠다 |
| 화면이 가려지거나 멈췄다 | 「보기」 메뉴의 「플러그인과 테마 모두 끄기」(0.2.0 부터) |

일하는 동안 도움이 되는 것이 둘 있다.

- 개발자 도구의 콘솔에서 `handlerApp.bridge.request("session.snapshot")` 처럼 요청을 바로 해 본다. 내 코드가 볼 수 있는 워크스페이스, 탭, 칸이 모두 나온다.
- VS Code 같은 편집기에서는 타입이 틀린 곳에 빨간 줄을 그어 준다. 첫 줄에 적을 것과 `tsconfig.json` 은 [참고서](plugins.ko.md#처음-만들기)에 있다.

## 시험

계산은 화면 밖으로 빼서 쓰던 도구로 시험한다. JavaScript 는 `node --test` 면 된다.

```js run=test
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast } from "./color.js";

test("흰 바탕의 검은 글자가 가장 또렷하다", () => {
  assert.equal(Math.round(contrast("#000000", "#ffffff")), 21);
});
```

내 설정을 건드리지 않고 플러그인 전체를 써 보려면 설정 폴더가 따로인 Handler 를 하나 더 띄운다. 저장소를 받아 `npm ci` 를 한 뒤에 한다.

```sh
HANDLER_CONFIG_DIR="$PWD/.tmp/try" npm run dev
```

나눠 주기 전에 이것을 본다.

- `handler plugin check` 가 `no problems` 라고 한다
- 껐다 켜도 되고, 끄면 아무것도 남지 않는다
- `app.js` 를 열 번 저장해도 타이머가 열 개가 되지 않는다
- 빈 폴더, git 저장소가 아닌 곳, 네트워크가 없을 때도 알아들을 말을 한다
- 테마 둘(Dracula 와 Solarized 등)에서 글이 읽힌다
- `platforms` 에 적은 곳에서 모두 돌려 봤다

이 저장소는 `node examples/test.mjs` 로 예시와 이 글을 시험한다. `node examples/window.mjs` 는 예시를 진짜 창에서 하나씩 연다.

## 올리고 새 판 내기

폴더를 GitHub 저장소에 올리면 끝이다. 사람들은 이름으로 설치한다.

```sh
handler plugin install <소유자>/<저장소>
handler plugin install <소유자>/<저장소>/<폴더> --ref v1.0.0
```

Handler 는 그 플러그인이 돌릴 수 있는 명령을 모두 보여 주고 물어본 뒤에 설치한다. `--ref` 에는 태그, 브랜치, 커밋을 쓴다.

- **새 판.** `version` 을 올려 push 하고 `handler plugin update` 를 돌리라고 알린다. 가장 새로운 커밋이나, `--ref` 로 고른 것을 받는다.
- **이름 바꾸기.** 옛 ID 는 `aliases` 에, 옛 동작 이름은 그 동작의 `aliases` 에 둔다. 단축키가 그대로 통한다.
- **새 Handler 가 필요할 때.** `min_handler_version` 을 적는다. 옛 Handler 는 설치하지 않고 이유를 알려 준다.
- **묶어야 할 때.** 묶은 파일을 커밋한다. `[[build]]` 로 내려받은 뒤에 명령을 돌릴 수도 있지만, 그러면 설치하는 사람마다 내 도구가 있어야 한다.
- **README 에 넣을 것.** 그림, 단축키 목록, 읽고 쓰는 것, 필요한 프로그램.

### herdr 에서 가져오기

herdr 용 플러그인은 고치지 않아도 돈다. Handler 가 `herdr-plugin.toml` 도 읽는다.

```sh
handler plugin install <소유자>/<저장소>
handler import herdr
```

`install` 은 플러그인 하나를 받는다. `import herdr` 는 이미 쓰던 것을 설정과 자료까지 가져온다. 0.9.5 보다 새로운 herdr 가 필요한 플러그인은 설치할 수 없다.

herdr 플러그인에 Handler 용 화면을 붙이려면 옛 파일 옆에 `handler-plugin.toml` 을 둔다. Handler 는 이것을 먼저 읽고, herdr 는 제 것을 계속 쓴다. 다른 점은 [참고서](plugins.ko.md#herdr-플러그인)에 있다.

## 권한과 보안

**플러그인은 내가 할 수 있는 일을 다 할 수 있다.** Handler 는 플러그인을 가둬 두지 않는다.

| 부분 | 닿는 곳 |
|---|---|
| 명령과 데몬 코드 | 내 파일, 네트워크, 로그인해 둔 모든 프로그램 |
| `app.js` | 데몬의 모든 메서드. 터미널에 글을 치고 대화를 읽을 수 있다. 바깥 주소로 직접 보내지는 못한다 |

플러그인을 설치할 때:

- 만든 사람이나 코드를 믿을 수 있는 것만 설치한다. `handler plugin install` 이 돌릴 명령을 보여 준다. `daemon.js` 와 스크립트도 읽는다.
- 살펴본 판을 `--ref <커밋>` 으로 고정하고, 새 판을 받기 전에 바뀐 것을 본다.
- 쓰지 않는 것은 끈다.

플러그인을 만들 때:

- **설정, `storage`, `kept` 에 비밀값을 넣지 않는다.** 글자 그대로 저장된다. 사용자가 이미 로그인해 둔 도구(`gh`, `aws` 등)를 쓰거나, 필요한 순간에 시스템의 키체인에서 읽는다.
- **비밀값을 출력하지 않는다.** 명령의 출력은 플러그인 기록에 남는다.
- **인자는 목록으로 넘긴다.** `["git", "-C", folder, "log"]` 로 쓰면 이름이 `; rm -rf ~` 인 폴더도 이상한 이름일 뿐이다. 셸 문장 안에서는 명령이 된다.
- **내가 쓰지 않은 글로 HTML 을 만들지 않는다.** `h("p", {}, text)` 는 안전하고 `innerHTML` 은 위험하다. 마크다운에는 `safeMarkdown` 을 쓴다.
- **지우기 전에 묻는다.** `api.ui.confirm` 을 쓰거나, [브랜치 정리 예시](../examples/plugins/branch-sweeper/app.js)처럼 되돌릴 수 있게 한다.
- **위험한 메서드는 좁힌다.** `registerMethod(이름, 함수, { windowOnly: true })` 는 Handler 창에서 온 것만 받는다.

## 다음에 볼 것

- [온전한 플러그인 예시](../examples/README.ko.md). 저마다 다른 자리를 쓴다
- [플러그인 참고서](plugins.ko.md)
- 필요한 자리가 없으면 [이슈](https://github.com/jinhyeokfang/handler/issues)에 어떤 자리가 없는지 적어 준다

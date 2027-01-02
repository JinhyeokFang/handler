# 플러그인

[English](plugins.md) · 한국어

플러그인은 폴더 하나다. 앱을 고치지 않고 화면, 왼쪽 메뉴, 사이드 화면, 명령과 단축키, 검색 묶음, 데몬 메서드, 설정값을 더한다. Handler 에 딸려 오는 플러그인은 없다.

플러그인은 두 부분으로 나뉜다. 화면은 `app.js` 가 Handler 창 안에서 그리고, 파일을 읽거나 명령을 실행하는 일은 데몬이 따로 띄우는 프로세스가 맡는다. 둘 다 있어도 되고 하나만 있어도 된다.

이 글은 찾아보는 참고서다. 만들면서 배우려면 [플러그인 가이드](plugin-guide.ko.md)부터 본다. 온전한 플러그인은 [예시](../examples/README.ko.md)에 있다.

> **믿을 수 있는 플러그인만 설치한다.** 플러그인 명령은 내 계정 권한으로 실행되어 내 파일을 읽고 쓸 수 있고, `app.js` 는 Handler 창의 모든 기능을 쓴다. 이를 막는 장치는 없다. 자세한 것은 [권한](#권한)에 있다.

## 처음 만들기

`python3` 이 있어야 한다. 예제가 메서드 하나를 Python 으로 만든다.

```sh
handler plugin new my.hello ~/my-hello
handler plugin check ~/my-hello
handler plugin link ~/my-hello
```

`--kind` 로 다른 시작을 고른다. `screen`(적지 않으면 이것), `theme`, `game`, `command`, `wrap` 이 있다.

`link` 를 마치면 왼쪽 메뉴에 「인사말」이 생긴다. 누르면 인사말과 지금 시각이 나온다. 앱을 다시 켜지 않아도 된다.

| 파일 | 내용 |
|---|---|
| `handler-plugin.toml` | 정보 파일(매니페스트). 플러그인에 무엇이 있는지 적는다 |
| `app.js` | 화면. `activate(api)` 를 내보낸다 |
| `style.css` | 화면 모양 |
| `greet.py` | 데몬이 띄우는 메서드 |

이제 `app.js` 의 `"인사말"` 을 다른 말로 바꿔 저장해 본다. 저장하면 앱이 0.4초쯤 뒤에 플러그인을 다시 부른다. 설정의 「플러그인」에서 인사말 값을 바꾸면 화면 글도 바뀐다.

`app.js` 에서 화면을 더하는 부분만 줄이면 이렇다.

```js
export function activate(api) {
  const { h } = api.ui;
  api.registerScreen({
    id: "main",
    title: "인사말",
    icon: "bolt",
    create() {
      const answer = h("p", {}, "");
      const element = h("div", { class: "plugin-page" }, answer);
      async function load() {
        const { text } = await api.call("greet", { hour: new Date().getHours() });
        answer.textContent = text;
      }
      return { element, opened: load };
    },
  });
}
```

`app.js` 는 브라우저가 그대로 읽는 ES 모듈이다. 같은 폴더의 다른 파일은 `import "./other.js"` 로 부른다. npm 패키지를 쓰려면 미리 한 파일로 묶는다.

타입은 이 저장소의 `packages/shared/src/plugin-api.ts` 에 있다. `app.js` 를 JavaScript 로 쓰더라도 첫 줄에 타입을 적고 플러그인 폴더에 `tsconfig.json` 을 두면, 저장소에서 `npx tsc -p <플러그인 폴더>` 를 실행해 없는 이름과 틀린 값을 찾을 수 있다.

```js
/** @param {import("<Handler 저장소>/packages/shared/src/plugin-api.js").PluginApi} api */
export function activate(api) {}
```

```json
{
  "compilerOptions": { "allowJs": true, "checkJs": true, "noEmit": true, "strict": true, "skipLibCheck": true, "target": "ES2023", "module": "NodeNext", "lib": ["ES2023", "DOM", "DOM.Iterable"], "typeRoots": ["<Handler 저장소>/node_modules/@types"], "types": ["node"] },
  "include": ["app.js"]
}
```

`api.call` 의 결과는 타입을 모르는 값(`unknown`)이다. `const rows = /** @type {{ title: string }[]} */ (await api.call("rows"));` 처럼 모양을 적어 쓴다.

### 고치는 동안

- `handler plugin check <폴더>` 는 모르는 키, 없는 파일, 찾지 못한 명령, 빠진 `activate` 를 알려 준다. 문제가 있으면 종료 코드가 1이다.
- 앱은 플러그인 폴더를 하위 폴더까지 지켜본다. 코드, 그림, 소리, 영상, 글꼴, `.json`, `.txt` 를 저장하면 다시 부른다. `node_modules` 와 점으로 시작하는 폴더는 보지 않는다. 플러그인이 스스로 쓰는 파일은 이 폴더에 두지 않는다. 쓸 때마다 다시 불린다.
- 메서드 파일은 부를 때마다 새로 띄우므로 고친 것이 바로 실행된다.
- `activate` 가 실패하면 앱에 알림이 뜨고 설정의 「플러그인」에 「문제 있음」이 파일과 줄 번호와 함께 보인다. 다른 플러그인과 앱에는 영향이 없다.
- 동작·이벤트·시작 명령의 출력은 `handler plugin log list --plugin <ID>` 로 본다.
- `create`, `render` 처럼 앱이 부르는 함수, 단추를 누를 때 도는 함수, `async` 함수에서 난 오류는 파일과 줄 번호와 함께 알림으로 뜨고 설정의 「플러그인」에도 남는다. 같은 오류는 사용자가 다시 눌렀을 때만 다시 알린다. 개발자 도구의 콘솔에도 `plugin <ID>:` 로 시작하는 줄로 남는다. 보기 메뉴에서 연다.

## 정보 파일

이름은 `handler-plugin.toml` 이다. 없으면 `herdr-plugin.toml` 을 찾는다.

### 맨 위

| 키 | 필수 | 뜻 |
|---|---|---|
| `id` | 예 | 플러그인 ID. 영문자, 숫자, `.` `_` `-` `:` 로 120자까지. `이름.기능` 꼴이면 겹치지 않는다 |
| `name` | 예 | 설정과 검색에 보이는 이름 |
| `version` | 예 | 판 |
| `description` | | 설정에 보이는 한 줄 설명 |
| `platforms` | | `"macos"`, `"linux"`, `"windows"` 가운데 되는 것. 적지 않으면 경고가 나온다 |
| `min_handler_version` | | 이보다 낮은 Handler 에는 설치되지 않는다. `"0.1.0"` 꼴 |
| `aliases` | | 이 플러그인이 예전에 쓰던 ID 목록. 옛 ID 로 부른 명령, 칸, 단축키가 이 플러그인으로 온다 |
| `[plugin_aliases]` | | 다른 플러그인의 옛 ID. `"old.side" = "handler.side"` 처럼 적으면 이 플러그인이 켜져 있는 동안 옛 ID 로 부른 것이 그 플러그인으로 간다. `"old.files.open" = "handler.side.toggle-folder"` 처럼 동작 하나를 적어도 된다. 설치 폴더에 옛 이름의 링크도 만든다. 옛 ID 의 플러그인이 설치돼 있으면 그 플러그인이 받는다 |
| `[pane.env]` | | 새 칸에 더할 환경 변수. `"TEAM_PANE" = "${HANDLER_PANE_ID}"` 처럼 칸에 있는 값을 가져다 쓸 수 있고, 가져올 값이 없으면 그 변수는 넣지 않는다. `HANDLER_`, `HERDR_` 로 시작하는 이름과 `PATH`, `HOME`, `SHELL`, `TERM`, `ZDOTDIR`, `CLAUDE_CONFIG_DIR` 은 정할 수 없다 |
| `[pane.claude_flags]` | | Claude 칸에 주는 Handler 깃발의 다른 이름. `"--handler-old" = "--handler-new"` 처럼 적는다 |
| `requires` | | 있어야 하는 명령 이름의 목록. 예: `["python3"]`. 하나라도 없으면 이 플러그인을 켜지 않는다. 시작 명령과 이벤트도 실행하지 않고, 설정의 「플러그인」에 없는 명령이 보인다 |
| `enabled_by_default` | | 앱에 묶어 넣는 플러그인에만 쓴다. `false` 면 꺼진 상태로 설치된다 |

### `[app]`: 화면 코드

| 키 | 필수 | 뜻 |
|---|---|---|
| `script` | 예 | 앱이 부를 파일. 플러그인 폴더 안이어야 한다 |
| `style` | | 함께 붙일 CSS 파일 |

### `[[methods]]`: 화면이나 CLI 가 부르는 명령

| 키 | 필수 | 뜻 |
|---|---|---|
| `id` | 예 | 메서드 이름. 영문자, 숫자, `_` `-` |
| `command` | 예 | 실행할 명령과 인자의 목록. 셸을 거치지 않는다 |
| `timeout_ms` | | 기다릴 시간. 100~600000, 적지 않으면 15000 |

### `[daemon]`: 데몬 안에서 도는 코드

| 키 | 필수 | 뜻 |
|---|---|---|
| `script` | 예 | 데몬이 부를 파일. 플러그인 폴더 안이어야 하고 `activate(api)` 를 내보낸다 |
| `events` | | 이 플러그인이 내는 이벤트 이름의 목록. `"묶음.이름"` 꼴. 다른 플러그인이 `[[events]]` 의 `on` 으로 받는다 |
| `tables` | | 이 플러그인이 다른 플러그인의 정보 파일에서 읽는 표 이름. `handler plugin check` 가 그 표를 모르는 키로 치지 않는다 |

이 코드는 Handler 데몬과 같은 프로세스에서 사용자의 권한으로 돈다. `handler plugin install` 은 설치하기 전에 `code inside the daemon` 줄로 알린다. 쓰는 법은 아래 「데몬 안에서 도는 코드」에 있다.

### `[[commands]]`: `handler` 에 더할 명령

| 키 | 필수 | 뜻 |
|---|---|---|
| `name` | 예 | `handler <name> …` 이 된다. 영문 소문자, 숫자, `-`. Handler 의 명령과 같은 이름이면 Handler 의 것이 돈다 |
| `script` | 예 | 부를 파일. `run(args, cli)` 를 내보내고 종료 코드를 돌려준다. 데몬이 꺼져 있어도 돈다 |
| `help` | | `handler --help` 에 보일 한 줄 |
| `help_file` | | `--help` 로 보일 글. `{ "이름": "글", "이름 하위명령": "글" }` 꼴의 JSON 파일이다. 글의 `--옵션 <값>` 줄을 읽어 `--옵션=값` 으로 적은 것도 받는다 |

`cli` 에는 `config()`, `section(이름)`, `paths`, `request(메서드, 값)`, `out(글)`, `err(글)` 이 있다. `help_file` 이 없으면 `run` 이 `--help` 도 받는다.

### `[[config_keys]]`: `config.toml` 에 더할 항목

`config.toml` 에 이 플러그인만의 절이나 항목을 둔다. 적은 항목은 플러그인을 꺼 두어도 모르는 항목이라고 알리지 않는다.

| 키 | 필수 | 뜻 |
|---|---|---|
| `section` | 예 | 절 이름. `folders` 처럼 Handler 에 있는 절도 된다. `keys` 는 안 된다 |
| `key` | 예 | 항목 이름 |
| `type` | 예 | `"text"`, `"pattern"`(정규식), `"texts"`(글 목록), `"text_table"`(이름과 글의 표), `"bool"`, `"int"` |
| `default` | | 기본값. 없으면 빈 값 |
| `pattern` | | `text` 가 맞아야 하는 정규식 |
| `min` | | `int` 의 가장 작은 값. 없으면 0 |
| `title`, `description`, `group` | | 설정 화면에 보일 이름, 설명, 묶음 |
| `group_title` | | 이 항목이 있을 때 묶음에 붙일 이름 |
| `after` | | `true` 면 그 묶음에 있던 항목 뒤에 둔다. 없으면 앞에 둔다 |
| `folder` | | `true` 면 폴더 경로다 |

값은 데몬 코드에서 `api.section("절")`, 화면에서 `api.config().plugins.절` 로 읽는다. 형식에 맞지 않는 값은 쓰던 값이나 기본값을 두고 알린다. 다른 플러그인도 `[config.절]` 로 기본값을 정할 수 있다.

### 다른 플러그인이 읽는 표

위에 없는 이름의 표나 목록은 버리지 않고 들고 있는다. 다른 플러그인의 데몬 코드가 `api.tables("이름")` 으로 켜져 있는 플러그인의 것을 모아 읽는다. 플러그인끼리 서로를 부르지 않고 자료를 주고받을 때 쓴다.

### `[[settings]]`: 설정 화면에 보일 값

| 키 | 필수 | 뜻 |
|---|---|---|
| `key` | 예 | 값의 이름. 영문자, 숫자, `.` `_` `-` |
| `title` | | 화면에 보일 이름. 없으면 `key` |
| `description` | | 한 줄 설명 |
| `type` | | `"string"`, `"number"`, `"boolean"`, `"select"`. 없으면 `"string"` |
| `default` | | 기본값. 종류에 맞아야 한다 |
| `options` | `select` 만 | 고를 값. 글자이거나 `{ value = "a", label = "보일 이름" }` |

바꾼 값은 `~/.config/handler/plugins/config/<ID>/settings.json` 에 저장된다. 비밀번호와 토큰은 여기에 두지 않는다. 가리지 않은 글자로 저장된다.

### `[config.*]`: Handler 설정의 기본값

`config.toml` 과 같은 절을 `config.` 뒤에 적는다. 사용자가 `config.toml` 에 적은 값이 늘 이긴다. 플러그인을 끄면 이 값도 빠진다.

```toml
[config.links]
ticket_url = "https://linear.app/my-team/issue/{id}"
```

쓸 수 있는 절은 `user`, `links`, `team`, `folders`, `ui`, `theme` 과 다른 플러그인이 `[[config_keys]]` 로 더한 절이다. 명령을 실행하거나 소리 파일을 가리키는 값(`ui.tab_bar_right` 의 `command` 항목, `ui.sound` 의 `path`·`done_path`·`request_path`)은 받지 않는다. `session` 에서는 `new_agent_permission_mode`(새 Claude 칸의 권한 모드. `bypassPermissions` 와 `dontAsk` 는 받지 않는다), `continue_team_after_limit`, `summarize_workspaces` 만 정할 수 있다. 정한 값은 설치하기 전에 모두 보인다.

### `[[actions]]`: 명령

검색의 「설정·명령」에 나오고 단축키를 정할 수 있다.

| 키 | 필수 | 뜻 |
|---|---|---|
| `id` | 예 | 명령 이름. 부를 때는 `<플러그인 ID>.<id>` |
| `title` | 예 | 보일 이름 |
| `description` | | 설명 |
| `command` | | 데몬이 띄울 명령. `app.js` 가 `registerAction` 으로 받으면 적지 않는다. 둘 다 있으면 앱에서는 `app.js` 쪽을 부른다 |
| `key` | | 권하는 단축키. 예: `"prefix+g"`. 비어 있는 자리에만 붙고, 사용자가 이 명령에 단축키를 정했으면 붙지 않는다. 터미널 화면은 쓰지 않는다 |
| `config_key` | | `config.toml` 의 `[keys]` 에서 이 명령의 단축키로 읽을 이름. 사용자가 적으면 `key` 대신 그것을 쓴다 |
| `old_config_keys` | | `config_key` 의 옛 이름 목록. `config_key` 를 적지 않은 사용자의 옛 단축키를 이어 받는다 |
| `contexts` | | `"global"`, `"workspace"`, `"tab"`, `"pane"`, `"selection"` |
| `platforms` | | 이 명령만 되는 운영체제 |
| `aliases` | | 예전에 쓰던 명령의 전체 이름. 예: `["old.plugin.open"]` |

사용자가 단축키를 직접 정할 때는 `config.toml` 에 적는다.

```toml
[[keys.command]]
key = "prefix+g"
type = "plugin_action"
command = "my.hello.open"
```

### `[[panes]]`: 칸과 겹창

| 키 | 필수 | 뜻 |
|---|---|---|
| `id` | 예 | 칸 이름. `app.js` 의 `registerView` 첫 인자와 같아야 한다 |
| `title` | 예 | 칸 제목 |
| `placement` | | `"overlay"`(지금 칸을 덮고, 닫으면 되돌림), `"popup"`(가운데 겹창), `"split"`, `"tab"`, `"zoomed"`. 없으면 `"overlay"` |
| `width`, `height` | | `popup` 만. 글자 칸 수(`64`)나 비율(`"74%"`) |
| `data` | | `plugin.pane.call` 이 실행할 명령. 새로 만들 때는 `[[methods]]` 를 쓴다 |
| `command` | | 칸에서 돌릴 터미널 프로그램과 인자. 적으면 `registerView` 의 화면 대신 이 프로그램이 터미널에 뜬다. `--cwd` 를 주지 않으면 플러그인 폴더에서 돈다. 새 탭 목록이나 `openTab` 으로 열면 워크스페이스의 폴더가 `HANDLER_PLUGIN_CONTEXT_JSON` 의 `workspace_cwd` 에 있다 |
| `description`, `platforms` | | 설명, 되는 운영체제 |

칸은 `api.request("plugin.pane.open", { plugin_id: api.id, entrypoint: "board" })` 나 `handler plugin pane open --plugin <ID> --entrypoint <칸>` 으로 연다. 겹창은 한 번에 하나만 뜬다.

### `[[link_handlers]]`: 터미널 링크 Ctrl+클릭, Cmd+클릭

| 키 | 필수 | 뜻 |
|---|---|---|
| `id`, `title` | 예 | 이름과 보일 이름 |
| `pattern` | 예 | 주소에 맞출 정규식. Rust 정규식 문법으로 읽는다. `(?i)`, `\A`, `\z`, `(?P<이름>…)` 도 된다. 겹친 문자 묶음(`[[a-c]x]`)과 `&&` 는 받지 않는다 |
| `action` | 예 | 맞으면 부를 이 플러그인의 명령 `id`. 주소는 `context.clicked_url` 로 온다 |
| `platforms` | | 되는 운영체제 |

### `[[events]]`, `[[startup]]`, `[[build]]`

| 절 | 키 | 언제 실행하는가 |
|---|---|---|
| `[[events]]` | `on`, `command`, `platforms` | `on` 에 적은 일이 생길 때마다 |
| `[[startup]]` | `command`, `platforms` | 데몬이 시작할 때 |
| `[[build]]` | `command`, `platforms` | `handler plugin install`·`update` 로 받을 때 |

`on` 에 쓰는 이름:

- `workspace.` 뒤에 `created` `updated` `closed` `renamed` `moved` `reordered` `focused`
- `worktree.` 뒤에 `created` `opened` `removed`
- `tab.` 뒤에 `created` `closed` `renamed` `moved` `focused`
- `pane.` 뒤에 `created` `closed` `focused` `moved` `exited` `agent_detected` `agent_status_changed`

명령은 생긴 일을 환경 변수 `HANDLER_PLUGIN_EVENT_JSON` 으로 받는다. 여기 적힌 `event` 는 `on` 과 달리 첫 점이 밑줄이다.

```json
{ "event": "pane_agent_status_changed", "data": { "pane_id": "w1:p2", "workspace_id": "w1", "agent_status": "done", "agent": "claude" } }
```

| 일 | `data` 에 든 것 |
|---|---|
| `workspace.created` `workspace.updated` | `workspace` |
| `workspace.focused` `workspace.closed` | `workspace_id` |
| `tab.created` | `tab` |
| `tab.focused` `tab.closed` `tab.renamed` | `tab_id`, `workspace_id`. 이름을 바꾸면 `label` 도 있다 |
| `pane.created` | `pane` |
| `pane.focused` `pane.closed` `pane.exited` | `pane_id`, `workspace_id` |
| `pane.agent_status_changed` | `pane_id`, `workspace_id`, `agent`, `agent_status`. 상태는 `working`(일하는 중), `blocked`(승인을 기다림), `done`(끝났는데 아직 안 봄), `idle`(쉬는 중), `unknown` |

워크스페이스·탭 이름처럼 `data` 에 없는 것은 `HANDLER_PLUGIN_CONTEXT_JSON` 의 `workspace_label`, `tab_label` 에 있다.

화면을 고치려고 이벤트를 받을 때는 명령을 띄우지 않고 `app.js` 에서 받는다. 이름과 `data` 는 위와 같다.

```js
api.host.bridge.onEvent(({ event, data }) => {
  if (event === "pane_agent_status_changed" && data.agent_status === "done") load();
});
```

같은 일을 `[[events]]` 명령과 `app.js` 가 함께 받으면 어느 쪽이 먼저 끝날지 알 수 없다. 명령이 쓴 파일을 화면이 바로 읽지 않는다.

## `api`

`activate(api)` 가 받는 값이다. 등록 함수는 모두 되돌리는 함수를 준다. 플러그인을 끄거나 다시 부르면 등록한 것과 `api.host` 로 단 것은 알아서 빠지므로 따로 되돌리지 않아도 된다. `setInterval` 이나 `document` 에 직접 단 것은 `api.onDispose` 로 지운다. 화면 하나에서만 쓰려고 단 것은 그 화면의 `dispose` 에서 되돌린다.

| 이름 | 하는 일 |
|---|---|
| `id` | 플러그인 ID |
| `t(key, values)`, `language` | 이 플러그인의 번역 파일에서 읽은 글과 지금 언어 |
| `registerScreen(screen)` | 전체 화면과 왼쪽 메뉴 |
| `setScreenBadge(id, { count, title })` | 왼쪽 메뉴의 숫자. `null` 이면 지운다 |
| `registerSection(slot, section)` | 화면 안의 칸. `slot` 은 `"dashboard"` 이거나 다른 플러그인이 연 자리의 이름 |
| `registerDashboardPage(page)` | 대시보드 위쪽 줄에 쪽 하나를 더한다 |
| `registerWorkspaceKind(kind)` | 보통 워크스페이스와 다른 종류를 맡는다 |
| `registerTaskSection(section)` | 사이드 「작업」에 묶음 하나를 더한다 |
| `registerWaiting(list)` | 대시보드의 답을 기다리는 줄. 알림과 왼쪽 메뉴의 숫자에도 든다 |
| `registerTeamWork(list)` | 왼쪽 메뉴의 워크스페이스 이름 아래 한 줄과 대시보드의 워크스페이스 카드에 더할 줄 |
| `registerNewTaskOption(option)` | 새 작업 창에 더할 줄. 고른 값은 칸을 열 때 함께 넘어간다 |
| `registerTeamField(field)` | 워크스페이스 설정에 더할 고르는 칸. 데몬 코드가 `registerTeamSetting` 으로 같은 `key` 를 받아야 한다 |
| `registerClaudeProfiles(profiles)` | Claude 프로필을 보이는 법. 대화 상태 줄의 글, 이름 목록 `list()`, 눌렀을 때의 `pick(칸 ID)`, 로그인이 안 됐을 때 보일 `loginCommand(이름)`. 프로필은 데몬 코드가 같은 이름의 `registerClaudeProfiles` 로 준다 |
| `registerSettingsPage(page)` | 설정에 화면을 더한다. `create(context, saved)` 가 준 `render()` 가 요소를 돌려준다. `context.editConfig` 로 바꾼 설정은 사용자가 저장할 때 파일에 적힌다 |
| `registerTeamRecords(records)` | 대시보드의 워크스페이스 카드에서 칸마다 보일 단계, 경고, 파일과 카드 단추 |
| `registerTabMenu(menu)` | 탭의 오른쪽 클릭 메뉴 맨 위에 더할 줄 |
| `registerTextMenu(menu)` | 칸에서 글을 골라 오른쪽 클릭했을 때 「복사」 아래에 더할 줄 |
| `registerTalkLine(lines)` | 대화 입력칸 위에 더할 한 줄. 누르면 사이드의 「작업」이 열린다 |
| `registerTalkPatterns(patterns)` | 다른 세션이 보낸 말과 기다리는 명령을 알아보는 정규식. 데몬에도 같은 것을 넘긴다. 아래 「대화를 읽는 법」에 있다 |
| `refresh()` | 위 자리의 값이 바뀌었으니 다시 그리게 한다 |
| `registerPart(이름, part)`, `refreshPart(이름)` | 화면 조각을 바꾸거나 감싸거나 곁에 더한다. `refreshPart` 는 `when` 을 다시 묻고 `update` 를 다시 부른다. [화면 조각](#화면-조각) |
| `intercept(지점, 함수, { order })` | 일어나기 전에 바꾸거나 막는다. [가로채기](#가로채기) |
| `registerLayout(layout)` | 창 전체를 배치한다. [배치](#배치) |
| `runAction(id)` | Handler 의 동작은 `[keys]` 의 이름으로, 플러그인의 동작은 전체 이름으로 부른다. 검색 창은 `"search"` |
| `setMenuBar(줄들)` | 메뉴 막대에 명령을 더한다. 줄마다 `{ label, key, run }` |
| `assets.url(파일)`, `assets.worker(파일)` | 플러그인 폴더에 있는 파일의 주소와, 그 파일로 띄운 웹 워커. 플러그인을 끄면 워커도 멈춘다. 워커에서 난 오류는 파일과 줄 번호와 함께 보인다 |
| `provide(이름, 판, 값)`, `use(이름, 판)`, `onService(이름, 판, 함수)` | 다른 플러그인에 기능을 내주고 받는다. [기능 주고받기](#기능-주고받기) |
| `setStatus(element)` | 왼쪽 메뉴 맨 아래의 표시. 사이드바를 숨기면 탭 줄 위에 선다. 플러그인마다 하나. `null` 이면 지운다 |
| `registerSideView(side)` | 사이드의 탭 하나 |
| `registerSearch(search)` | 검색 화면의 묶음 |
| `registerAction(id, handler, { title, words, screen, listed })` | `[[actions]]` 의 명령을 앱에서 처리한다. 정보 파일에 없는 명령도 `title` 을 주면 검색의 「설정·명령」에 나온다. 화면을 여닫는 명령은 `screen: true` 를 준다. 주지 않으면 열려 있던 화면을 먼저 닫고 부른다. 검색에 보이지 않을 명령은 `listed: false` 를 준다 |
| `registerView(entrypoint, factory, { tab })` | `[[panes]]` 의 화면. `tab` 을 주면 새 탭 목록에도 나온다. 아래 「탭으로 여는 화면」에 있다 |
| `setTabBarItem({ text, title, onClick })` | 탭 줄 오른쪽 글. 플러그인마다 하나. `null` 이면 지운다 |
| `call(method, params)` | 이 플러그인의 메서드를 부르고 결과를 받는다 |
| `request(method, params)` | 데몬 메서드를 부른다. 이름은 [architecture.md](architecture.md) 에 있다 |
| `settings.get(key)`, `settings.all()` | `[[settings]]` 값 |
| `settings.onChange(fn)` | 값이 바뀔 때 |
| `storage.get(key)`, `storage.set(key, value)` | 창에 남기는 짧은 글자. 접은 상태처럼 잃어도 되는 것만 둔다 |
| `config()`, `onConfig(fn)` | Handler 설정과 바뀔 때 |
| `onDispose(fn)` | 플러그인이 꺼질 때 할 일 |
| `ui`, `host` | 아래 표 |

### `api.ui`

| 이름 | 하는 일 |
|---|---|
| `h(tag, props, ...children)` | 요소를 만든다. `class`, `onclick` 같은 이름을 그대로 쓴다 |
| `on(element, type, fn)` | `patch` 로 다시 그려도 한 번만 붙는 이벤트 |
| `patch(target, nodes)` | 바뀐 곳만 고쳐 다시 그린다. 초점과 스크롤이 남는다 |
| `icon(name)` | 아이콘 요소 |
| `toast(title, body)` | 창 안 알림 |
| `confirm(title, detail, label)` | 확인 창. `true` 나 `false` 를 준다 |
| `prompt(title, initial, { placeholder, submitLabel })` | 한 줄 입력 창. 닫으면 `null` |
| `menu(x, y, items)` | 오른쪽 클릭 메뉴. 탭 안에서는 `event.preventDefault()` 를 함께 불러야 칸의 메뉴가 겹쳐 뜨지 않는다 |
| `layer({ element, focus, handleKey, closed })` | 겹창. Esc 로 닫힌다 |
| `openScreen(id, params)`, `toggleScreen(id)`, `closeScreen()` | 화면을 열고, 열려 있으면 닫고, 지금 화면을 닫는다. 다른 플러그인의 화면은 `"플러그인 ID/화면"` 으로 적는다 |
| `openDashboard(section)` | 대시보드를 연다. 이 플러그인이 넣은 칸의 `id` 를 주면 그 칸까지 내려간다 |
| `openFile(path, line)` | 사이드 칸에 파일을 연다 |
| `openSideView(id)` | 지금 탭의 사이드에 이 플러그인의 화면을 연다 |
| `openTab(entrypoint, params, workspaceId)` | 이 플러그인의 `[[panes]]` 화면을 새 탭으로 연다. `workspaceId` 를 주지 않으면 지금 워크스페이스에 연다. `replyTab` 이 있는 종류의 워크스페이스를 보고 있으면 그 탭의 워크스페이스에 연다 |
| `openConversation(sessionId, cwd)` | Claude 대화를 연다 |
| `openSettings()` | 설정의 이 플러그인 자리를 연다 |
| `visible()`, `onVisible(fn)` | 창이 보이는지. 안 보일 때 주기 작업을 쉬게 한다 |
| `errorText(error)`, `shortenHome(path)`, `josa(word, "을")` | 오류 글, `~` 로 줄인 경로, 받침에 맞는 조사를 붙인 글. 조사는 `"을"` `"은"` `"이"` `"으로"` |

### `api.host`

| 이름 | 하는 일 |
|---|---|
| `snapshot()`, `onSnapshot(fn)` | 지금 워크스페이스·탭·칸의 상태와 바뀔 때 |
| `focusPane(paneId)` | 초점을 그 칸으로 옮긴다 |
| `notify(title, body)` | 설정에 맞춰 macOS 알림이나 창 안 알림 |
| `readSelection(paneId)` | 칸에서 고른 글. 없으면 `null` |
| `cellSize()` | 터미널 글자 한 칸의 크기(px) |
| `mountPane(칸 ID)` | 진짜 칸이 든 `{ element, focus(), dispose() }`. `dispose()` 를 부를 때까지 원래 자리에는 안내 글이 나온다 |
| `mirrorTerminal(칸 ID, { scale })` | 터미널을 캔버스에 그린다. 화면에 없는 터미널도 된다: `{ canvas, cols, rows, onPaint(run), focus(), blur(), write(text), resize(cols, rows), dispose() }`. `focus()` 를 부르면 `blur()` 를 부를 때까지 친 글자가 그 터미널로 간다 |
| `bridge` | 데몬 이벤트 `onEvent`, 다시 연결됐을 때 `onReconnect`, 클립보드 `writeClipboard`·`readClipboard`, `openExternal(url)`, `openPath(path, line, column)`(기본 앱이나 편집기로 열기), 홈 폴더 `home`, `pickFiles()`, `pickFolder(from)` |

### 화면

`registerScreen` 에 주는 값:

| 키 | 뜻 |
|---|---|
| `id`, `title` | 화면 이름과 메뉴 글 |
| `icon` | 아이콘 이름이나 `<svg …>` 글. 이름은 `packages/app/src/renderer/icons.ts` 에 있다. 예: `bolt` `file` `folder` `search` `terminal` `sparkle` |
| `order` | 메뉴 자리. 대시보드 10, 적지 않으면 50. 설정은 늘 맨 뒤 |
| `menu` | `false` 면 메뉴에 넣지 않는다 |
| `menuBar` | `true` 면 앱 메뉴의 「보기」에도 넣는다 |
| `group` | 이 플러그인의 다른 화면 `id`. 다른 플러그인의 화면은 `"플러그인 ID/화면"` 으로 적는다. 메뉴 단추 하나를 여러 화면이 함께 쓴다. 단추를 누르면 마지막에 본 쪽이 열린다. `"dashboard"` 를 적으면 메뉴 단추 대신 대시보드의 탭이 된다 |
| `create({ host, saved, close })` | 처음 열 때 한 번 부른다. 아래 값을 돌려준다 |

`create` 가 돌려주는 값에서 `element` 만 꼭 있어야 한다.

| 키 | 언제 부르는가 |
|---|---|
| `element` | 화면 요소 |
| `opened(params)` | 열릴 때마다. `openScreen` 의 `params` 가 온다 |
| `closed()` | 닫힐 때 |
| `render()` | 워크스페이스·탭·칸 상태가 바뀌어 다시 그릴 때 |
| `handleKey(event)` | 키를 눌렀을 때. 처리했으면 `true`. 한글 상태에서 눌러도 `event.key` 는 영문 자리 글자다 |
| `find()` | Cmd+F |
| `save()` | 앱을 바꾸거나 플러그인을 다시 부르기 전. 준 값이 다음 `create` 의 `saved` 로 온다 |
| `dispose()` | 화면이 없어질 때 |

`dismiss()` 와 `capture(event)` 도 있다. 앞의 것은 화면을 닫으려 할 때, 뒤의 것은 다른 곳보다 먼저 키를 받을 때 쓴다.

### 화면 안의 칸

`registerSection(slot, { id, title, order, create })` 의 `create` 도 `element` 와 `render(query)`, `shown(visible)`, `save()`, `dispose()` 를 돌려준다. 제목 옆에 단추를 두려면 `side()` 가 요소를 주게 한다. 자료가 바뀌면 받은 값의 `changed()` 를 부른다.

`order` 가 50 보다 작은 대시보드 칸은 오른쪽 열 맨 위에, 나머지는 맨 아래에 선다. `bare: true` 를 주면 제목을 그리지 않는다. 대시보드 칸은 받은 값의 `dashboard` 로 아래를 쓴다. 다른 자리에서는 `null` 이다.

| 이름 | 하는 일 |
|---|---|
| `row(key, className, run, ...children)` | 화살표 키로 고르는 줄. 고른 줄에서 Enter 를 치면 `run` 을 부른다 |
| `showPanel(title, path, body)` | 오른쪽 칸에 요소를 띄운다. `path` 는 「열기」가 여는 파일이다 |
| `showFile(path)`, `closePanel()` | 오른쪽 칸에 파일을 띄우고, 그 칸을 닫는다 |
| `openPath()` | 오른쪽 칸에 열린 파일. 없으면 `null` |
| `reveal()` | 대시보드를 열고 이 칸까지 내려간다 |
| `showPage(id)` | 이 플러그인이 `registerDashboardPage` 로 넣은 쪽을 연다 |

플러그인도 자기 화면에 자리를 열 수 있다. `handler-plugin://local/app.js` 의 `new SectionPlace("이름", visible)` 을 만들어 `element` 를 화면에 넣고, 보일 때 `setShown(true)`, 다시 그릴 때 `render(검색어)` 를 부른다. 다른 플러그인은 그 이름으로 `registerSection` 을 부른다.

### 대시보드의 쪽

`registerDashboardPage({ id, title, order, here, create })` 의 `create` 는 처음 열 때 한 번 부르고 `element`, `opened()`, `dispose()` 를 돌려준다. `opened()` 는 그 쪽을 볼 때마다 부른다. `here()` 가 `false` 면 그 쪽을 숨긴다. `order` 가 50 보다 작으면 「보관함」 앞에, 아니면 뒤에 선다. `create` 도 위의 `dashboard` 를 받는다.

자기 키와 상태가 있는 화면은 `registerScreen` 에 `group: "dashboard"` 를 주어 탭으로 만든다. 그 화면과 묶은 화면도 함께 탭이 된다. 고르면 그 화면이 창을 다 쓰므로, 화면 맨 위 `class="dash-header"` 줄에 `handler-plugin://local/app.js` 의 `dashboardHead("플러그인 ID/화면", again)` 이 주는 이름과 탭 줄을 넣는다. `again` 은 지금 탭을 다시 눌렀을 때 부른다. 화면의 `render()` 마다 다시 그린다. 화면이 처리하지 않은 숫자 키와 좌우 화살표는 탭을 바꾼다. 탭의 자리는 `order` 로 정한다.

### 종류가 다른 워크스페이스

서버나 기록처럼 워크스페이스 목록에 섞이면 안 되는 터미널은 종류가 다른 워크스페이스에 둔다. `workspace.create` 의 `kind` 에 이름을 주면 그 종류가 된다. `workspace.set_kind` 로 바꾼다. 이름은 영문 소문자, 숫자, `-`, `_` 이고 보통 워크스페이스는 `team` 이다.

`registerWorkspaceKind` 를 부르면 그 종류의 워크스페이스는 사이드바와 대시보드의 목록에서 빠진다. 맡은 플러그인이 없으면 보통 워크스페이스처럼 보이므로, 플러그인을 빼도 터미널이 사라지지 않는다.

| 키 | 뜻 |
|---|---|
| `kind`, `screen` | 종류 이름과, 이 종류를 보여 주는 이 플러그인의 화면 `id`. 화면이 없으면 `screen` 을 적지 않는다 |
| `title`, `words` | 검색에서 보일 종류 이름과 함께 찾을 말 |
| `texts` | `rename`(이름 바꾸기 창 제목), `close`(닫기 확인 제목), `newTab`(메뉴의 새 탭 글), 없어도 되는 `message`(대화 입력 칸이 비었을 때의 글) |
| `bar(workspace, tab)` | 이 종류의 터미널을 볼 때 탭 줄 자리에 놓을 요소들 |
| `open(workspaceId)` | 검색에서 골랐을 때 |
| `restored()` | 앱을 켰을 때 이 종류를 보고 있었으면 부른다 |
| `replyTab()` | 이 종류의 터미널에서 「대화에 보내기」를 누르면 보낼 탭. 없으면 `null`. 이것을 주면 그 종류의 새 탭 목록에는 터미널과 에이전트만 나온다 |

### 사이드 「작업」의 묶음

`registerTaskSection({ id, order, create })` 의 `create` 는 사이드마다 한 번 부르고 `tabId`, `root`(「작업」 화면의 요소), `changed()`(다시 그리기)를 받는다. 돌려주는 값은 아래와 같다. `order` 가 50 보다 작으면 할 일보다 위에 선다.

| 이름 | 언제 부르는가 |
|---|---|
| `follow(paneId)` | 보고 있는 대화가 바뀔 때. 없으면 `null` |
| `nodes()` | 그릴 때마다. 묶음 하나를 `<section class="tk-section">` 하나로 준다. 보일 것이 없으면 빈 배열 |
| `refresh()` | 보이는 동안 1초마다 |
| `covering()`, `back()` | `root` 위에 다른 화면을 덮었으면 `covering()` 이 `true` 를 준다. Esc 를 누르면 `back()` 을 부르고, 뒤로 갔으면 `true` 를 준다 |
| `dispose()` | 사이드가 닫히거나 플러그인이 꺼질 때 |

### 답을 기다리는 줄과 새 작업 창

`registerWaiting({ id, list, hides })` 의 `list()` 는 줄의 목록을 준다. 아직 읽지 못했으면 `null` 을 준다. `null` 인 동안에는 알리지 않고, 사용자가 무시한 줄의 기록도 지우지 않는다. `hides(ask, paneId)` 가 `true` 를 주면 그 대화의 물음은 같은 것으로 보고 한 줄만 남긴다.

| 줄의 값 | 뜻 |
|---|---|
| `key` | 겹치지 않는 이름. `ask:`, `request:` 로 시작하지 않는다 |
| `paneId`, `workspaceId` | 누르면 갈 칸과 워크스페이스. 없으면 `null` |
| `title`, `text`, `at` | 무엇에 대한 것인지, 보일 글, 물은 때(밀리초) |
| `about`, `options`, `link` | 아래에 붙는 설명 줄, 누를 답, 밖으로 여는 단추 |
| `reply`, `answer(글)` | 글로 답할 수 있는지, 답을 보내는 함수 |

`registerNewTaskOption({ id, order, create })` 의 `create` 는 `settings`(워크스페이스 설정), `agent()`(고른 에이전트), `changed()` 를 받고 `element`(한 줄), `field`(Tab 으로 갈 칸), `values(지시)`(칸을 열 때 함께 넘길 값)를 돌려준다. `problem(지시)` 가 글을 주면 시작하지 않고 그 글을 보인다. 넘긴 값은 데몬 코드의 `api.talks.opener("이름", …)` 이 받는다.

### 워크스페이스 카드와 대화에 더하는 줄

`registerTeamRecords({ id, order, refresh, member, missing, button })` 는 맡긴 일의 기록을 대시보드의 워크스페이스 카드에 얹는다. 대시보드가 열려 있는 동안 3초마다 `refresh()` 를 부르고, 끝나면 나머지를 부른다. `refresh()` 가 던진 오류의 글은 대시보드 맨 위에 보인다.

| 이름 | 돌려주는 값 |
|---|---|
| `member(tabId)` | 그 탭의 첫 대화에 얹을 값. 없으면 `null` |
| `missing(workspaceId)` | 기록에는 있는데 대화가 없는 일의 목록. `{ key, paneId, tab, lead, text, at }` 하나가 「끊김」 한 줄이다. `lead` 가 `true` 면 맨 위에 선다 |
| `button(workspaceId)` | 카드 제목 옆의 단추 `{ text, click }`. 없으면 `null` |

`member` 의 값은 모두 빼도 된다.

| 이름 | 뜻 |
|---|---|
| `text`, `past` | 지금 하는 단계, 그리고 달리 보일 글이 없을 때 쓸 지난 단계 |
| `since`, `moved_at` | 일을 시작한 때, 마지막으로 나아간 때(밀리초) |
| `owes` | 맡은 일이 남았는지. `true` 인데 오래 조용하면 「오래 멈춤」으로 보인다 |
| `warning` | `{ while, label, text, at }`. `while` 이 `"working"` 이면 일하는 동안, `"resting"` 이면 쉬는 동안 보인다. `at` 뒤로 칸이 움직였으면 일하는 동안의 경고는 보이지 않는다 |
| `file` | 「결과 보기」로 열 파일 |
| `menu` | 줄의 오른쪽 클릭 메뉴 맨 아래에 더할 줄 |

`registerTabMenu({ id, order, items })` 의 `items(tabId)` 는 메뉴 줄의 목록이나 그 약속을 준다. `registerTextMenu({ id, order, items })` 의 `items(text, paneId)` 는 고른 글을 받아 메뉴 줄의 목록을 바로 준다. `registerTalkLine({ id, order, line })` 의 `line(paneId)` 는 `{ text, time, title, working }` 이나 `null` 을 준다. 0.5초마다 부르므로 가진 값으로 바로 답한다.

### 앱의 부품

`import { h, patch, pushLayer } from "handler-plugin://local/app.js"` 로 앱이 쓰는 부품을 그대로 쓴다. 겹창, 단축키, 찾기 막대, 문서 보기와 편집, 창에 남기는 값처럼 앱과 함께 써야 하는 것이 들어 있다. 이름은 `packages/app/src/renderer/plugin-parts.ts` 에 있고, 판이 바뀌면 달라질 수 있다. `api` 로 되는 것은 `api` 를 쓴다.

### 사이드

대화 옆 사이드에 「파일」, 「폴더」와 나란히 탭 하나를 더한다.

```js
api.registerSideView({
  id: "notes",
  title: "메모",
  icon: "file",
  create({ folder }) {
    const element = api.ui.h("div", { class: "plugin-page-body" });
    return { element, render: () => void (element.textContent = folder()) };
  },
});
api.registerAction("side", () => api.ui.openSideView("notes"));
```

`id` 는 영문자, 숫자, `_`, `-` 로 쓴다. `order` 를 주면 플러그인 탭끼리 그 순서로 선다. `here(tabId)` 가 `false` 를 주는 탭에는 보이지 않는다. `first: true` 면 사이드를 처음 여는 탭에서 「파일」 대신 이 화면이 먼저 열린다. `create` 는 탭마다 처음 볼 때 한 번 부르고, 아래 값을 받는다.

| 이름 | 값 |
|---|---|
| `folder()` | 사이드가 보고 있는 폴더. Claude 칸을 따라 바뀌므로 `render` 에서 다시 읽는다 |
| `tabId` | 이 사이드가 있는 탭 |
| `saved` | `save()` 가 마지막으로 준 값. 없으면 `null` |
| `host`, `close()` | `api.host` 와 같은 것, 사이드 닫기 |

`element` 만 돌려주면 된다. `render()` 는 보이는 동안 워크스페이스·탭·칸 상태나 폴더가 바뀔 때마다 부른다. 필요하면 `focus()`, `shown(visible)`, `layout()`, `find()`, `handleKey(event)`, `copySelection()`, `save()`, `dispose()` 를 더한다. `handleKey` 와 `find` 는 화면과 같다.

사이드 화면은 따로 할 일 없이 새 탭 목록에 나오고, 사이드의 「탭으로 옮기기」로 탭이 된다. 탭에서는 `tabId` 가 그 탭을 연 탭이라 사이드에서와 같은 대화를 따라간다. 창이 그대로면 만든 요소를 옮겨 쓰므로 `create` 를 다시 부르지 않는다. 앱을 다시 켰을 때 이어 가려면 `save()` 를 준다.

### 검색 묶음

```js
api.registerSearch({
  id: "notes",
  title: "메모",
  async search(query, signal) {
    const rows = await api.call("find", { query });
    return rows.map((row) => ({ id: row.path, title: row.title, detail: row.line, where: row.folder }));
  },
  open: (item) => api.ui.openFile(item.id),
});
```

한 줄에는 `title`, 그 아래 `detail`, 오른쪽 `where`, 찾은 본문 `text` 가 보인다. 두 글자부터 찾는다. 다음 글자를 치면 앞 검색의 `signal` 이 끊긴다. 모두 몇 건인지 알려 주려면 배열 대신 `{ items, total }` 을 준다.

| 더할 수 있는 것 | 뜻 |
|---|---|
| 묶음의 `order` | 50 보다 작으면 고르는 단추가 「설정·명령」 앞에 선다 |
| 묶음의 `opened()`, `delay()`, `empty()` | 검색 창이 열릴 때, 글자를 친 뒤 찾기까지 기다릴 밀리초, 이 묶음만 고르고 아직 아무것도 치지 않았을 때 보일 글 |
| 줄의 `note`, `marks` | 오른쪽에 먼저 보일 짧은 글, 친 말 대신 강조할 말의 목록 |
| 줄의 `file: { path, line }` | 고르면 오른쪽에 그 파일을 미리 보인다 |
| 답의 `indexing` | 색인을 만드는 중이면 몇 % 인지. 숫자를 주면 2초마다 다시 찾고, 다 됐으면 `null` 을 준다 |

### 칸의 화면

```js
api.registerView("board", (context) => {
  const element = api.ui.h("div", { tabindex: "-1" }, "내용");
  return { element, focus: () => element.focus(), dispose: () => element.remove() };
});
```

`context` 에는 `pluginId`, `entrypointId`, `params`, `placement`, `paneId`, `popupId`, `host`, `saved`, `close()`, `changed()` 가 있다. `layout()`, `update(pane)`, `handleKey(event)`, `copySelection()`, `holdsFocus()`, `find()`, `shown(visible)`, `save()` 는 필요할 때 더한다. 앱을 업데이트하거나 플러그인을 다시 부르면 `save()` 가 준 값이 새 화면의 `context.saved` 로 온다.

### 탭으로 여는 화면

새 탭 목록에 「터미널」, 「Claude」와 나란히 화면을 더한다. 정보 파일에 `placement = "tab"` 인 `[[panes]]` 를 적고 `registerView` 의 셋째 인자로 `tab` 을 준다.

```toml
[[panes]]
id = "notes"
title = "메모"
placement = "tab"
```

```js
api.registerView(
  "notes",
  ({ saved, params, changed }) => {
    const field = api.ui.h("textarea", {}, saved?.text ?? params.text ?? "");
    field.addEventListener("input", changed);
    return {
      element: field,
      focus: () => field.focus(),
      tab: () => ({ title: field.value.split("\n")[0] || "메모", badge: null, kept: { text: field.value } }),
      dispose: () => field.remove(),
    };
  },
  { tab: { title: "메모", icon: "file", key: "M", order: 20, detail: "짧은 글 쓰기" } },
);
api.registerAction("new", () => api.ui.openTab("notes", { text: "오늘 할 일" }));
```

`key` 는 목록에서 누를 영문자 하나다. 이미 쓰는 글자면 다른 글자가 붙는다. 탭은 여러 개 열 수 있고 `factory` 는 탭마다 따로 부른다. 값을 모듈 변수에 두면 탭끼리 섞이므로 `factory` 안에 둔다.

`tab()` 은 탭의 이름, 이름 옆 표시, 남길 값을 준다. 사용자가 탭을 쓰거나 `context.changed()` 를 부르면 0.5초 안에 다시 읽는다. 아직 읽는 중이거나 읽지 못했으면 `null` 을 준다. 그러면 전에 남긴 값을 덮지 않는다.

| 값 | 뜻 |
|---|---|
| `title` | 탭 이름. 사용자가 이름을 바꾸면 그 이름이 보인다 |
| `badge` | `{ text, tone }`. `tone` 은 `"plain"`, `"warning"`, `"danger"`. 운영 환경처럼 탭 줄에서도 알아야 하는 것에 쓴다 |
| `kept` | 앱을 다시 켜거나 닫은 탭을 다시 열 때 `context.saved` 로 받을 값. 세션 파일에 적히므로 비밀번호와 받은 자료를 넣지 않는다. JSON 으로 512KB 까지다. 넘으면 전에 남긴 값을 두고 창에 알린다 |

`save()` 를 함께 주면 앱을 업데이트할 때는 그 값이 온다. 디스크에 적지 않으므로 받아 둔 결과처럼 `kept` 에 넣지 않은 것을 넘길 때 쓴다. `shown(visible)` 은 탭이 보이거나 가려질 때 부른다. 쓰던 글을 `kept` 나 `save()` 로 모두 넘기면 맨 위 요소에 `data-carried` 를 붙인다. 붙이지 않으면 입력칸에 글이 있는 동안 업데이트가 기다린다.

### 모양

앱의 색을 쓰면 테마를 바꿔도 어울린다. CSS 변수는 `--hd-bg`, `--hd-bg-elevated`, `--hd-bg-control`, `--hd-text`, `--hd-text-secondary`, `--hd-separator`, `--hd-accent`, `--hd-hover`, `--hd-red`, `--hd-orange`, `--hd-green`, `--hd-radius`, `--hd-font-mono` 등이고 전체는 `packages/app/src/renderer/style.css` 의 `:root` 에 있다. 클래스는 `plugin-page`, `plugin-page-head`, `plugin-page-body`, `plugin-button` 을 쓴다. CSS 는 창 전체에 걸리므로 내 클래스 이름 앞에는 플러그인 이름을 붙인다.

## 앱 자체를 바꾸기

### 화면 조각

```js
api.registerPart("sidebar.team", {
  place: "wrap",
  when: ({ active }) => active,
  create: ({ props, original }) => ({ element: api.ui.h("div", { class: "my-frame", title: props.title }, original), update(next) {}, dispose() {} }),
});
```

| 키 | 뜻 |
|---|---|
| `place` | `"replace"`(적지 않으면 이것), `"wrap"`, `"before"`, `"after"`, `"start"`, `"end"` |
| `order` | 적지 않으면 50. `replace` 는 가장 큰 것이 보이고, `wrap` 은 가장 작은 것이 맨 안쪽이다 |
| `when(props)` | `false` 를 주면 그 조각은 그대로 둔다 |
| `create({ name, props, original, host })` | 조각마다 한 번 부른다. `element` 를 돌려주고, 필요하면 `update(props)`, `focus()`, `dispose()` 를 더한다 |

`create`, `update`, `when` 이 오류를 내면 그것만 빠지고 원래 조각이 돌아온다. `chat.approval` 에는 `before` 와 `after` 만 된다. 승인 창은 창의 다른 모든 것보다 위에 그려지고, 플러그인과 테마의 CSS 가 닿지 않는다. 그래도 CSS 로 승인 창을 없애면 Handler 가 그 플러그인이나 테마를 끄고, 누구 것인지 모르면 안전 모드로 창을 다시 연다. 모든 조각의 원래 요소에는 `data-part="<이름>"` 이 있어 CSS 에서도 쓴다.

| 이름 | 조각 | `props` |
|---|---|---|
| `title-bar` | Windows 와 Linux 의 메뉴가 있는 제목 줄 | `menus` |
| `sidebar` | 왼쪽 메뉴 전체 | `collapsed`, `screen` |
| `sidebar.search` | 검색 단추 | `collapsed`, `open()` |
| `sidebar.screen` | 대시보드, 설정, 플러그인 화면의 단추 하나하나 | `id`, `title`, `active`, `count`, `open()` |
| `sidebar.team` | 워크스페이스 하나 | `workspaceId`, `title`, `status`, `active`, `open()` |
| `sidebar.agent` | 에이전트 하나 | `paneId`, `title`, `status`, `active`, `open()` |
| `tabs` | 탭 줄 전체 | `workspaceId`, `tabId` |
| `tabs.tab` | 탭 하나 | `tabId`, `title`, `status`, `active`, `open()` |
| `tabs.status` | 탭 줄 오른쪽의 글 | `items` |
| `main` | 사이드바 오른쪽 전체 |  |
| `panes` | 칸들이 놓이는 곳 | `tabId` |
| `pane.title` | 칸의 제목 | `paneId`, `title`, `place` |
| `mode-bar` | 단축키 모드를 알려 주는 줄 | `mode` |
| `start` | 열린 탭이 없을 때의 화면 | `newTeam()` |
| `chat.header` | 대화 맨 위의 줄 | `paneId`, `status` |
| `chat.message` | 보낸 글, 답, 도구, 그림 하나 | `paneId`, `id`, `kind`, `text`, `tool`, `streaming` |
| `chat.activity` | 에이전트가 일하는 동안 나오는 줄 | `paneId`, `status` |
| `chat.input` | 입력창 | `paneId`, `busy`, `locked`, `text`, `send(text)`, `write(text)`, `stop()` |
| `chat.approval` | 승인 창 | `paneId`, `title` |
| `dashboard` | 대시보드 | `waiting` |
| `dashboard.team` | 대시보드의 워크스페이스 카드 | `workspaceId`, `title` |
| `settings` | 설정 |  |
| `search` | 검색 창 | `query`, `groups`, `selected`, `setQuery(text)`, `select(key)`, `open(key)`, `close()` |
| `toast` | 창 안의 알림 하나 | `title`, `body`, `kind`, `open()`, `close()` |

### 가로채기

`handler(value, next)` 는 값을 받아 `next(value)` 로 넘긴다. `next` 를 부르지 않으면 막힌다. `order` 가 작은 것이 먼저 받는다. 오류를 낸 것은 건너뛴다.

| 지점 | `value` | 돌려줄 것 |
|---|---|---|
| `key` | `{ event, keys }` | 내가 쓴 키면 `true`. 아니면 `next(value)` |
| `action` | `{ id, context }`. 번호로 바꾸는 단축키는 `switch_tab:3`, `switch_workspace:3`, `focus_agent:3`, 검색은 `search` 나 `search:chat` 이다. `next` 에 다른 `id` 를 넘기면 그 동작이 대신 일어난다. Handler 의 동작과 플러그인의 동작을 서로 바꿔도 된다. 없는 이름이면 오류를 알린다 | |
| `message.send` | `{ paneId, text, images, priority }`. 사람이 쓴 글은 모두 온다: 입력창, 여러 세션에 보내는 말, 대시보드의 답, 승인 창의 메모, 변경에 단 의견, 고쳐 보낸 글, 고친 계획으로 새로 시작하는 글, `/statusline` 에 쓴 글, 새 작업과 복제한 대화의 첫 글. 아직 칸이 없는 새 대화면 `paneId` 가 `null` 이다 | 프로미스 |
| `message.show` | `{ paneId, text }` | 그릴 글. 그대로 두려면 `next(value)` |
| `pane.open` | `{ method, params }`. 새 워크스페이스, 탭, 칸, 대화를 여는 모든 요청. `plugin.pane.open` 도 온다 | `next` 가 준 답 |
| `notification` | `{ title, body, paneId, kind }` | |
| `menu` | `{ items }` | 보일 줄들 |
| `request` | `{ method, params }`. 승인에 답하는 것과 `plugin.`, `client.`, `server.` 로 시작하는 것은 빠진다 | `next` 가 준 답 |

`key`, `message.show`, `notification`, `menu` 는 프로미스를 기다리지 않는다. `key`, `message.show`, `menu` 에 `async` 함수를 주거나 `message.show` 가 글이 아닌 것, `menu` 가 목록이 아닌 것을 돌려주면 그 함수만 건너뛰고 오류를 알린다.

가로채는 함수 안에서 `api.request`, `api.call`, `api.runAction` 으로 시킨 것은 내 가로채기를 다시 지나지 않는다. 다른 플러그인의 가로채기는 지난다.

이 지점들은 그 창에서 일어나는 일만 본다. 할 일 목록이 차례가 되어 스스로 보내는 글, 명령줄과 다른 플러그인이 보내는 글은 `message.send` 에 오지 않는다. 어디서 온 요청이든 보려면 [데몬 코드](#데몬-안에서-도는-코드)의 `intercept` 를 쓴다.

### 배치

`registerLayout({ id, title, order, create })` 의 `create({ part, mountPane, host })` 는 `element` 를 돌려주고, 필요하면 `render()` 와 `dispose()` 를 더한다. `part(이름)` 은 Handler 의 `"sidebar"`, `"tabs"`, `"panes"`, `"main"` 을 그대로 준다. 원하는 곳에 놓는다. 켜진 배치가 여럿이면 `order` 가 가장 큰 것을 쓴다. 사용자는 「기본 배치로 바꾸기」로 오간다. 그 뒤에 새로 켜거나 껐다 켠 배치는 다시 쓰인다. `main` 을 놓지 않으면 대시보드와 설정이 배치 위에 열린다.

### 기능 주고받기

`provide("weather", "1.2.0", 값)` 으로 무엇이든 내준다. `use("weather", "1.1")` 은 앞자리 수가 같고 그보다 낮은 판이 아니면 그 값을, 아니면 `null` 을 준다. `onService` 는 생기면 그 값으로, 사라지면 `null` 로 함수를 부른다. `app.js` 와 데몬 코드의 기능은 서로 따로다.

### 안전 모드

「보기」 메뉴의 「플러그인과 테마 모두 끄기」(`Cmd+Shift+Option+P`, Windows 와 Linux 는 `Ctrl+Shift+Alt+P`)는 플러그인의 화면 코드와 테마 없이 창을 다시 연다. 다시 고르면 켜진다. 데몬 코드는 계속 돌지만 그동안 데몬의 `intercept` 와 `setMenuBar` 로 넣은 메뉴는 쉰다. 켜지다 멈춘 뒤에는 Handler 가 안전 모드를 권하고, `--safe-mode` 로 켤 수도 있다.

## 테마

테마는 플러그인 폴더 맨 위나 `~/.config/handler/themes/<이름>/` 에 둔 `theme.toml` 이다. 플러그인에 든 테마의 ID 는 플러그인 ID 다. 고르는 곳은 설정의 「테마」나 `config.toml` 이다.

```toml
[theme]
use = ["example.paper", "my-colors"]
night = ["example.deep-sea"]
night_from = "19:00"
night_until = "07:00"
```

뒤에 적은 테마가 앞의 것 위에 겹친다. 플러그인이 `[config.theme]` 에 같은 `use` 를 적으면 켜자마자 보인다. 사용자가 고른 테마가 있으면 그것이 이긴다. 폴더의 파일을 저장하면 창이 바로 바뀐다.

| 절 | 값 |
|---|---|
| 맨 위 | `name`, `version`, `description`, `base`(`"dark"` 나 `"light"`), `extends`(바탕으로 쓸 테마의 ID), `pixelated`, `css`(CSS 파일) |
| `[colors]` | `background` `pane` `panel` `control` `sidebar` `text` `text_soft` `text_faint` `line` `line_soft` `accent` `on_accent` `selection` `hover` `row` `row_selected` `red` `orange` `yellow` `green` `teal` `blue` `purple` `warning` `on_strong` `found` `found_now` `on_found` `knob` `mode_resize` `heading`. 없는 것은 `text`, `background`, `accent` 에서 만든다 |
| `[fonts]` | `text`, `mono`, `heading`, `size`(1 이 보통), `files = [{ family, file, weight, style }]` |
| `[shape]` | `round`(0 이면 각지고 1 이 보통), `space`, `height`, `line`(px), `shadow`, `flat` |
| `[terminal]` | `background`, `text`, `cursor`, `selection`, `colors`(16개), `font`, `size`, `line_height` |
| `[syntax]` | `text` `keyword` `title` `value` `string` `builtin` `comment` `tag` `section` `bullet` `added` `added_back` `removed` `removed_back` |
| `[backgrounds]` | `window` `sidebar` `tabs` `chat` `dashboard` `settings` `search` `side` `start`. 파일 이름, `{ image, color, size, repeat, position, opacity, move, tile, seconds, steps }`, 또는 뒤쪽부터 적은 그 목록 |
| `[parts.<이름>]` | 아래에 있다 |
| `[icons]`, `[status]` | 파일 이름이나 `{ image, frames, seconds, size, tint }`. `status` 의 이름은 `working` `done` `waiting` `limit` `idle` `unknown` |
| `[cursors]` | `default` `pointer` `text` `grab` `grabbing` `zoom-in` `zoom-out` `col-resize` `row-resize`. 하나마다 `{ image, x, y }` |
| `[sounds]` | `send`, `done`, `request`, `volume` |
| `[scrollbar]` | `width` `thumb` `thumb_hover` `track` `round` `thumb_image` `track_image` `slice` |
| `[title_bar]` | `height` 와, Windows 와 Linux 의 창 단추 색 `symbols` |
| `[motion]` | `speed`(0 이면 움직이지 않는다), `appear`(`none` `fade` `pop` `slide`), `press`, `spin_steps` |
| `[stage]` | `height` `ground`(인물이 바닥에서 몇 px 위에 서는지) `image` `tile` `color` `walk_seconds`, 그리고 `working` `done` `waiting` `limit` `idle` 을 담은 `[stage.actors]` |
| `[texts.<언어>]` | Handler 의 글. 키는 `packages/shared/src/locales` 에 있다 |
| `[tokens]` | `packages/app/src/renderer/tokens.css` 의 모든 값. `hd-space-8 = "10px"` 처럼 `--` 를 빼고 쓴다 |

`parts` 의 이름: `sidebar` `menu_item` `menu_search` `team` `tabs` `tab` `pane` `pane_title` `button` `button_main` `button_danger` `icon_button` `input` `switch` `badge` `key` `bubble_me` `bubble_ai` `tool` `code` `composer` `send` `chat_header` `todo` `notice` `card` `row` `menu` `dialog` `approval` `search` `toast` `bar` `bar_fill` `table` `page` `settings` `settings_menu` `settings_item` `footer` `waiting` `switch_knob` `chat_note` `time` `inline_code` `terminal`.

`page` 는 대시보드, `settings_menu` 와 `settings_item` 은 설정 왼쪽의 메뉴와 그 단추다. `settings_item` 에 적지 않은 것은 `menu_item` 을 따른다. `footer` 는 화면 맨 아래의 줄, `waiting` 은 대시보드에서 답을 기다리는 줄, `chat_note` 는 대화 사이의 날짜와 알림, `time` 은 보낸 시각이다. `terminal` 에는 테두리와 여백만 된다.

이름마다 쓰는 값: `image`, `hover`, `on`(아홉 조각 그림), `slice`, `width`, `outset`, `repeat`, `fill`, `hover_fill`, `on_fill`, `text`, `text_soft`, `on_text`, `line`, `border`, `round`, `shadow`, `padding`, `margin`, `height`, `font`, `size`, `weight`. 숫자만 쓰면 px 이다. `image` 와 함께 적은 `fill` 은 칠하지 않고 그 그림의 색으로 보아, 위에 놓인 글이 읽히게 맞춘다.

없는 이름은 건너뛰고 몇 번째 줄인지 설정의 「테마」에 보인다. 문법이 틀리면 마지막으로 읽힌 모양을 그대로 둔다. `icons` 의 이름은 [픽셀 퀘스트의 `theme.toml`](../examples/plugins/pixel-quest/theme.toml) 에 모두 있다.

승인 창, 계획, 폴더를 믿을지 묻는 창의 글은 바꿀 수 없다. 「허용」과 「거절」은 늘 단색 바탕에 대비 4.5 이상으로 나오고, 거기에 보이는 명령, 계획, 고친 내용의 색도 모자라면 Handler 가 고친다. 테마와 플러그인의 CSS 는 이 창들에 닿지 않는다. `approval` 과 `code` 에서는 색과 `image`, `slice`, `width`, `repeat` 만, 테마의 나머지에서는 색, 글자 크기, 모서리만 따른다. 글꼴 파일은 어떤 글자든 다른 글자로 그릴 수 있어서, 이 창의 글자는 늘 시스템 글꼴로 나온다.

역슬래시가 있거나, 괄호나 따옴표가 닫히지 않았거나, `round = "red"` 처럼 그 이름에 맞지 않는 값은 건너뛰고 설정의 「테마」에 보인다.

## 메서드

`api.call("greet", { hour: 9 })` 를 부르면 데몬이 `command` 를 띄운다. 작업 폴더는 플러그인 폴더다.

| 무엇 | 형식 |
|---|---|
| 받는 것 | 표준 입력에 `params` 가 JSON 한 줄로 온다 |
| 주는 것 | 표준 출력에 JSON 하나를 쓴다. 아무것도 쓰지 않으면 `null` |
| 실패 | 0이 아닌 코드로 끝낸다. 표준 오류에 쓴 글이 `api.call` 의 오류 글이 된다 |
| 한계 | 출력 8MB, `timeout_ms`, 모든 플러그인을 합쳐 동시에 32개 |

시간을 넘기면 데몬이 SIGTERM 을 보내고 2초 뒤 SIGKILL 을 보낸다. 표준 출력에 다른 글이 섞이면 JSON 으로 읽지 못하므로 기록은 표준 오류에 쓴다.

다른 프로그램은 데몬 소켓에서 `ext.<플러그인 ID>.<메서드>` 로 부른다. 결과는 `{ "type": "plugin_method_result", "result": … }` 이다.

플러그인 명령에는 모두 아래 환경 변수가 있다.

| 이름 | 값 |
|---|---|
| `HANDLER_LANGUAGE` | 지금 쓰는 언어. 예: `ko`, `en` |
| `HANDLER_PLUGIN_ID` | 플러그인 ID |
| `HANDLER_PLUGIN_ROOT` | 플러그인 폴더 |
| `HANDLER_PLUGIN_CONFIG_DIR` | 설정을 두는 폴더 |
| `HANDLER_PLUGIN_STATE_DIR` | 상태와 캐시를 두는 폴더. 플러그인 폴더는 업데이트 때 바뀌므로 파일은 이 두 곳에 쓴다 |
| `HANDLER_PLUGIN_SETTINGS_JSON` | `[[settings]]` 값 |
| `HANDLER_PLUGIN_CONTEXT_JSON` | 지금 워크스페이스·탭·칸, 고른 글, 누른 주소 |
| `HANDLER_WORKSPACE_ID`, `HANDLER_TAB_ID`, `HANDLER_PANE_ID` | 지금 워크스페이스·탭·칸. 없으면 빠진다 |
| `HANDLER_BIN_PATH`, `HANDLER_SOCKET_PATH` | `handler` 명령과 데몬 소켓. 개발 판에서는 `HANDLER_BIN_PATH` 가 없을 수 있다 |
| `HANDLER_PLUGIN_ACTION_ID` | 명령으로 불렸을 때 |
| `HANDLER_PLUGIN_ENTRYPOINT_ID` | `[[panes]]` 의 `command` 나 `data` 로 불렸을 때 |
| `HANDLER_PLUGIN_EVENT`, `HANDLER_PLUGIN_EVENT_JSON` | 이벤트로 불렸을 때 |
| `HANDLER_PLUGIN_CLICKED_URL`, `HANDLER_PLUGIN_LINK_HANDLER_ID` | 링크로 불렸을 때 |

## 데몬 안에서 도는 코드

부를 때마다 명령을 새로 띄우는 `[[methods]]` 로는 안 되는 일에 쓴다. 값을 들고 있거나, 이벤트를 듣거나, 대화에 글을 더하는 일이다.

```js
export function activate(api) {
  let count = 0;
  api.registerMethod("counter.add", ({ by }) => ({ type: "counter", count: (count += by) }), { lane: "counter" });
  api.events.on("tab.created", () => (count += 1));
  api.onDispose(() => api.log("끝"));
}
```

파일 하나로 묶어 둔다. Handler 의 모듈은 `import` 하지 않고 `api` 로만 쓴다. 타입은 `@handler/shared/plugin-daemon` 에 있다.

| 이름 | 하는 일 |
|---|---|
| `id`, `root`, `paths` | 플러그인 ID, 폴더, 설정(`config`)·상태(`state`)·세션(`session`)·Handler 설정(`handlerConfig`) 폴더 |
| `registerMethod(이름, 함수, 옵션)` | 데몬 메서드를 더한다. 이름을 그대로 쓰고, 이미 있는 이름이면 오류를 던진다. 화면은 `api.request("이름", 값)`, 셸은 소켓으로 부른다 |
| `events.publish(이름, 값)` | `[daemon]` 의 `events` 에 적은 이벤트를 낸다 |
| `events.on(이름, 함수)` | 데몬의 이벤트를 듣는다. `pane.created` 같은 이름이고, 앱을 끝낼 때는 `app.quitting` 이 온다 |
| `events.onWindow(함수)` | 창이 붙고 떨어질 때 `{ clientId, attached }` 를 받는다 |
| `talks.attach(손님)` | 대화마다 들어가 글을 더하고 대화의 일을 듣는다 |
| `talks.get(칸 ID)` | 대화 하나. `facts()`(상태, 폴더, 한도, 사용량, 뒤에서 도는 작업), `messages()`, `saidByUser(줄)`, `say(글, 사람이 친 것인지)` |
| `talks.rules(함수)` | 대화의 시스템 프롬프트에 글을 더한다. 열린 대화에는 다음 말에 바뀐 것을 넘긴다 |
| `talks.opener(이름, { check, opened })` | 칸을 열 때 `agent.ui.open` 에 함께 온 같은 이름의 값을 받는다. `check` 가 오류를 던지면 칸을 열지 않는다 |
| `pane(칸 ID)`, `panes()` | 칸의 정보 |
| `request(메서드, 값)` | 다른 데몬 메서드를 부른다. 창이 아닌 곳에서 부른 것으로 친다 |
| `tables(이름)`, `onPluginsChanged(함수)` | 켜져 있는 다른 플러그인의 정보 파일에서 그 이름의 표를 읽고, 플러그인이 바뀔 때를 듣는다 |
| `teamSettings(워크스페이스 ID)`, `registerTeamSetting(key, 읽는 함수)` | 워크스페이스 설정을 읽고 항목을 더한다. 읽는 함수가 `undefined` 를 주면 항목을 지운다 |
| `storage` | 껐다 켜도 남는 JSON 값: `get(key)`, `set(key, value)`, `delete(key)`, `keys()` |
| `schedule(이름, when, run)` | `{ every: <밀리초> }`(1000 이상)마다, 또는 날마다 `{ at: "09:30" }` 에 돌린다 |
| `intercept(메서드, 함수, { order })` | 어디서 온 요청이든 데몬 메서드 앞에서 끼어든다. 함수는 `({ method, params, clientId }, next)` 를 받는다. `plugin.`, `client.`, `server.` 로 시작하는 이름과 승인에 답하는 것은 안 된다. 함수 안에서 부른 `request` 는 내 함수를 다시 지나지 않는다 |
| `registerAgent({ id, name, command, args, login, install, protocol, env, files, connect })` | 에이전트를 더한다. `protocol` 은 `"acp"`(기본), `"codex"`, `"pi"` 가운데 하나다. `env` 는 더할 환경 변수, `files` 는 칸에서 고칠 수 있게 할 지시 파일과 설정 파일이다. `./` 로 시작하는 `command` 와 인자는 플러그인 폴더에서 찾는다. `connect(config, host)` 를 주면 플러그인이 에이전트와 직접 말하고 `AgentLink` 를 돌려준다. 거기에 넣은 함수(`steer`, `fork`, `forkAt`, `aside`, `mcp`, `addFolder`, `remote` 등)마다 맞는 단추가 켜진다. 타입은 `@handler/shared/agent-link` 에 있다 |
| `registerAgentProfiles(agent, profiles)` | 한 에이전트의 칸을 여러 계정으로 돌리게 한다. `has(이름)` 은 그 계정이 있는지, `environment(이름, env)` 는 그 계정의 환경을 돌려준다. 목록은 앱 코드의 같은 이름 함수로 보인다 |
| `registerPaneKind(화면 이름, { opened(pane) })` | 그 화면의 칸이 열릴 때마다 부른다. 돌려준 함수는 칸이 닫힐 때 부른다 |
| `provide`, `use`, `onService` | 플러그인의 데몬 코드끼리 [기능 주고받기](#기능-주고받기) |
| `registerTabRoles(함수)` | 탭의 역할을 정한다. 함수는 `{ workspaceId, label }` 을 받고 `{ rank, name }` 이나 `null` 을 준다. `rank` 는 `"lead"` 나 `"member"` 다. 정하는 기준이 바뀌면 풀고 다시 등록한다 |
| `registerTalkPatterns(patterns)` | 다른 세션이 보낸 말과 기다리는 명령을 알아보는 정규식. 아래 「대화를 읽는 법」에 있다 |
| `registerUsageSource({ read })` | Claude 세션이 알려 주지 않는 사용량 자료를 준다. `read(refresh)` 는 `{ api, api_age_seconds, latest, profiles }` 를 돌려준다. 형식은 `plugin-daemon.ts` 의 `UsageReport` 다. 세션이 알려 준 값과 비교해 나중 것을 보인다 |
| `registerClaudeProfiles(profiles)` | Claude 칸을 다른 Claude 설정 폴더로 시작하게 한다. `has(이름)`, `environment(이름, env)`, `prepare(이름, 폴더)` 는 꼭 있어야 하고 `forNewPane`, `limited`, `connectorPage` 는 없어도 된다. 본체에는 프로필이 없다. Claude 로그인 정보를 모으거나 저장하거나 넘기지 않는다. 로그인은 사람이 `claude` 명령으로 한다 |
| `claudeSessions()`, `usageOf(프로필)` | Claude 대화마다의 프로필, 한도, 백그라운드 작업과, 그 프로필이 마지막으로 받은 사용량 |
| `environment()` | 명령을 띄울 때 줄 환경 변수 |
| `config()`, `section(절)`, `onConfig(함수)` | Handler 설정, 절 하나, 설정이 바뀔 때 |
| `terminal(칸 ID)` | 칸에서 도는 프로세스의 `pid`, 마지막 출력 시각 `activeAt`, 칸을 열 때 준 환경 변수 `env`, 글을 넣는 `write(글)`·`paste(글)`, 끝 몇 줄을 읽는 `read(줄 수)`, 마지막에 친 명령 `lastCommand()`. 명령은 종류가 다른 워크스페이스의 zsh 에서만 남는다. 칸이 끝났으면 `null` |
| `spawn(파일, 인자, 옵션)` | 플러그인 폴더의 JavaScript 파일을 다른 프로세스로 띄운다. 옵션은 `env`, `ipc`, `background` |
| `worker(파일, 값)` | 플러그인 폴더의 파일을 스레드로 띄운다 |
| `t(키, 값)`, `language()` | 이 플러그인의 번역 파일에서 읽은 글과 지금 언어. 언어가 바뀔 수 있으므로 글을 낼 때마다 부른다 |
| `snapshot()`, `userName()`, `log(글)` | 지금 워크스페이스·탭·칸, 사용자의 이름, 데몬 기록에 한 줄 남기기 |
| `onDispose(함수)` | 끄거나 파일이 바뀔 때 부른다. `activate` 가 돌려준 함수도 부른다 |

메서드의 함수는 `(값, { clientId, gone })` 을 받는다. `clientId` 는 창이 부른 것이 아니면 `null` 이고, `gone()` 은 부른 쪽이 끊었는지 알려 준다. `type` 이 있는 객체를 돌려주면 그대로 답이 되고, 그 밖의 값은 `{ type: "plugin_method_result", result }` 로 감싼다. 오류에 `code` 를 영문 소문자와 `_` 로 붙이면 그 코드로 답한다.

| 옵션 | 뜻 |
|---|---|
| `lane` | 한 창에서 온 요청 가운데 같은 이름의 줄은 하나씩 돈다. 함수를 주면 값을 보고 정한다. 적지 않으면 메서드마다 줄이 하나다 |
| `together` | `true` 면 줄을 서지 않고 함께 돈다 |
| `windowOnly` | `true` 면 Handler 앱의 창에서 부른 것만 받는다. macOS 에서는 소켓에 붙은 프로세스가 이 데몬과 함께 설치된 앱인지 본다. 윈도와 리눅스에서는 데몬이 창을 띄우면서 준 표로 확인한다. 확인하지 못한 창과 다른 컴퓨터에서 연결한 창은 거절한다 |

데몬 코드가 틀려도 칸과 대화는 끊기지 않는다.

- 등록한 함수, 타이머, 자식 프로세스에서 난 오류는 잡아서 오류 기록에 남긴다.
- `activate` 가 실패하거나 10초 안에 끝나지 않으면 그 플러그인의 데몬 코드만 끄고 설정의 「플러그인」에 까닭을 보인다.
- 10초쯤 돌려주지 않고 도는 코드가 있으면 데몬을 새로 띄운다. 터미널과 에이전트는 다른 프로세스가 쥐고 있어 이어진다. 새 데몬은 그 플러그인의 데몬 코드를 켜지 않는다. 플러그인을 껐다 켜거나 파일이 바뀌면 다시 켠다. 오래 걸리는 계산은 `worker` 나 `spawn` 에서 한다.

### 탭의 역할

역할은 `TabInfo` 의 `role` 에 실려 창과 소켓으로 나간다. 역할이 없으면 워크스페이스의 첫 대화를 주 대화로 본다.

| `rank` | 달라지는 것 |
|---|---|
| `lead` | 워크스페이스 카드의 맨 위에 서고, 워크스페이스 이름 아래의 한 줄과 플러그인이 넣는 말이 이 대화를 쓴다. 구성원이 만든 화면과 PR 이 함께 보인다 |
| `member` | 답 끝의 물음이 답을 기다리는 줄에 오르지 않고, 알림 제목에 탭 이름만 쓴다. 5시간 한도가 풀리면 주 대화와 함께 이어 간다 |

### 대화를 읽는 법

세션끼리 말을 주고받는 도구가 있으면 그 말이 사용자의 말로 보이지 않게 정규식을 넘긴다. 데몬과 창에 모두 등록한다.

| 이름 | 뜻 |
|---|---|
| `sent` | 다른 세션이 보낸 말의 첫머리. `[` 와 `]` 사이의 글에 맞춘다 |
| `waiting` | 다른 세션의 말을 기다리는 명령. 뒤에서 돌아도 일하는 것으로 치지 않는다 |
| `watching` | 지켜보기만 하는 뒤 작업의 이름. 일하는 것으로 치지 않는다 |
| `routine` | 답을 한 줄로 줄일 때 뺄 문장 |

## 번역

플러그인 폴더의 `locales/<언어>.json` 에 글을 둔다. 폴더가 없으면 번역 없이 돈다. 지금 언어의 글이 없으면 `en.json` 의 글이 나온다.

본체의 글을 바꾸려면 플러그인 폴더에 `app-locales/<언어>.json` 을 두고 `packages/shared/src/locales` 의 키로 적는다. 승인 창의 글은 바꿀 수 없다. 플러그인이 켜져 있는 동안 쓰이고, 바뀌면 열린 창을 다시 그린다.

```json
{
  "manifest.name": "인사말",
  "manifest.actions.open.title": "인사말 열기",
  "greeting.again": "다시 부르기",
  "greeting.count": "{count}번 불렀습니다"
}
```

`manifest.` 으로 시작하는 글은 `handler-plugin.toml` 에 적은 글 대신 보인다. `herdr-plugin.toml` 의 글은 바꾸지 않는다.

| 키 | 대신하는 것 |
|---|---|
| `manifest.name`, `manifest.description` | 플러그인 이름과 설명 |
| `manifest.actions.<id>.title`, `.description` | 명령. `panes`, `link_handlers` 도 같다 |
| `manifest.settings.<key>.title`, `.description` | 설정값 |
| `manifest.settings.<key>.options.<value>` | 고를 값의 이름 |

나머지는 `app.js` 와 데몬 코드에서 `api.t("greeting.count", { count: 3 })` 로 읽는다. 명령으로 띄운 프로그램은 `HANDLER_LANGUAGE` 를 보고 파일을 읽는다. 복수형과 조사를 쓰는 법은 [CONTRIBUTING.ko.md](../CONTRIBUTING.ko.md#번역) 에 있다. 언어를 바꾸면 창이 플러그인을 다시 부른다. `save()` 로 준 값은 그대로 이어진다.

## 설치하고 나누기

| 명령 | 하는 일 |
|---|---|
| `handler plugin link <폴더>` | 내 폴더를 그 자리에서 쓴다 |
| `handler plugin unlink <ID>` | 목록에서 뺀다. 폴더는 그대로 둔다 |
| `handler plugin install <소유자>/<저장소>[/폴더] [--ref <태그>]` | GitHub 에서 받는다. 실행할 명령을 모두 보여 주고 묻는다 |
| `handler plugin update [<ID>]`, `uninstall <ID>` | 받은 것을 새로 받거나 지운다 |
| `handler plugin enable <ID>`, `disable <ID>` | 켜고 끈다. 설정의 「플러그인」에서도 된다 |
| `handler plugin list`, `settings <ID>`, `config-dir <ID>` | 목록, 지금 설정값, 설정 폴더 |
| `handler plugin action invoke <ID>.<명령>` | 명령을 실행한다. `command` 가 없는 명령은 열려 있는 Handler 창에서 실행하고, 창이 없으면 `plugin_action_needs_app` 으로 끝난다 |

## 권한

- **명령**(`methods`·`actions`·`events`·`startup`·`build`·`data`)은 내 계정으로 실행된다. 내 파일, 네트워크, 로그인해 둔 CLI 를 모두 쓸 수 있다.
- **데몬 코드**는 같은 권한으로 데몬 안에서 돈다.
- **`app.js`** 는 데몬의 모든 메서드를 부를 수 있다. 터미널에 글을 넣고 대화를 읽는 것도 된다.
- Handler 가 승인 창을 지키는 것은 CSS 와 그림으로 가리거나 말을 바꾸는 것까지다. 나쁜 뜻을 가진 `app.js` 는 막지 못한다. 그런 코드는 승인에 스스로 답하거나 똑같이 생긴 창을 그릴 수 있다.
- Handler 는 플러그인의 요청을 따로 막거나 묻지 않는다. 설치하기 전에 `handler plugin install` 이 보여 주는 명령과 저장소의 코드를 읽는다.
- `app.js` 에서 바깥 주소로 직접 요청할 수는 없다. 창의 보안 정책이 막는다. 네트워크가 필요하면 메서드를 만든다.
- 앱은 플러그인 폴더의 파일이면 종류를 가리지 않고 창에 내준다. 숨김 파일과 폴더 밖으로 나가는 링크는 주지 않는다.
- 다른 컴퓨터의 Handler 에 연결한 창에서는 `app.js` 를 부르지 않는다.

## herdr 플러그인

herdr 용으로 만든 플러그인은 고치지 않고 넣는다. `herdr-plugin.toml` 이 있으면 된다.

```sh
handler plugin install <소유자>/<저장소>[/폴더]
handler plugin install <소유자>/<저장소> --ref <커밋이나 태그>
handler plugin link <폴더>
```

설치하기 전에 돌릴 명령을 모두 보여 주고 묻는다. 단축키는 `config.toml` 에 적는다.

```toml
[[keys.command]]
key = "prefix+l"
type = "plugin_action"
command = "example.layout.apply"
```

herdr 에 설치해 둔 플러그인은 `handler import herdr` 로 가져온다. 플러그인의 설정과 저장한 자료도 함께 온다. 폴더만 `link` 하면 설정은 따라오지 않으므로 `handler plugin config-dir <ID>` 가 알려 주는 폴더에 복사한다.

### 그대로 되는 것

- `actions`, `events`, `startup`, `build`, `panes`, `link_handlers` 의 모든 항목. 틀린 값은 herdr 와 같은 오류 코드로 거절한다.
- 칸은 `overlay`, `popup`, `split`, `tab`, `zoomed` 로 열리고 터미널 프로그램이 그 안에서 돈다. popup 은 Esc 까지 모든 키를 프로그램에 넘기고, 프로그램이 끝나거나 `popup.close` 를 부르면 닫힌다.
- `herdr-plugin.toml` 로 넣은 플러그인의 명령과 칸은 herdr 와 같은 `HERDR_*` 환경 변수를 받는다. 값은 `HANDLER_*` 짝과 같다. 그 안에서 부르는 `herdr` 명령과 `$HERDR_BIN_PATH` 는 Handler 에 닿는다. 플러그인이 `herdr` 명령이나 소켓으로 새로 연 터미널 칸(`pane split`, `tab create`, `workspace create`, `worktree create`, `layout apply`)에도 `HERDR_ENV`, `HERDR_SOCKET_PATH`, `HERDR_BIN_PATH`, `HERDR_CONFIG_PATH` 와 칸, 탭, 워크스페이스 ID 를 준다. 사용자가 연 칸과 사용자가 그 칸을 나눠 연 칸, 예약, 단축키의 셸 명령, `handler-plugin.toml` 로 넣은 플러그인에는 주지 않는다. 거기서 `herdr` 를 치면 따로 설치한 herdr 가 돈다.
- 대화 칸과 그 안의 에이전트에는 플러그인이 열었더라도 `HERDR_*` 를 주지 않는다. 대화 안에서 `HERDR_PANE_ID` 를 보는 프로그램은 `HANDLER_PANE_ID` 를 함께 보게 고쳐야 한다.
- 어느 플러그인이 칸을 열었는지는 요청을 보낸 프로세스의 환경에서 `HERDR_PLUGIN_ID` 를 보고 안다. macOS 에서만 되고, 답을 기다리지 않고 바로 끝나는 프로그램이 보낸 요청은 알 수 없다.
- `$HERDR_PLUGIN_CONTEXT_JSON` 에는 값이 있는 항목만 들어간다.
- Kitty 그림. 화면에 그림을 그리는 프로그램이 터미널 칸과 popup 에서 된다. 끄려면 `config.toml` 의 `[terminal]` 에 `kitty_graphics = false` 를 적는다. 공유 메모리로 보낸 그림(`t=s`)은 리눅스에서는 바로 되고, macOS 에서는 `[terminal]` 에 `shared_memory_images = true` 를 적어야 된다. 켜면 그림을 읽을 때 `osascript` 를 도우미로 띄운다.

### 다른 점

| 무엇 | herdr | Handler |
|---|---|---|
| 설정 파일 | `~/.config/herdr/config.toml` | `~/.config/handler/config.toml`. 플러그인에는 이 경로를 `HERDR_CONFIG_PATH` 로 준다. 이 변수를 보지 않고 `~/.config/herdr` 를 바로 읽는 플러그인은 Handler 의 설정을 보지 못한다 |
| 플러그인의 설정·상태 폴더 | `~/.config/herdr/plugins/config`, `~/.local/state/herdr/plugins` | `~/.config/handler/plugins/config`, `~/.local/state/handler/plugins`. `HERDR_PLUGIN_CONFIG_DIR`, `HERDR_PLUGIN_STATE_DIR` 로 받는다 |
| 링크를 여는 키 | Ctrl+클릭 | Ctrl+클릭, Cmd+클릭 |
| 앱에 묶어 넣은 플러그인과 같은 ID | 없음 | Handler 가 묶어 넣은 플러그인과 ID 가 같으면 `install` 이 거절한다. `handler plugin uninstall <ID>` 로 그것을 빼고 다시 설치한다. 지운 것은 앱을 다시 켜도 돌아오지 않는다. 본체 기능의 ID 인 `handler.side`, `handler.search`, `handler.clone` 은 쓸 수 없다 |

`min_herdr_version` 은 0.9.5까지 받는다. 더 새 herdr 가 있어야 하는 플러그인은 설치되지 않는다.

`app`, `methods`, `settings`, `config`, `aliases`, `plugin_aliases` 와 명령의 `key` 는 `handler-plugin.toml` 에서만 읽는다. 한 플러그인에 herdr 의 터미널 화면과 Handler 의 화면을 따로 두려면 두 파일을 함께 둔다. Handler 는 `handler-plugin.toml` 을 먼저 읽는다.

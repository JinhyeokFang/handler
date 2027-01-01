# Handler 동작 설명 (개발자용)

구조와 메서드 목록은 [architecture.md](architecture.md), 플러그인 만드는 법은 [plugins.ko.md](plugins.ko.md) 에 있다. 이 문서는 기능마다 안에서 무엇을 실행하고 어디에 무엇을 저장하는지 적는다. 줄 번호 대신 파일과 함수 이름을 적는다.

아래에서 `<설정>` 은 설정 폴더다. 기본은 `~/.config/handler` 이고, `HANDLER_CONFIG_DIR` 를 주면 그 폴더다(`packages/shared/src/paths.ts` `configDir`). `<세션>` 은 `HANDLER_SESSION` 이 없으면 `<설정>`, 있으면 `<설정>/sessions/<이름>` 이다(`sessionDataDir`). `<상태>` 는 `HANDLER_STATE_DIR`, 없으면 `HANDLER_CONFIG_DIR` 가 있을 때 `<설정>/state`, 둘 다 없으면 `~/.local/state/handler` 다(`packages/daemon/src/plugins/paths.ts` `stateDir`).

## 프로세스

- **창(Electron 앱)**: `packages/app/src/main/main.ts`. 데몬이 떠 있지 않으면 `ensureDaemon`(`packages/shared/src/launch.ts`)으로 띄운다. 데몬은 떼어 놓은(detached) node 프로세스이고, 묶은 앱에서는 앱 안의 Helper 를 `ELECTRON_RUN_AS_NODE=1` 로 돌린다. 데몬 출력은 `<세션>/daemon.log`, PID 는 `<세션>/daemon.pid`.
- **소켓**: 데몬은 `<세션>/handler.sock`(API, 한 줄에 JSON 하나)과 `<세션>/handler-client.sock`(창)을 연다. `HANDLER_SOCKET_PATH` 를 주면 API 소켓을 바꾸지만, `HANDLER_CONFIG_DIR` 를 함께 줬는데 그 폴더 밖이면 쓰지 않는다(`apiSocketPath`).
- **holder**: 칸 프로그램을 데몬 밖에서 맡는 프로세스다(`packages/daemon/src/holder/`, PID `<세션>/holder.pid`). 데몬이 새 판으로 바뀌면 새 데몬이 holder 에 다시 붙는다(`packages/daemon/src/main.ts` 의 `HolderLink`). 프로그램이 뜨기 전에 보낸 입력·크기 변경·신호는 모아 두었다가 뜬 뒤 순서대로 보낸다. 같은 칸에 셸과 Claude 를 연달아 띄우면 종류(pty·pipe)별로 요청한 순서대로 짝짓는다(`holder/link.ts` `takePending`). 뜨기 전에 닫은 칸은 뜰 때까지 최대 5초 기다렸다가 끈다(`terminal.ts` `terminate`).
- **holder 를 끄는 신호**: 도는 프로그램이 있으면 SIGTERM·SIGHUP·SIGINT 를 무시하고 `daemon.log` 에 남긴다. 잡지 못한 오류도 적고 계속 돈다.
- **holder 연결 끊김**: 연결이 끊기면 `HolderLink` 가 새 holder 를 띄우고 안쪽 소켓만 바꾼다. 데몬·터미널·Claude 칸은 같은 객체를 계속 쓴다. 끊긴 동안 들어온 요청은 `lost` 로 바로 끝난다. 10분 사이에 네 번 끊기면 스스로 다시 띄우지 않고 칸에 이유와 「다시 열기」를 보인다. `restored` 가 오면 터미널 칸은 이전 화면 글을 남기고 새 셸을 띄우고(`daemon.ts` `reopenLostPanes`), Claude 칸은 같은 대화로 다시 열린다(`session.ts` `reopenCut`). 업데이트를 넘기는 동안은 다시 잇지 않는다(`main.ts` `holder.pause`).
- **작업 중 표시**: `AgentUiState.status` 는 답을 쓰는 중인지를, `agent_status` 는 뒤에서 도는 명령·하위 에이전트까지 센 상태를 뜻한다. 글 보내기와 Esc 는 앞의 것을, 사이드바·대시보드·알림은 뒤의 것을 본다. 뒤에서만 돌면 `agent_background` 에 무엇이 도는지 담는다. 다른 세션의 말을 기다리기만 하는 명령(플러그인이 `registerTalkPatterns` 의 `waiting` 으로 알린 것)은 세지 않는다(`shared/src/agent-pane.ts` `waitsForInbox`). 잠자기를 막는 `caffeinate` 와, 설명이 「…하는 감시」인 명령도 세지 않지만 작업 목록에는 남긴다(`keepsWatch`). 「끝날 때까지 감시」처럼 결과를 기다리는 명령은 센다.
- **워크스페이스·탭의 상태**: 창과 데몬 모두 `shared/src/status.ts` 의 `groupStatus` 로 정한다. 승인 대기, 작업 중, 한도로 멈춤, 완료, 쉬는 중 순서로 앞의 것이 이기고, 보류한 칸은 뺀다. 워크스페이스 목록·탭 줄·메뉴 막대·검색은 `renderer/dashboard-model.ts` 로, CLI 의 워크스페이스·탭 목록은 `daemon.ts` 의 `statusAmong` 으로 이 함수를 쓴다.
- **완료 알림**: 앞 알림 뒤로 새로 한 말이 없는 차례(다른 세션의 말만 처리한 차례 등)는 알리지 않고 알림 기록에 `nothing_new` 로 남긴다(`app.ts` `toldGist`). 다른 세션이 `agent start` 로 띄운 세션(`parent_pane_id`)의 완료는 띄운 칸에 에이전트가 있는 동안 `starter_hears` 로 기록만 한다(`dashboard-model.ts` `starterHears`, 설정 `ui.toast.child_finished`). 띄운 쪽도 사용자가 시키지 않은 차례가 끝났고 띄운 세션이 아직 일하면 `helpers_working` 으로 기록만 한다(`helpersWork`). 플러그인이 `registerTalkPatterns` 로 알린, 말을 기다리는 명령은 일로 세지 않는다. 두 경우 모두 답하지 않은 질문이 있으면 알린다. 플러그인이 `registerWaiting` 으로 올린 물음은 올라온 때 한 번 알리고(`checkPluginWaiting`), 그 물음이 열려 있는 동안 끝난 차례는 `decision_told` 로 기록만 한다. 화면이 잠겼거나 꺼졌으면(`main/seen.ts`) 고른 칸이어도 보고 있는 것으로 치지 않는다. 창 입력칸에서 직접 보낸 말로 돈 차례와 오류로 끝난 차례는 알린다. 데몬이 두 값을 `agent_end` 로 보낸다(`session.ts` `turnEnded`). macOS 알림은 칸마다 하나만 두고 그 칸을 보면 지운다(`main.ts` `clearNotices`).
- **할 일과 백그라운드 작업**: 세션마다 데몬이 들고 있고 화면은 받아서 그리기만 한다. Claude 의 할 일은 `agent/runtime/plan.ts` 가 `TodoWrite`·`TaskCreate`·`TaskUpdate`·`TaskList` 호출과 결과로 계산하고, 대화를 다시 열면 압축 전 부분까지 대화 기록 파일에서 읽는다. 작업은 `activity.ts` 의 `HelperTracker` 가 계산한다. 바뀌면 `agent_work` 이벤트로 보내고, 모든 세션의 값은 `agent.ui.work` 로 읽는다. 작업 출력은 `agent.ui.task_output` 이 SDK 의 `getTaskOutput` 으로 끝 8KiB 를 읽는다. 이 메서드는 SDK 에 있지만 타입 선언에는 없으니 SDK 를 올릴 때 남아 있는지 확인한다.
- **워크스페이스 작업 한 줄**: 워크스페이스 목록에서 워크스페이스 이름 아래에 보이는 글이다(`WorkspaceInfo.work_line`). 대화를 haiku 에 보내 사용량이 들기 때문에 기본은 꺼져 있고 `session.summarize_workspaces` 로 켠다. 플러그인이 `registerTabRoles` 로 주 대화(`lead`)라고 알린 탭, 없으면 워크스페이스의 첫 Claude 칸이 받은 말 6개와 답 4개를 haiku 에 보내 24자 안팎으로 줄인다. 사용자가 주 대화에 새 말을 보내면 바로 다시 만들고, 주 대화의 새 답만 있으면 앞 글을 만든 지 30분이 지난 뒤에 다시 만든다(`REMAKE_MS`). 다른 세션이 보낸 말과 자동 메시지로는 만들지 않는다. 실패하면 앞의 글을 그대로 두고 다음 말에 다시 만든다(`agent/runtime/work-line.ts`).
- **화면 크기**: `⌘+`·`⌘-` 와 보기 메뉴가 창 전체(대화·터미널·사이드바)를 80~200% 로 키우고 줄인다. 배율은 `app-prefs.json` 의 `handler.zoom` 에 남는다(`packages/app/src/main/main.ts` `setZoom`).
- **할 일 도구**: 최신 모델에는 할 일 도구가 기본으로 꺼져 있어 `[session] todo_tools`(기본 `true`)가 새 Claude 칸에 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` 을 넣는다. 칸 환경에 이미 값이 있으면 그 값을 쓴다.
- **원격 제어**: 휴대폰이나 다른 컴퓨터에서 같은 대화를 이어서 하는 Claude 의 공식 Remote Control 이다. Handler 는 포트를 열지 않는다. claude 프로세스가 Claude 서버로 HTTPS 연결을 맺는다. 코드는 `agent/runtime/remote.ts` 와 `session.ts` 의 `setRemote`·`connectRemote`·`receive` 다.
  - 켤 때 `query.enableRemoteControl(true, "워크스페이스 / 탭", { keepSessionOnExit: true })` 를 부르고 `session_url`·`bridge_session_id`·`bridge_epoch` 를 받는다. 이 메서드는 SDK 에 있지만 타입 선언에는 없으니 SDK 를 올릴 때 남아 있는지 확인한다. SDK 로 띄운 세션은 `~/.claude/settings.json` 의 `remoteControlAtStartup` 이 true 여도 스스로 연결하지 않는다.
  - 연결 상태는 `system`/`bridge_state` 메시지로 온다. `bridge_epoch` 가 지금 연결과 다르면 옛 연결의 소식이라 버린다. `failed` 는 끊김이고, `recovered` 가 붙은 `connected` 가 오면 다시 켜짐으로 바꾼다. `ended_elsewhere` 와 `policy_disabled` 는 꺼짐이고 스스로 다시 켜지 않는다.
  - 켜 둔 칸은 `agent_resume.argv` 에 `--handler-remote` 와 `--handler-remote-session <연결 번호>` 를 남긴다. 데몬만 바뀌어 살아 있는 claude 에 다시 붙으면 그 번호를 `reattachSessionId` 로 보내 같은 연결을 쓴다. claude 를 새로 띄우면 번호를 보내지 않는다. claude 가 대화 기록의 `bridge-session` 줄을 읽어 이어 붙인다. 여는 주소는 저장하지도 `daemon.log` 에 쓰지도 않는다.
  - 칸을 닫거나 `/exit` 하거나 다른 대화를 열면 먼저 연결을 끊고(최대 2초 기다린다) claude 를 끝낸다. 데몬이 꺼지거나 바뀔 때는 끊지 않는다. 복제한 칸은 원본의 켜짐을 물려받지 않는다.
  - 다른 기기에서 보낸 말은 `isReplay` 가 붙은 `user` 메시지로 온다. 이미 있는 `uuid` 면 버리고 없으면 대화에 넣는다. 다른 기기에서 승인하면 SDK 가 `canUseTool` 의 `signal` 을 끊어 승인 창이 닫힌다.
  - `[session] remote_control`(기본 `false`)이 켜져 있으면 새 Claude 칸을 켠 채로 연다. 프로젝트의 `.claude/settings.json`·`settings.local.json` 에 `remoteControlAtStartup: false` 가 있으면 켜지 않는다. 사용자 설정의 `remoteControlAtStartup` 은 터미널 Claude 에만 쓰이고 Handler 는 읽지 않는다.
- **CLI**: `handler` 명령. 개발 판은 `packages/cli/dist/main.js`, 묶은 앱은 `Handler.app/Contents/Resources/bin/handler`(Helper 로 `cli.js` 를 돌리는 셸 스크립트). 데몬과 플러그인 명령은 이 경로를 `HANDLER_BIN_PATH` 로 받는다.

## 저장 위치

| 무엇 | 어디 | 쓰는 곳 |
|---|---|---|
| Electron 데이터(캐시, 앱 안 브라우저의 로그인 등) | `~/Library/Application Support/handler` | `packages/app/src/main/main.ts` |
| 설정 | `<설정>/config.toml` | `packages/shared/src/config.ts` |
| 워크스페이스·환경·탭·칸 배치 | `<세션>/session.json` | 데몬 `persist.ts` |
| 창 쪽 설정(사이드바 너비, 최근 고른 것 등)과 대화 칸에 쓰던 글(`handler.agentDrafts`, 14일) | `<세션>/app-prefs.json` | `packages/app/src/main/prefs.ts` |
| 워크스페이스 목록에 보이는 작업 한 줄(주 대화마다) | `<세션>/team-work-lines.json` | 데몬 `agent/runtime/work-line.ts` |
| 졸음 방지 켜짐·꺼짐 | `<세션>/stay-awake.json` | 데몬 `stay-awake.ts` |
| 창이 남긴 세션 사본 | `<세션>/session-snapshots/` | `packages/app/src/main/storage.ts` |
| 도구가 띄운 브라우저의 로그인 | `~/Library/Application Support/handler/Partitions/browser-<도구>/` | 앱 `browser.ts` |
| Claude 칸 첨부 | `<세션>/agent-attachments/` | 데몬 `agent/runtime/attachments.ts`, 앱 `storage.ts` |
| Claude 칸에 붙여 넣은 5만 자 넘는 글 | `<설정>/agent-pastes/<칸>/` | 앱 `main.ts` `handler:save-paste` |
| 플러그인 목록 | `<설정>/plugins.json` | 데몬 `plugins/registry.ts` |
| 플러그인 설치본 | `<설정>/plugins/`(GitHub 설치는 `plugins/github-installations/<id>/<pid-시각>/checkout`) | CLI `plugin.ts` |
| 플러그인 설정·상태 | `<설정>/plugins/config/<id>/`, `<상태>/plugins/<id>/` | 데몬 `plugins/paths.ts` |
| 터미널 칸 에이전트 판별 규칙 | `<상태>/agent-detection/`, `<설정>/agent-detection/<agent>.toml` | 데몬 `agent/manifest.ts` |
| 세션마다 바로 열 화면·파일의 기록(7일) | `<세션>/made.json` | 데몬 `made.ts` |
| 붙여 둔 글(snippets) | `<설정>/snippets.json` | 데몬 `settings/snippets.ts` |
| 다른 컴퓨터 주소 | `<설정>/endpoints.json` | CLI `machine.ts`, 앱 `main/far.ts` |
| herdr 에서 가져온 워크스페이스(herdr 의 워크스페이스와 Handler 의 워크스페이스 ID) | `<세션>/herdr-import.json` | 데몬 `import/methods.ts` |
| worktree | `~/.handler/worktrees/` | 데몬 `methods/worktrees.ts` |

## 기능별 동작

- **터미널 칸**: 데몬이 node-pty 로 셸을 띄우고(`terminal.ts`), 화면 상태는 데몬 안의 headless xterm 이 든다. 최근 1,000~2,000줄보다 오래된 줄은 1,000줄씩 압축해 따로 두고(`past-lines.ts`), 창에 보내거나 저장하거나 복사 모드로 찾을 때 풀어서 앞에 붙인다. 프로그램이 스크롤 영역이나 대체 화면을 쓰는 동안에는 옮기지 않는다. 창은 출력만 받아 그린다. 앞에서 도는 프로그램은 `ps -A` 로 묻고(여러 번호를 `-p` 로 물으면 끝나지 않는 맥이 있다), 10초가 지나면 그만둔다(`agent/process.ts`). node-pty 는 1.2.0-beta.19 로 고정한다. 1.1.0 은 터미널을 열 때마다 시스템 터미널(맥 전체 511개) 하나를 반납하지 않는다. 판을 바꾸면 `scripts/smoke-pty-leak.mjs` 로 확인한다.
- **터미널을 열지 못한 칸**: 셸이 뜨지 못하면 칸을 지우지 않고 이유와 「다시 열기」 단추를 보인다. 단추는 `pane.restart` 를 부른다.
- **워크스페이스 설정**: 워크스페이스마다 색·아이콘·기본 폴더·계정·모델·effort·권한 모드·지침·알림 끄기를 정한다(`packages/shared/src/team.ts` `TeamSettings`). 설정 창의 「워크스페이스」 쪽이나 `handler workspace settings` 가 `workspace.update_settings` 로 저장하고, `session.json` 의 그 워크스페이스에 함께 남는다. 새 세션을 열 때만 적용한다. 이어 여는 세션은 원래 설정을 그대로 쓴다(`agent/runtime/host.ts` `withNewPaneDefaults`).
- **검색**: 사이드바 맨 위 「검색」 단추, Shift 두 번, `prefix+f`(`handler.search.open`)가 `packages/app/src/renderer/search.ts` 의 화면을 연다. 보기 메뉴 「대화 찾기…」는 같은 화면을 「대화」만 고른 채로 연다. 검색, 옆 패널, 세션 복제는 본체의 기능이지만 동작과 칸은 플러그인과 같은 길로 부른다. ID 는 `handler.search`, `handler.side`, `handler.clone` 이고, 데몬은 `plugins/core-parts.ts`, 창은 `renderer/core-parts.ts` 에 있다. 플러그인이던 판에서 쓰던 단축키, 열린 칸, 저장한 기록이 그대로 이어진다.
  - 글자를 칠 때마다 바로 찾는다. 파일 목록(`ext.fs.tree`, 보고 있는 탭의 작업 폴더)은 탭을 옮길 때 미리 읽어 두고, 화면을 열면 다시 읽어 바꾼다. 대화(`ext.conversation.search`)와 플러그인이 더한 묶음은 두 글자부터 찾는다. 새 결과가 올 때까지 앞 결과를 그대로 두고, 그동안 앞 결과는 `⏎` 로 고르지 않는다. 그때 누른 `⏎` 는 기억했다가 새 결과가 오면 첫 줄을 연다(`entered`).
  - 고른 줄을 오른쪽에서 미리 본다(창 폭이 1000px 보다 좁으면 아래). 1.5초마다 다시 읽는다. 대화 칸은 `ext.pane.talk` 로 마지막 말과 상태를, 터미널 칸은 `pane.read` 로 화면을 보이고, 플러그인 칸은 그 칸을 그대로 옮겨 보였다가 되돌려 놓는다. 파일은 그 줄 둘레를 보인다. 미리보기는 줄을 고르고 80ms 뒤에 따로 읽으므로 목록은 기다리지 않는다. `⌃O` 로 켜고 끄고, 끈 것은 `handler.search.preview` 에 남는다.
  - 대화 결과를 고르면 찾은 말이 있는 자리로 간다. 찾은 줄에 `uuid` 와 도구 결과면 `tool`(tool_use_id)을 싣고, 칸의 `show(uuid, tool)` 이 앞 대화까지 읽어 찾는다. 대화마다 보이는 줄은 나와 Claude 가 한 말이 도구 출력보다 먼저다(`searcher.ts` `spokenFirst`).
  - 대화는 색인에서 찾는다. 응답의 `indexed` 가 `false` 면 색인 없이 찾은 것이라 다음 입력부터 0.25초 기다렸다 묻는다. `indexing` 은 색인을 만드는 중일 때의 퍼센트이고 화면은 「색인 만드는 중 n%」를 보이며 2초마다 다시 찾는다.
  - 다른 에이전트의 대화는 그 에이전트로 이어 연다(`agent.ui.open` 의 `agent`, `resume`). 그 에이전트의 프로그램이 없거나, 이어 여는 기능이 없거나, 보관한 대화면(`opens: false`) `ext.conversation.read` 로 기록만 읽는 화면을 연다.
- **검색 색인**: `packages/daemon/src/search/`. 파일은 `~/.config/handler/search-index/v1.db`(본인만 읽음, SQLite FTS5 `trigram`)다. 대화 글의 사본은 넣지 않고 글자 색인과 원본 파일에서의 위치만 넣는다. 보일 글은 찾을 때 원본에서 읽는다. 파일을 지켜보고 넣는 일은 `file-indexer.ts`, 색인 프로세스와 찾는 스레드를 띄우는 일은 `index-runner.ts` 가 한다. 대화에 맞춘 것은 `indexer.ts`, `searcher.ts`, `store.ts` 에 있다.
  - 에이전트마다 기록을 어디에 어떤 꼴로 두는지는 `talk-formats.ts` 에 있다. 공식 문서나 공개 소스로 꼴을 확인한 Claude, Codex, Gemini, Qwen Code, Pi, OMP, Kimi Code, Maki, Grok, Cline 을 읽는다. 한 줄이 메시지 하나인 파일은 `line` 으로 읽고, 통째로 읽어야 하는 파일(Cline, 옛 Gemini, 압축한 Codex)은 `whole` 로 읽는다. 통째로 읽는 파일은 색인에 위치 대신 메시지 순서를 넣는다. 하위 에이전트의 대화는 뺀다.
  - OpenCode, Kilo Code, Hermes, MastraCode 는 대화를 SQLite 에 둔다. 색인에 넣지 않고 찾을 때마다 그 데이터베이스를 읽기 전용으로 열어 찾는다(`talk-stores.ts`). 이 일은 `stores-main.ts` 스레드가 하고, 60초 동안 쓰지 않으면 끝낸다.
  - `indexer-main.ts` 는 데몬이 `taskpolicy -b` 로 띄우는 자식 프로세스다. 최근에 바뀐 파일부터 넣고, 폴더를 지켜보다가 바뀐 파일만 다시 본다. 대화 기록은 읽은 위치부터 이어서 넣는다. 줄어들었거나, 읽은 곳 바로 앞 512바이트가 다르거나, 다른 파일로 바뀌었으면 그 파일만 다시 넣는다. 5분마다 전체 목록을 비교해 놓친 것을 맞춘다.
  - `searcher-main.ts` 는 데몬 안의 스레드다. 세 글자부터는 FTS5 가 이어진 글자를 그대로 찾는다. 두 글자 이하는 `trigram` 이 못 찾으므로 그 글자로 시작하는 세 글자 낱말을 `fts5vocab` 에서 뽑아 모두 찾는다. 글 끝의 두 글자도 걸리게 넣을 때 줄바꿈 두 개를 붙인다.
  - 두 데몬이 함께 돌아도 쓰기는 `begin immediate` 안에서 읽은 위치를 다시 확인하고 하므로 같은 줄이 두 번 들어가지 않는다. 깨졌으면 지우고 다시 만든다. 다른 프로세스가 파일을 바꿨는지는 inode 로 안다.
  - 디스크에 빈 곳이 5GB 보다 적으면 만들지 않는다(이미 있으면 1GB). 색인이 없거나 쓸 수 없을 때는 예전처럼 `rg`·`grep` 으로 찾는다. 데몬이 새로 떠서 색인 프로세스가 아직 아무 말도 하지 않은 동안에는 전에 만든 색인으로 찾는다(`service.ts` `kept`). 다 만든 색인인지는 `state` 표의 `chats_ready` 로 안다. 이 값은 처음으로 목록을 끝까지 넣었을 때 1이 된다.
  - 넣는 글이나 표 모양을 바꾸면 `store.ts` 의 `VERSION` 을 올린다. 새 파일로 다시 만들고 옛 파일은 지운다.
  - 늦게 온 종류는 목록 맨 뒤에 붙인다. 고른 줄은 자리가 아니라 키로 기억한다. 글자가 바뀌면 앞 찾기의 답은 버린다.
- **사이드의 폴더**: 파일을 열면 바로 고칠 수 있다(`renderer/side/viewer.ts`). 마크다운은 그려진 문서에서 누른 문단만 고치고(`renderer/live-document.ts`), 나머지 글 파일은 편집기로 연다(`editor.ts`).
  - 편집기는 글을 줄마다 나눠 갖고, 100줄씩 묶어 보이는 묶음만 그린다. 글자를 치면 그 줄만 고친다. 색은 전체를 다시 계산해야 해서 0.15초 쉰 뒤에 달라진 줄만 다시 입힌다(계산이 4ms 안에 끝나는 파일은 바로 입힌다). 20만 글자가 넘으면 색을 입히지 않는다. 입력은 `beforeinput` 을 막고 줄 목록과 화면을 함께 고친다. 한글을 조합하는 동안에는 브라우저가 고친 줄을 읽어 오고 그 줄은 다시 그리지 않는다. 되돌리기 기록도 편집기가 갖는다. 그래서 메뉴의 「실행 취소」, 「다시 실행」, 「복사」, 「모두 선택」은 `focusedEditor()` 로 편집기에 전한다. 천 줄보다 넓게 고르면 화면에 보이는 묶음과 고른 양 끝 묶음만 두고 나머지 줄을 `display: none` 으로 뺀다(`thin`, `wake`). 고른 범위에 든 줄은 브라우저가 화면 밖이어도 전부 배치하기 때문이다. 스크롤할 때마다 보이는 묶음을 다시 정한다. 확인은 `scripts/e2e-editor.mjs` 로 한다.
  - `V` 는 문서 → 원문 → 차이 순서로 보기를 바꾼다. 마크다운이 아니면 코드와 차이만 있다. 차이는 git 에서 바뀐 파일에만 있고 머리 줄의 「차이」로도 연다. 차이를 보다 `]`·`[` 로 옮기면 다음 파일도 차이로 연다.
  - 고치고 저장하지 않은 파일은 목록에 노란 점이 붙고 머리글에 몇 개인지 나온다(`editor.ts` `draftedFiles`). `]`·`[` 는 목록에 보이는 순서로 옮긴다(`tree-order.ts`). 차이를 읽던 중이면 읽던 자리에 커서를 둔다.
  - 앱을 업데이트해도 열어 둔 파일, 커서(마크다운은 고치던 문단), 스크롤, 펼친 폴더, 고정한 파일이 남는다(`viewer.ts` `save`). 「변경」도 보던 대상, 줄, 봤다고 표시한 파일, 쓰던 의견이 남는다(`renderer/side/changes.ts` `save`). 「의견」은 보던 파일이나 답, 스크롤, 찾던 말, 쓰던 의견과 커서가 남는다(`renderer/side/review.ts` `save`). 찾기 막대도 찾던 말, 고른 결과와 함께 남는다(터미널 칸 `terminal-find.ts`, 대화 칸 `panes/agent/find.ts`, 파일과 「변경」 `renderer/kit/find-bar.ts` 의 `save`). 보이지 않는 화면의 찾기 막대는 그 화면이 보일 때 되살린다(`settle`). 쓰던 글을 이렇게 넘기는 입력칸에는 `data-carried` 를 붙인다. 이 표시가 없는 입력칸에 글이 있으면 업데이트가 30초까지 기다린다(`handover.ts` `unsavedText`). 새 창은 넘겨받을 때마다 `app-prefs.json` 값을 다시 읽어(`prefs.reread`), 기다리는 동안 옛 창에서 단 의견도 받는다. 사이드 전체의 값은 `side.ts` 의 `save` 가 모아 `panes/plugin.ts` 의 `saveView` 로 넘긴다.
  - 목록에서 화살표로 옮기거나 한 번 누르면 커서는 목록에 남는다. Enter 나 대화의 파일 링크로 열면 편집기로 간다. 마크다운은 글을 누르거나 Enter 를 한 번 더 눌러 쓴다. Esc 는 고친 글을 남기고 목록으로 돌아간다. 사이드의 목록에서는 Esc 를 눌러도 사이드가 닫히지 않는다(`Q` 로 닫는다).
  - 저장은 `⌘S` 나 「저장」으로 한다. 저장하지 않은 글은 `app-prefs.json` 의 `handler.fileDraft <경로>` 에 남는다. 디스크의 글이 처음 읽은 글과 다르면 저장하지 않고, 합칠지 덮어쓸지 버릴지 고르게 한다. 충돌 알림이 뜬 뒤에 더 쓴 글이 있으면 합칠 때 다시 저장을 불러 그 글까지 합친다. 남겨 둔 글은 그 글을 쓰거나 이어받은 보기만 지운다. 같은 파일을 연 다른 탭이나 고칠 수 없게 된 파일은 지우지 않는다.
  - 사이드로 포커스가 오거나, 사이드를 다시 보거나, 옆의 Claude 가 일을 마치면 파일 목록·git 상태·열린 파일을 다시 읽는다. 고친 것이 없을 때만 새 글로 바꾸고 커서와 스크롤은 지킨다. 목록은 보이는 줄이 달라졌을 때만 새로 그린다. 데몬은 폴더마다 바뀐 때(`mtime`·`ctime`)를 보고 바뀐 폴더만 다시 읽고(`ext/files.ts` `listDir`), 창이 가진 목록과 같으면 `same` 만 답한다. git 이 아닌 폴더는 5만 개까지 읽고, 그 아래 폴더는 펼 때 읽는다(`viewer.ts` `readOpened`). 문서·원문·차이를 오가도 보던 자리를 지킨다.
  - 20만 자가 넘는 파일은 색을 입히지 않는다. 이때 뒤에 까는 글은 가장 긴 줄 하나만 두고 높이는 줄 수로 잡는다. 전체 글을 넣으면 한 글자 칠 때마다 전체를 다시 배치해 느려진다.
  - 이진 파일, 2MB 넘는 파일, UTF-8 이 아닌 파일, 줄바꿈이 섞인 파일, 삭제된 파일은 읽기만 되고 머리 줄이나 본문에 이유가 나온다.
- **대화 칸에서 찾기와 보낸 메시지로 이동**: `cmd+f` 는 `panes/agent/find.ts`, 오른쪽 눈금과 `cmd+option+↑↓` 는 `panes/agent/sent.ts` 다. 둘 다 `view.ts` 의 `moveTo` 로 옮긴다. `moveTo` 는 맨 아래 따라가기를 끄고 그 항목에 자리를 묶어, 답이 이어 나와도 자리가 움직이지 않는다. 사용자가 스크롤하면 묶은 것을 푼다. 닫힌 도구의 글은 `Passage.text` 로 세고, 그 결과로 갈 때 `unfold` 로 연다. 찾기를 닫으면 `refold` 가 찾느라 연 것만 다시 닫는다.
  - 대화는 끝의 300개만 먼저 그린다(`view.ts` 의 `LAST_ITEMS`). 위로 스크롤해 앞부분에 가까워지면 200개씩 더 그리고, 찾기나 보낸 메시지로 이동하면 그 메시지까지 그린다. 맨 아래로 돌아와 새 글이 오면 다시 줄인다. 그리지 않은 메시지는 화면에 자리가 없으므로 위치는 `offsetTop` 대신 `view.topOf(item)` 으로 읽는다. 찾기가 세는 글은 `rootOf` 가 화면에 붙이지 않고 그려서 준다.
  - 답이 흘러나오는 동안에는 바뀐 항목만 고친다(`view.ts` 의 `onlyWriting`). 글은 끝난 문단까지 한 번만 그리고 마지막 문단만 다시 그린다. 문단이 끝났는지는 `settled.ts` 의 `settledLength` 가 정한다. 목록·인용·코드 블록처럼 뒤 글에 따라 모양이 바뀌는 곳에서는 나누지 않고, 답이 끝나면 전체를 한 번 다시 그린다.
  - 위로 올려 읽는 자리는 화면 맨 위 메시지와의 거리로 적어 둔다(`place`). 보이지 않는 탭도 이 값으로 업데이트 뒤에 같은 자리를 찾고, 칸 너비가 바뀌어도 읽던 메시지를 지킨다. 편 상태(모두 보기, 생각, 받은 메시지, 수정한 파일)는 `savedOpen`·`restoreOpen` 이 옮긴다.
  - 네트워크·잠자기·계정 문제로 멈춘 답은 `stops.ts` 가 한국어 한 줄로 바꾸고, 대화의 마지막 줄이면 「이어서 하기」나 「계정 바꾸기」를 붙인다. 오류 종류(`api_error`, `error`)로 먼저 알아보고, 종류가 없거나 `connection_failed` 처럼 둘로 갈리는 것은 글을 함께 본다. 다시 불러온 대화의 오류 종류는 데몬이 기록 파일에서 되살린다(`fork.ts` 의 `errorFields`).
  - 압축 앞의 대화는 열 때 받지 않는다. 창은 압축 뒤의 대화를 먼저 그리고, 위로 올리면 `agent.ui.earlier` 로 메시지 400개쯤씩 받아 앞에 붙인다(`earlier.ts` 의 `EarlierTalk`). 찾기, 보낸 메시지 목록, `Home`, `/export`, 답글 원문 찾기는 남은 것을 모두 받고, 검색에서 연 답은 그 답이 나올 때까지 받는다. 보낸 메시지의 전체 수와 열기 모음에 쓸 최근 답은 그린 뒤에 `head` 로 따로 묻는다. 데몬은 기록 파일을 끝에서부터 읽으며 부모 메시지의 줄을 찾아가고(`talk-file.ts`), 쪽의 이음표 `before` 는 파일 안의 자리다. 인자 없이 물으면 전체를 답한다. 업데이트하는 동안 떠 있는 옛 창이 그렇게 묻는다.
  - `head` 의 답은 `<상태>/talk-heads.json` 에 남겨 다음부터 기록 파일을 다시 훑지 않는다(`head-memory.ts`). 글은 남기지 않고 메시지 수와 답이 있는 자리만 남긴다. 최근에 연 200개까지 두고, 압축이나 되감기로 앞 대화가 달라지면 다시 센다.
  - 압축 뒤 대화는 대부분이 도구 결과의 그림이다. 창이 `pictures: "later"` 로 물으면 그림 대신 자리와 크기만 보내고(`later-pictures.ts`), 그림은 `agent.ui.image` 로 하나씩 준다.
- **한글 상태의 단축키**: 글을 쓰는 칸 밖에서 누른 한글 글쇠는 `app.ts` `onKeyDown` 이 맨 앞에서 `keys.ts` `readAsLatin` 으로 `event.key` 를 영문 자리 글자로 바꾼다(`ㅓ` → `j`). 층, 화면, 플러그인은 같은 이벤트를 받으므로 `event.key` 로 비교하면 된다. 글을 쓰는 칸 안에서는 `cmd`·`ctrl` 을 함께 누를 때만 바꾼다. 친 글자를 그대로 넣어야 하는 곳은 `typedKey(event)` 를 쓴다.
- **단축키 목록**: `keys.ts` `workingLabels` 가 눌러서 실제로 도는 키만 준다. 앱이 prefix 키로 바꿔 주는 키(`GHOSTTY_HOST_KEYS`)는 더하고, 그 키에 가려진 직접 키는 뺀다. 도움말은 키가 없는 동작을 보이지 않는다. 사용자가 정한 키에 가려진 기본 키는 `ResolvedKeymap.taken` 에 남고 설정의 「단축키」에 이유가 나온다.
- **닫은 뒤의 초점**: 층을 열 때 초점이 있던 요소를 `layers.ts` 가 기억하고, 모두 닫히면 `focusLeft` 가 그 글칸으로 돌려준다. 그 칸이 사라졌으면 지금 칸이나 화면으로 간다.
- **검토와 변경의 의견**: 보내지 않은 의견과 쓰던 글은 `renderer/kit/kept.ts` 가 `app-prefs.json` 의 `handler.kept <화면> <폴더> <받는 칸>` 에 남긴다. 보내면 지운다.
- **글 상자의 편집 키**: 화살표·Home·End·지우기 키에 `cmd`·`option`·`shift` 를 함께 누르면 단축키보다 글 상자가 먼저 받는다(`app.ts` 의 `editsText`). 대화 입력칸만 단축키가 먼저다.
- **Claude 칸**: 데몬이 Claude Agent SDK 의 `query()` 로 `claude` 를 띄운다. 실행 파일은 PATH, `~/.local/bin/claude`, `~/.claude/local/claude` 순으로 찾는다(`agent/runtime/executable.ts`). 대화 기록은 Claude 가 `~/.claude/projects/<폴더>/<세션>.jsonl` 에 쓰고, Handler 는 그것을 읽는다(`agent/runtime/session.ts`, `host.ts`). 폴더 신뢰는 `~/.claude.json`, 입력 기록은 `~/.claude/history.jsonl`, 설정은 `~/.claude/settings.json` 을 읽는다. 다시 열 때 모델을 넘기지 않아 settings 의 모델을 따른다.
  - 기록 파일이 있어도 대화가 없을 수 있다. 복제만 하고 말을 걸지 않은 세션의 파일에는 `history-suppression` 한 줄만 있고, 이 파일은 `--resume` 도 `--session-id` 도 실패한다. 그래서 `user`·`assistant` 줄이 있는지까지 보고(`holdsConversation`), 없으면 원본에서 새 세션 ID 로 다시 복제한다. 세션 ID 가 바뀌면 칸에 저장한 값도 바로 바꾼다(`host.ts` `report`).
  - claude 가 stderr 에 쓰는 「claude.ai MCP servers blocked by enterprise policy」는 설정대로 막았다는 안내라 `errors.jsonl` 에 남기지 않는다.
  - 입력칸에 글을 치는 중에 승인 창이나 질문이 뜨면, 마지막으로 친 뒤 0.7초가 지날 때까지 키를 받지 않는다. 치던 숫자나 Enter 가 「허용」이 되지 않게 한다.
  - 답이 시작되기 전에 Esc·Ctrl+C·멈추기 단추로 멈추면 방금 보낸 글과 첨부와 답글을 입력칸으로 되돌린다(`panes/agent/index.ts` `interrupt`, `composer.ts` `takeBack`). 입력칸에 새로 쓴 글이 있으면 되돌리지 않는다. 대화는 되감지 않으므로 보낸 메시지는 대화에 남는다. 되감으면 세션 프로세스를 다시 띄워야 해서 뒤에서 도는 명령이 끊긴다.
  - `@` 목록은 작업 폴더의 파일 앞에 `~/Downloads` 의 최근 파일을 보인다(`agent/runtime/session.ts` `recentDownloads`). 글자를 치지 않았으면 7일 안에 받은 것 다섯 개다. 폴더, 점으로 시작하는 파일, 받는 중인 파일은 뺀다.
  - 창 맨 위 줄의 PR 단추는 Claude 의 답에 나온 PR·주소·파일을 함께 모은다(`panes/agent/outputs.ts`). 하나면 바로 열고, 여럿이면 새것부터 30개까지 목록으로 보인다. `/open` 도 같은 목록이다. 파일은 디스크에 있고 화면으로 볼 수 있는 종류만 넣고, 코드 파일과 코드 블록 안의 주소는 넣지 않는다. 폴더의 PR 이 있으면 단추 이름은 그 PR 번호다.
  - 플러그인이 `registerTalkLine` 으로 올린 한 줄은 일하는 상태 줄 아래에 보이고, 누르면 사이드의 작업 탭이 열린다(`panes/agent/status.ts`).
- **졸음 방지**: 대시보드 위쪽 스위치가 `stay_awake.set` 을 부르면 데몬이 `caffeinate -i -m -s -w <데몬 PID>` 를 띄우고, 끄면 그 프로세스만 끈다. 데몬이 새 판으로 넘어갈 때 옛 데몬은 제 것을 끄고 새 데몬이 저장된 값으로 다시 띄운다. 밖에서 꺼지면 꺼짐으로 저장하고 `stay_awake_changed` 로 창에 알린다. 배터리로 쓰면서 덮개를 닫을 때 잠드는 것은 막지 못한다.
- **도구가 띄우는 브라우저**: 로그인처럼 잠깐 쓰는 웹 화면을 창 오른쪽에 연다. 테스트와 QA 는 지금처럼 playwright 로 한다.
  - 도구는 `handler browser open` 이나 소켓 `<세션>/handler-browser.sock`(0600, 앱이 연다)으로 부른다. 연결 하나가 브라우저 하나이고 연결이 끊기면 닫힌다. 한 번에 하나만 보이고 나머지는 차례를 기다린다. 메시지는 한 줄에 JSON 하나다. 도구는 `open`·`look`(주소와 요소가 보이는지)·`take`(쿠키와 localStorage)·`go`·`answer` 를, 앱은 `opened`·`reply`·`request`·`closed`·`error` 를 보낸다(`packages/shared/src/browser.ts`, `packages/app/src/main/browser.ts`).
  - 로그인 정보는 도구 이름마다 다른 Electron 파티션(`persist:browser-<도구>`)에 남는다. `take` 는 `open` 에 적은 도메인의 쿠키와 origin 의 localStorage 만 준다. `fresh` 를 주면 그 도구의 옛 로그인을 지우고 연다.
  - 페이지는 preload·node 없이 샌드박스에서 돈다. 새 창은 같은 화면에서 열고, 내려받기·권한 요청·`http(s)` 밖의 주소·대화상자는 막는다. 화면이 닫힌 뒤에 그 파티션이 보내는 요청도 막는다.
  - `guard: true` 면 요청마다 도구에 보내도 되는지 묻고, 답이 없으면 막는다. POST 는 헤더와 본문까지 준다.
  - Google 은 앱 안 브라우저 로그인을 금지한다. `accounts.google.com` 으로 가면 닫고 `google` 을 돌려주며, 도구가 Chrome 창으로 이어 간다. 「Chrome으로 열기」는 `chrome`, 닫기는 `user` 다.
  - 브라우저가 열려 있으면 앱 업데이트를 하지 않는다(`handoff.ts` `inUse`). 업데이트하는 동안 온 요청은 `updating` 으로 거절한다.
- **창 다시 그리기**: 이벤트가 오면 `app.ts` `render()` 가 화면을 새로 만들지만, 화면에 있는 요소를 바꿔 끼우지는 않는다. `renderer/patch.ts` 의 `patch()` 가 새로 만든 줄을 있는 줄과 ID 로 짝지어 다른 속성과 글자만 고친다. 이렇게 그리는 곳의 누르기 처리는 `addEventListener` 대신 `on()` 으로 건다. 처리 함수 안에서는 새로 만든 요소 변수 대신 `event.currentTarget` 을 쓴다. 새로 만든 요소는 화면에 붙지 않을 수 있다. 칸을 눌러 옮긴 포커스는 데몬이 답할 때까지 `panes-view.ts` `focusedIn()` 이 지킨다.
- **창 여러 개**: 창마다 자리 이름(`seat`)이 있다. 첫 창은 `main` 이고 나머지는 8글자다. 메인이 창 주소의 `window` 로 넘기고, 화면은 `renderer/windows.ts` 로 읽는다.
  - 여는 길은 `Cmd+N`, 파일 메뉴, Dock 메뉴, 워크스페이스·탭 메뉴의 「새 창에서 열기」, 탭을 창 밖으로 끌어내기다. `Cmd+N` 과 Dock 은 대시보드와 「새 탭」 고르기를 띄운다. 끌어낸 탭을 다른 Handler 창 위에 놓으면 그 창에서 연다(`main.ts` `handler:window-open`).
  - 창마다 따로 저장하는 값은 `seatKey()` 로 키를 만든다. `main` 은 키 그대로, 나머지는 `키@자리` 다. 보던 탭과 화면(`handler.place`), 함께 보는 탭(`handler.tabPairs`), 대화에 쓰던 글(`handler.agentDrafts`)이 그렇다. 창을 닫으면 그 창의 값을 지우고 쓰던 글만 남긴다. 남은 글은 그 대화를 다음에 여는 창이 가져간다(`drafts.ts` `takeLeftDraft`).
  - 열린 창의 목록과 위치, 크기, 최소화, 전체 화면은 `handler.windows` 에 있다. 앱을 켜면 모두 다시 연다. 저장한 위치가 지금 화면 밖이면 크기만 쓴다.
  - 데몬의 포커스는 하나다. 마지막에 쓴 창(`lead`)만 따라가고, 다른 창은 제 화면을 지킨다. 다른 창에 포커스가 오면 그 창이 보던 칸을 데몬에 알린다(`app.ts` `takeLead`). 뒤에 있는 창이 탭을 바꾸면 먼저 `lead` 를 가져간다.
  - 알림, 소리, 메뉴 막대, 데몬이 띄운 팝업은 `lead` 만 처리한다. 앱에 포커스가 있으면 모든 창에 보이는 탭을 본 것으로 친다. 알림을 누르면 그 칸을 보고 있는 창으로 가고, 없으면 `lead` 에서 연다(`main.ts` `clientLooking`).
  - 같은 터미널을 여러 창에서 보면 가장 작은 창에 맞춘다(`daemon/src/pane-sizes.ts`). 데몬이 `pane_limit` 으로 다른 창의 크기를 알리고, 큰 창은 남는 자리를 비워 둔다. 작은 창이 다른 탭으로 가면 다시 넓어진다.
- **화면을 탭으로 열기**: 새 탭 목록(`renderer/launcher.ts`)은 사이드의 화면과, 플러그인이 `registerView` 에 `tab` 을 준 화면을 함께 보인다. 사이드의 것은 `handler.side/view` 플러그인 칸 하나로 된 탭이다(`renderer/side/tab.ts`, 데몬은 `methods/side.ts` 의 `side.tab`·`side.back`). 화면을 만드는 코드는 사이드와 탭이 함께 쓴다(`renderer/side/views.ts`). 옮길 때는 만들어 둔 화면을 그대로 넘기므로(`parcel`) 고치던 글, 되돌리기, 찾던 말이 이어진다. 콘솔은 플러그인 칸이 아니라 터미널 칸을 통째로 옮긴다. 그 칸의 `sideOf` 에 원래 탭을 적어 두고 되돌릴 때 쓴다. 탭의 이름, 표시, 남길 값은 `panes/plugin.ts` 가 화면의 `tab()` 을 읽어 `plugin.pane.keep` 으로 보내고, 데몬이 세션 파일과 닫은 탭 기록에 적는다. 창 둘이 같은 탭을 보이면 쓰고 있지 않은 쪽이 새 값으로 다시 그린다. 원래 탭이 닫히면 같은 워크스페이스의 대표 탭, 없으면 첫 에이전트 탭을 따라간다(`shared/src/work-tab.ts`).
- **탭 여러 개 함께 보기**: 탭을 화면에 나온 탭의 왼쪽·오른쪽·위쪽·아래쪽으로 끌어 놓으면 그 자리가 반으로 나뉘어 함께 나온다. 몇 겹이든 섞어 나눌 수 있다. 화면만 나누고 칸은 옮기지 않으므로 탭과 칸의 ID, 세션 안의 `HANDLER_*` 는 그대로고 데몬은 묶음을 모른다. 묶음은 `renderer/tab-pairs.ts` 가 `app-prefs.json` 의 `handler.tabPairs` 에 둔다. 묶음 하나는 `{ first, second, direction, ratio }` 이고 `first`·`second` 는 탭 ID 이거나 같은 모양의 묶음이다. 그래서 두 탭만 묶던 때에 저장한 값도 그대로 읽는다. 방향 없이 `left`·`right` 로 저장된 짝은 좌우 묶음으로 읽는다. 첫 창이 아닌 창은 `seatKey()` 가 정한 이름에 따로 둔다.
  - 놓을 자리는 `panes-view.ts` 의 `aimTiles()` 가 정하고 표시한다. 나눈 화면에서는 바깥 가장자리 36px 안이면 전체를 나누고, 탭의 가운데면 그 탭과 자리를 바꾸고(`swapPlan`), 나머지는 가장 가까운 쪽으로 그 탭의 자리를 나눈다(`joinPlan`). 두 함수는 놓았을 때 할 일을 돌려주고, 놓아도 모양이 같거나 칸이 너무 작아지면 `null` 을 돌려줘서 자리가 표시되지 않는다. 다른 쪽이 탭 크기의 4% 넘게 더 가까워져야 자리를 바꾼다(`sideAt`). 나눈 화면에서 칸이 하나인 탭은 칸 위의 이름 줄을 끌어도 옮겨진다.
  - 탭 줄에서 묶음 밖의 탭 가운데에 놓으면 그 탭의 오른쪽을 나누고, 좁으면 아래를 나눈다. 같은 묶음의 탭 가운데에 놓으면 자리를 바꾼다. 탭 줄로 끌어내면 그 탭만 빠지고, 「분할 해제」는 묶음을 모두 푼다.
  - 경계를 두 번 누르면 그 경계와 같은 방향으로 이어진 칸의 크기가 고르게 된다(`evenTiles`). 경계는 묶음의 맨 위에서 내려가는 길(`"01"` 처럼 0은 `first`, 1은 `second`)로 가리킨다.
  - 지금 화면에 나온 탭은 `shownTabs()` 로 읽는다. 포커스가 있는 탭은 전처럼 `store.focusedTab()` 이고 단축키와 `focused` 는 이것을 따른다. 데몬에 보이는 칸을 알리는 `client.shown_panes.set` 에는 함께 보이는 탭의 칸이 모두 들어가서, 옆에 보이는 탭에 「완료」가 남지 않는다.
  - 칸마다 너비 240px, 높이 300px 를 줄 수 없는 창에서는 묶음을 둔 채 포커스가 있는 탭을 담은 부분 가운데 들어가는 만큼만 보이고, 창을 키우면 다시 함께 보인다(`shownTile`, `roomNeeded`, `setRoom`). 위아래로 나눈 칸에서는 입력창이 칸 높이의 40% 까지만 자라고 대화의 위아래 여백이 줄어든다.
  - 탭 줄의 순서는 데몬의 `tab.move` 로 바꾼다. 묶을 때 탭을 묶음 순서대로 이웃하게 옮기고, 밖에서 순서를 바꿔 떨어져도 `tabUnits()` 가 한 묶음으로 그린다. 탭이 닫히면 `dropClosedPairs()` 가 묶음에서 그 탭만 빼고, 보던 탭이 닫혔으면 옆 칸의 탭으로 포커스를 옮긴다.
- **새 Claude 칸의 권한 모드**: 직접 준 값, 워크스페이스 설정, `[session] new_agent_permission_mode`(기본 `inherit`) 차례로 정한다(`agent/runtime/host.ts` `withNewPaneDefaults`). 복제한 칸과 세션을 이어 연 칸에도 적용한다. 데몬이 다시 뜰 때 되살리는 칸은 쓰던 모드를 따른다. `inherit` 이면 Claude 설정의 값을 쓴다.
- **설정 창의 Claude 설정**: `~/.claude`·`~/.claude.json`·프로젝트 `.claude/` 의 settings·keybindings·메모리 파일을 읽고 쓴다. 쓰기 전에 내용 해시를 견주어 그 사이 바뀐 파일은 덮어쓰지 않는다(`packages/daemon/src/settings/files.ts` `hashOf`·`writeFiles`).
- **플러그인 명령**: manifest 의 `[[actions]]`·`[[events]]`·`[[startup]]` 명령을 플러그인 폴더에서 띄운다. 환경 변수 `HANDLER_PLUGIN_ID`·`HANDLER_PANE_ID`·`HANDLER_PLUGIN_STATE_DIR`·`HANDLER_PLUGIN_EVENT_JSON`·`HANDLER_BIN_PATH` 를 넣는다. 데몬 전체에서 동시에 32개까지만 돌고(`MAX_IN_FLIGHT`), 넘으면 `plugin_command_limit_reached` 로 거절한다(`plugins/runtime.ts`).
- **플러그인 화면**: GUI 화면은 플러그인의 `app.js` 가 그린다. `[[panes]]` 의 `data` 명령은 `plugin.pane.call` 로 그때그때 돌려 표준 출력을 받는다. 칸을 열 때 준 `--cwd`·`--env` 는 화면 인자의 `cwd`·`env` 로 넘어온다.
- **화면 뒤의 데몬 메서드 `ext.*`**: 코드는 `packages/daemon/src/ext/` 에 있다.
  - `ext.fs.*`·`ext.git.*`(`files.ts`): 파일 목록·읽기·쓰기·찾기와 `git status`·`git diff`·`git grep`·`gh pr diff`. 패치는 8 MiB, 파일은 5 MiB 까지 읽는다.
  - `ext.agent.*`(`agent.ts`): `~/.claude/projects` 의 대화 기록에서 답·도구 흐름·세션 목록을 읽는다.
  - `ext.usage.*`(`usage.ts`): Claude 사용량. 모델별 토큰은 `~/.claude/projects` 에서 계산한다. 한도 값은 세션이 `rate_limit_event` 를 받을 때마다 프로필별로 `usage-readings.ts` 가 `claude-usage.json` 에 시각과 함께 적는다. 데몬 플러그인이 `registerUsageSource` 로 다른 자료를 주면 비교해 나중에 받은 것을 쓴다. 쉬던 세션이 다시 그려지며 옛 값을 쓰지 않게 상태 줄 훅에도 이 값(`agent.ui.rate_limits`)을 넣는다.
  - 폴더의 마크다운은 `renderer/live-document.ts` 가 그린다. 그려진 글에서 누른 문단만 원문 입력 칸으로 바뀐다. 문단을 나누는 `live-blocks.ts` 는 이어 붙이면 원문과 한 글자도 다르지 않아야 한다. 마크다운이 아닌 글은 `renderer/side/editor.ts` 로 바로 연다.
  - 설정의 파일 고치기(`settings/file-editor.ts`)는 창으로 돌아올 때 파일을 다시 읽는다. 쓰던 글이 있는데 파일이 바뀌었으면 「내 글로 덮어쓰기」와 「내 글 버리기」를 보인다. 덮어쓰기는 기준만 새 파일로 바꾸고, 저장 전에 「변경 내용」에서 지워질 줄을 보여 준다. 치는 동안에는 `ctx.render()` 가 미뤄지므로 안내 칸은 하나를 두고 `hidden` 만 바꾼다.
- **칸 메타데이터 보고**: `pane.report_metadata` 는 제목·이름표·토큰이 실제로 바뀌었을 때만 이벤트를 낸다. 같은 값에도 내면 상태 이벤트를 듣는 플러그인이 다시 보고하고, 그 보고가 또 이벤트를 내 끝없이 돈다.
- **화면을 덜 그리기**: 도는 표시는 `spin 1.2s steps(12)` 하나로 쓴다. `linear` 로 두면 아무 일이 없어도 초당 120번 그린다. `renderer/seen.ts` 가 여러 표시의 시작 시각을 맞춰 한 번에 그리게 한다. 맥이 잠기거나 화면이 꺼지면 창은 `visibilityState` 가 `visible` 인 채로 남으므로 `main/seen.ts` 가 따로 알린다. 그동안 `body.unseen` 이 애니메이션을 멈추고, 되풀이해 읽는 곳은 `isSeen()` 을 보고 쉰다. 다시 보일 때 할 일은 `onSeen()` 에 건다. 시험은 `scripts/e2e-idle.mjs` 다.
- **칸이 닫힐 때**: 칸 안에서 `window`·`document` 에 건 이벤트는 닫을 때 풀거나 누르는 동안만 건다. 하나라도 남으면 닫은 칸의 화면 전체가 메모리에 남는다.
- **답을 기다리는 것**: 대시보드 맨 위 목록과 사이드바 「대시보드」의 숫자는 `dashboard-model.ts` 의 `buildNeeds` 하나로 계산한다. 승인·고르기 창에서 멈춘 칸이 한 줄, 답 끝에 글로 물은 것(`agent_asks`)이 질문마다 한 줄이다. Dock 숫자와 메뉴 막대의 숫자도 같은 목록으로 계산한다. 플러그인이 구성원(`member`)이라고 알린 탭의 질문과 보류한 칸은 뺀다. 질문 판정은 `agent/runtime/asked.ts` 가 모델 없이 한다. 끝 문단(목록으로 끝나면 그 앞 문단까지)에 물음표로 끝나는 문장이나 「정해 주세요」처럼 답을 부탁하는 문장이 있으면 질문이다. 「필요하시면 말씀해 주세요」 같은 권유, 인용, 코드 블록으로 끝나는 답은 아니다. 물은 뒤에 백그라운드 작업 알림이나 다른 대화가 보낸 글로 새 차례가 돌아도 사람이 말하기 전까지는 남는다. 같은 것을 다시 물으면 마지막 질문만 보이고 기다린 시간은 처음 물은 때부터 계산한다. 두 질문이 같은지는 묻는 말(「정해 주세요」 등)을 뺀 낱말 조각이 45% 이상 겹치는지로 정한다(`asksAgain`). 인용을 달아 답하면 그 질문만 빠지고, 인용 없이 말하거나 인용이 어느 질문과도 맞지 않으면 모두 빠진다. 인용을 만들고 읽는 함수는 `shared/src/quote.ts` 에 있다. 목록에서 쓴 답은 물은 문단을 인용해 `agent.ui.send` 로 보내므로 일하는 중이면 대기열에 들어간다(`dashboard-needs.ts`). 글로 물은 칸이 일을 끝내면 「일을 끝냈습니다」가 아니라 「답을 기다립니다」로 알린다. 구성원 탭은 물어도 「일을 끝냈습니다」다.
- **답을 기다리는 것 무시하기**: 줄마다 있는 「무시」, 고른 줄에서 ⌫·Delete, 오른쪽 클릭 메뉴가 그 질문 하나를 목록과 모든 숫자에서 뺀다(`dashboard-needs.ts` `skipNeed`). 알림의 「되돌리기」를 누르면 다시 나온다. Claude 에게는 아무것도 보내지 않는다. 무시한 것은 보류와 같은 `collapsed_space_keys` 에 `skip:` 으로 시작하는 줄로 저장하므로 앱과 데몬을 다시 켜도 남고, 이 값을 모르는 옛 데몬도 그대로 보관한다(`holds.ts`). 질문은 `ask:<칸>:<id>`, 정할 일은 `decision:<일>:<id>`, 승인·고르기 창은 `request:<칸>:<요청 ID>` 로 구별한다. 같은 칸에 창이 여럿 쌓였으면 무시하지 않은 첫 창이 보인다. 요청 ID 가 없는 칸(터미널에서 도는 에이전트, 폴더 신뢰 확인, 옛 데몬)은 `request:<칸>:` 으로 적고 칸이 멈춘 상태에서 벗어나면 앱이 지운다(`unblocked`). 없어진 질문의 줄은 무시나 보류를 바꿀 때 함께 지운다. 데몬이 막 떠서 질문을 아직 읽지 못한 칸의 줄은 지우지 않는다(`skipRemains`). 저장하기 전에 물어본 `client.state` 의 답이 늦게 오면 그 안의 `ui_state` 는 쓰지 않는다(`store.uiEdits`).
- **한도로 멈춘 세션**: 차례가 `api_error: "usage_limit_reached"` 로 끝나면 한도로 멈춘 것으로 본다. 요청이 잠깐 몰려 나는 429 에는 이 값이 없다. 대화 끝에 한도 이름과 풀리는 시각이 나오고, 워크스페이스 목록·탭·대시보드는 「한도로 멈춤」으로 보인다. 워크스페이스의 주 대화 칸과 플러그인이 구성원(`member`)이라고 알린 칸은 5시간 한도에 걸리면 누르지 않아도 예약되고, 다른 칸은 「풀리면 이어서 하기」를 눌러야 예약된다. 예약된 칸은 데몬이 이어 간다(`agent/runtime/host.ts` `continueLimited`). 사람이 멈춘 뒤 새로 말하지 않은 대화, 사람의 답을 기다리는 대화, 주간 한도는 저절로 예약하지 않는다(`session.ts` `limitedBy`, `asked.ts` `haltedByUser`·`waitsForUser`). 풀리는 시각에서 30초가 지난 칸을 대표부터 `session.limit_continue_gap_seconds`(기본 60초) 간격으로 하나씩 시작하고, 보류한 칸은 보류를 풀 때까지 건너뛴다. 저절로 예약하는 것은 기본이 꺼짐이고 `session.continue_team_after_limit` 로 켠다. 예약은 `session.json` 의 `handler_agent_limit` 에 있고, 보내기 전에 지운 것을 먼저 저장하므로 데몬이 바뀌어도 두 번 보내지 않는다. 사람이 말을 보내거나 차례를 멈추면 예약이 없어진다. 다른 대화가 보낸 글은 예약을 지우지 않고, 풀린 뒤 그 글에 먼저 답했어도 끊긴 일을 이어 가게 한다. 그 답이 사람에게 묻는 말로 끝나면 예약이 없어진다. 이어 간 뒤 새 5시간 한도에 걸리면 다시 예약하고, 이미 지난 시각을 알려 주면 예약 없이 멈춘다. SDK `getSessionMessages` 는 한도 값을 버리므로 `scanTranscript` 가 기록 파일에서 다시 읽는다.
- **herdr 에서 가져오기**: 처음 켰을 때의 창, 설정의 「화면과 동작」, `handler import herdr` 가 `import.herdr.preview` 로 목록을 받고 고른 것을 `import.herdr.run` 으로 가져온다(`packages/daemon/src/import/`). herdr 의 폴더는 읽기만 한다.
  - 이미 정한 설정과 단축키는 바꾸지 않고, 옮기지 못한 것은 이유와 함께 결과에 적는다. 도중에 실패하면 그때까지 더한 것을 거꾸로 지운다(`undo.ts`).
  - 가져온 워크스페이스는 `herdr-import.json` 에 적어 두 번 가져오지 않는다. 그 워크스페이스를 닫으면 다시 고를 수 있다.
  - Claude 는 대화를 복제해 이어 열고 원래 기록은 그대로 둔다. 플러그인의 설정과 자료는 없는 파일만 복사하고 폴더 권한은 원래 것을 따른다. pid, 잠금, 소켓 파일은 복사하지 않는다.
- **예외 하나로 데몬이 끝나지 않게 하기**: 이벤트를 듣는 함수, 칸 정보에 값을 더하는 함수(`paneInfoHooks`), 1초마다 도는 칸별 확인은 `daemon.contain()` 안에서 돈다. 하나가 실패하면 기록하고 나머지를 이어 간다. 같은 오류는 한 번만 적는다. 아무도 받지 않은 약속의 실패는 `DaemonModules.rejected` 가 기록한다. 그 밖에 아무도 받지 않은 예외가 나면 저장하고 끝낸다.
- **Claude 프로필**: 플러그인이 `registerClaudeProfiles` 로 Claude 를 켤 때 쓸 설정 폴더와 환경 변수를 이름마다 줄 수 있다(`agent/runtime/profiles.ts`). 본체에는 프로필이 없고, 로그인 정보를 읽거나 쓰는 코드도 없다. 프로필이 있는 대화를 되살릴 때는 플러그인이 켜질 때까지 기다린다(`config.pluginsReady`). 그 플러그인이 없으면 기본 설정으로 몰래 열지 않고 까닭을 보인다. 그 칸은 1초마다 다시 보고, 프로필이 생기면 저절로 이어 간다(`session.ts` `profileArrived`). 프로그램이 데몬 밖에서 계속 돌고 있던 칸은 플러그인이 없어도 그대로 이어 받는다. 플러그인을 켜는 사이에 연 새 칸은 다 켜진 뒤에 프로필을 고른다(`chooseProfile`).
  - 프로필은 `session.json` 의 claude 인자에 `--handler-profile <이름>` 으로 저장한다. 사람이 고르지 않은 것은 `--handler-profile-auto` 를 붙여 구별한다. 플러그인이 `[pane.claude_flags]` 에 적은 옛 이름도 읽고, 그 플러그인이 꺼져 있어도 읽는다.
- **바로 열기**: 세션마다 떠 있는 로컬 화면, PR, 만든 파일을 모아 사이드 「작업」 맨 위와 대시보드 칸 줄 아래에 보인다(`made.ts`, 읽는 규칙은 `made-reading.ts`, 창은 `renderer/made.ts`). 모델을 부르지 않는다.
  - 화면은 지금 듣고 있는 vite·next·webpack·rspack 포트만 보인다. 서버를 띄운 폴더의 git 저장소에서 그 세션이 이틀 안에 파일을 고쳤거나, 세션이 브라우저 도구로 그 포트를 열었거나, 세션의 명령이 도는 동안 뜬 서버일 때 그 세션의 것으로 본다. 주소에는 마지막으로 연 경로를 붙이고 물음표 뒤는 저장하지 않는다. `curl` 로 부른 것은 세지 않는다.
  - PR 은 `PullService` 가 아는 것을 쓴다. 열린 PR 과 하루 안에 병합하거나 닫은 PR 이다.
  - 파일은 문서·표·그림·영상 종류만 본다. 도구에 준 글이나 결과에 나온 경로 가운데 그 도구가 도는 동안 고쳐진 파일, 쓰기 도구로 쓴 파일, 답에 적은 파일 가운데 하루 안에 고쳐진 것이다. 보일 때마다 디스크에 있는지 다시 본다. git 이 추적하는 파일, 임시 폴더, `~/.claude` 는 뺀다. 답에 적은 파일이 먼저 나온다.
  - 구성원 탭이 띄운 화면과 만든 PR 은 주 대화 쪽에도 보인다. 대시보드에서는 구성원 탭이 열려 있으면 그 줄에만, 닫혔으면 주 대화 줄에 보인다. 구성원은 플러그인이 알린 탭의 역할이다(`tab-roles.ts`).
  - 기록은 `<세션>/made.json` 에 7일 남는다. 데몬이 새로 뜨면 지난번에 읽은 곳부터 대화 기록을 마저 읽는다.
- **대시보드·미디어**: 칸이 움직인 때와 기다리는 승인은 `ext.pane.activity`(`ext/activity.ts`)로 읽는다. 칸마다 맡은 일의 단계, 경고, 결과는 플러그인이 `registerTeamRecords` 로 얹는다. 화면 캡처 모음은 설정 `folders.screenshots` 와 `<세션>/agent-attachments` 를 읽는다(`ext/media.ts`).

## 개발 도구

| 명령 | 하는 일 |
|---|---|
| `npm run build` | 타입 검사 뒤 앱 번들(`packages/app/dist`) |
| `npm run package` | `dist/Handler.app` 묶기(`scripts/package-mac.mjs`) |
| `node scripts/package-desktop.mjs` | 윈도와 리눅스의 설치 파일을 `dist` 에 만든다. 그 운영체제에서 돌린다. `--unpacked` 는 앱 폴더까지만, `--fast` 는 압축을 덜 해 빨리 만든다 |
| `node scripts/installers/mac.mjs` | 릴리스에 올릴 dmg 와 zip 을 `dist-release` 에 만든다. `.env` 가 있는 폴더에서는 멈춘다 |
| `npm run signing` | 서명 인증서 만들기. 이미 있으면 그대로 둔다(`scripts/make-signing-cert.mjs`) |
| `npm run smoke` | 화면 스모크(`scripts/smoke-app.mjs`). 주요 화면·겹창·플러그인 화면을 차례로 열어 콘솔 오류와 빈 화면을 잡는다. `--packaged` 면 `dist/Handler.app` 으로, 아니면 개발 판으로 돈다. 화면 이름을 쉼표로 주면 그것만 연다(예: `npm run smoke -- overlay/settings,pane/agent`). 결과는 `.tmp/smoke-app/shots/` 의 PNG 와 `report.json` 이고, 문제가 있으면 종료 코드 1 |
| `node scripts/run-all.mjs` | 규칙 검사·타입 검사·빌드·단위 시험을 하고 화면·데몬 시험을 다섯 줄로 나눠 동시에 돌린 뒤 앱을 묶어 확인한다. `--lanes=3` 으로 줄 수를 바꾸고, `--skip=package` 로 묶기를 빼고, 이름을 적으면 그 시험만 돌린다. 표와 로그는 `.tmp/run-all/` 에 남는다 |
| `npm run install:app` | 묶기 → 묶은 앱으로 스모크 → 통과할 때만 `~/Applications/Handler.app` 을 바꿔 끼우고 떠 있는 창을 새 앱으로 넘긴다(`scripts/install-app.sh`). 스모크는 시험 창을 띄우므로 사람이 쓰는 중이면 `bash scripts/install-app.sh --no-smoke` 로 돌린다. 옛 앱은 이름 끝에 `.prev-<시각>` 을 붙여 두고 최근 3개만 남기며, 그 안의 프로그램이 돌고 있으면 지우지 않는다. 옛 이름 `Handle.app` 링크가 있으면 그대로 둔다. 열린 칸의 `HANDLER_BIN_PATH` 가 옛 경로일 수 있어서다. 스모크가 실패하면 바꾸지 않는다 |
| `npm run audit:css` | 빌드된 `renderer.css` 에 없는 클래스를 코드에서 찾는다(`scripts/audit-css.py`) |
| `npm run check:rules` | 저장소 규칙 검사(`scripts/check-rules.py`): `pkill`·`killall`·`pgrep` 으로 끄기, 시험 스크립트가 격리 모듈을 안 쓰거나 실제 설정 경로를 가리키는 것. `HANDLER_EXTRA_PLUGINS` 폴더에 `banned.txt` 가 있으면 거기 적은 말도 찾고, `own_rules.py` 가 있으면 그 안의 `check(path, lines, report)` 도 파일마다 부른다. 이어서 번역(`check-i18n.mjs`)과, 통로로 읽은 값을 창 전체가 함께 쓰는 변수에 두는 곳(`check-machines.mjs`)을 본다 |

시험 격리는 `scripts/test-env.mjs` 하나로 한다. `testEnv(이름)` 은 `HANDLER_*`·`HERDR_*`·`CLAUDE*` 환경 변수를 지우고, `HANDLER_CONFIG_DIR=.tmp/<이름>`, `HOME=.tmp/<이름>-home` 으로 바꾼다. 그 뒤 소켓·세션 파일이 `.tmp` 안인지 검사하고, 아니면 종료 코드 2로 멈춘다. `launch()` 는 개발 판이나 묶은 앱을 띄우고, `stop()` 은 시험 데몬을 끈 뒤 그 폴더를 쓰는 남은 프로세스를 PID 로 끈다. 자기 설정을 그대로 두고 검사만 하려면 `guardedShared()` 로 `@handler/shared` 를 불러온다.

`run-all` 은 지난번에 오래 걸린 시험부터 시작한다(`.tmp/run-all/seconds.json`). 홈 폴더를 함께 쓰는 시험(`run-all.mjs` 의 `SHARED_HOME`)만 한 줄에서 차례로 돌고 나머지는 시험마다 폴더가 따로다. 동시에 다섯 줄까지 돌고, 부하가 코어 수의 1.5배를 넘으면 새 시험을 시작하지 않는다. 일곱 줄은 1~2분 빨라지지만 속도를 재는 시험의 값이 두 배 넘게 늘어나 쓰지 않는다. 알림으로 켜졌던 화면이 꺼지며 맥이 DarkWake 로 들어가면 떠 있던 시험 앱이 모두 닫힌다. 실패한 시험이 그때 돌고 있었으면 한 번 다시 돌리고 표에 적는다.

시험은 앱 안의 클립보드 함수를 바꿔 끼워 실제 클립보드를 건드리지 않는다. 메뉴의 붙여넣기처럼 실제 클립보드를 쓰는 확인은 `borrowClipboard()` 나 `pasteText()` 로 한다. 원래 내용을 보관했다가 되돌리고, 다른 시험과 겹치지 않게 차례를 기다린다. 클립보드에 시험 글이 들어 있지 않으면 붙여넣지 않는다.

## 새 칸이 열리는 폴더

`terminal.new_cwd = "follow"`(기본값)면 새 칸은 원래 칸의 지금 폴더에서 열린다. 데몬은 칸 폴더를 주기적으로 적어 두지만, `cd` 직후에 칸을 나누면 그 값이 옛 폴더일 수 있다. 그래서 `pane.split`·`tab.create`·`workspace.create`·`layout.apply`·`agent.start`·`agent.ui.open` 은 폴더를 따로 받지 않았을 때 원래 칸의 폴더를 그 순간에 다시 읽는다(`packages/daemon/src/daemon.ts` `refreshSourceCwds`). 확인은 `scripts/smoke-follow-cwd.mjs` 가 한다.

## 데몬만 새 판으로 바꾸기

`handler update --handoff` 와 앱 메뉴 「업데이트」는 창과 데몬을 새 판으로 넘긴다. 떠 있는 앱이 없으면 데몬만 바꾸고, 판이 같으면 아무것도 바꾸지 않는다. `handler server live-handoff` 는 데몬만 늘 바꾼다. 어느 쪽도 칸 프로그램을 끊지 않는다.

창은 다음 순서로 넘어간다(`packages/app/src/main/handoff.ts`, `main.ts` 의 `handoffSource`·`arrive`, `renderer/handover.ts`).

1. 옛 앱이 `<세션>/handler-app.sock` 에서 업데이트 요청을 받고, 일회용 토큰을 넣어 새 앱을 `open -n -g` 로 띄운다. 새 앱이 뜨자마자 끝나면 옛 앱을 그대로 쓴다.
2. 새 앱은 토큰으로 옛 앱에 붙고, 옛 창 바로 위에 같은 위치와 크기로 투명한 창을 만들어 화면을 다 그린다.
3. 옛 앱은 입력이 0.8초 멈출 때까지 최대 30초 기다린 뒤 마지막 상태(보던 탭, 쓰던 글, 붙인 파일, 스크롤, 펼친 도구)를 다시 넘긴다. 설정이나 대화창이 열려 있어도 닫힐 때까지 기다린다.
4. 새 창이 보인 뒤에 옛 앱이 끝난다. 넘긴 뒤 옛 앱은 `app-prefs.json` 에 쓰지 않는다(`handing`). 끝나기 전에 데몬의 포커스를 따라가 새 앱이 저장한 「보던 곳」을 덮은 일이 있다.

데몬만 바뀔 때도 창을 새로 읽지 않고 다시 붙는다. 새 데몬은 보고 있는 탭의 터미널 화면을 먼저 보내 답하고, 나머지 터미널은 그 뒤에 보낸다(`server.ts` `attach`). 새 데몬이 뜨는 데 단계마다 걸린 시간은 `daemon.log` 의 `listening on` 줄에 남는다. 끊긴 사이에 터미널 칸에 친 글은 모았다가 보낸다. 두 앱이 잠깐 함께 떠 있으므로 창 쪽 설정은 localStorage 대신 `<세션>/app-prefs.json` 에 둔다. 새 데몬이 뜨지 못하면 옛 데몬이 그대로 돈다. 확인은 `scripts/smoke-update.mjs`(터미널 칸과 창)와 `scripts/smoke-agent-handoff.mjs`(Claude 칸)가 한다.

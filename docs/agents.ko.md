# 에이전트마다 할 수 있는 것

<!-- `node scripts/agent-table.mjs` 가 쓴다. scripts/fixtures/agents/parity.json 을 고친다. -->

Claude 는 이 표의 것을 모두 합니다. 나머지는 2027년 1월 2일의 공개 문서, 프로토콜, 소스를 보고 정리했습니다.

- **됨**: Handler 에서 됩니다. 공개된 규격대로 만든 가짜 서버로 시험했습니다. **진짜 프로그램으로 확인한 것은 없습니다.**
- **없음**: 에이전트에 없거나, 다른 앱에 열어 둔 프로토콜에 없습니다. Handler 는 그 단추를 숨깁니다.
- **—**: 공개된 자료로는 알 수 없습니다. 연결할 때 에이전트가 된다고 알리면 단추가 나옵니다.

말 대기 줄, 할 일, `!` 셸 명령, 알림, 대시보드의 「답을 기다리는 것」, 대화 찾기, SSH 터미널 화면, `handler agent` 명령, 플러그인 API 의 대화 기능은 모든 에이전트에서 됩니다.

| 기능 | Codex | Gemini | OpenCode | Cursor | Copilot | Qwen Code |
|---|---|---|---|---|---|---|
| 새로 열기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 로그인 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 말 보내기와 대기 줄 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 일하는 중에 바로 읽히기 | 됨 | 없음 | 됨 | — | — | 없음 |
| 멈추기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 답과 생각 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 도구 쓰는 모습 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 승인 한 번 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 늘 승인 | 됨 | 됨 | 됨 | — | — | 됨 |
| 거절하고 말하기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 실행 방식 | 됨 | 됨 | 됨 | — | — | 됨 |
| 계획 모드 | 됨 | 됨 | 됨 | — | — | 됨 |
| 질문 창 | 됨 | 없음 | 됨 | — | — | 됨 |
| 모델 고르기 | 됨 | 됨 | 됨 | — | — | 됨 |
| 생각 수준 고르기 | 됨 | 없음 | 됨 | — | — | 됨 |
| 그림 붙이기 | 됨 | 됨 | 됨 | — | — | 됨 |
| 파일 붙이기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| / 명령과 스킬 | 됨 | 됨 | 됨 | — | 됨 | 됨 |
| MCP 보기와 켜고 끄기 | 됨 | 없음 | 없음 | 없음 | 없음 | 없음 |
| MCP 로그인 | 됨 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 할 일 목록 | 됨 | 없음 | 없음 | — | — | 됨 |
| 하위 에이전트 | 됨 | 없음 | 됨 | — | — | 됨 |
| 백그라운드 작업 | 됨 | 없음 | 없음 | — | — | 없음 |
| 바뀐 파일 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 이어 열기 | 됨 | 됨 | 됨 | — | — | 됨 |
| 지난 대화 고르기 | 됨 | 됨 | 됨 | — | — | 됨 |
| 대화 되돌리기와 고쳐 보내기 | 됨 | 없음 | 없음 | 없음 | 없음 | 됨 |
| 파일 되돌리기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 대화 복제 | 됨 | 없음 | 됨 | — | — | 됨 |
| 메시지부터 복제 | 됨 | 없음 | 없음 | — | — | 없음 |
| 압축 | 됨 | 없음 | 됨 | — | 됨 | 됨 |
| 컨텍스트 사용량 | 됨 | 됨 | 됨 | — | — | — |
| 비용 | 없음 | 없음 | 됨 | — | — | 없음 |
| 사용량 한도 보기 | 됨 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 한도가 풀리면 이어 가기 | 됨 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 계정 여럿(플러그인으로) | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 지시 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 훅, 권한, MCP 설정 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 팀 지시 전달 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 대화에 남기지 않고 묻기 | 됨 | 없음 | 됨 | 없음 | 없음 | 됨 |
| 보고서 | 됨 | 없음 | 됨 | 없음 | 없음 | 됨 |
| 작업 폴더 더하기 | 됨 | 없음 | 됨 | 없음 | 없음 | 없음 |
| 작업 폴더 바꾸기 | 됨 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 그 에이전트의 원격 제어 | 됨 | 없음 | 없음 | 없음 | 없음 | 없음 |

| 기능 | Kimi Code | Kiro | Droid | Devin | Grok | Antigravity |
|---|---|---|---|---|---|---|
| 새로 열기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 로그인 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 말 보내기와 대기 줄 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 일하는 중에 바로 읽히기 | 됨 | 됨 | — | — | 됨 | 됨 |
| 멈추기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 답과 생각 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 도구 쓰는 모습 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 승인 한 번 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 늘 승인 | 됨 | — | — | — | 됨 | 됨 |
| 거절하고 말하기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 실행 방식 | 됨 | 됨 | — | — | — | 됨 |
| 계획 모드 | 됨 | 됨 | — | — | — | 됨 |
| 질문 창 | 됨 | — | — | — | — | 됨 |
| 모델 고르기 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| 생각 수준 고르기 | 됨 | 됨 | — | — | — | 됨 |
| 그림 붙이기 | 됨 | 됨 | — | — | 없음 | 됨 |
| 파일 붙이기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| / 명령과 스킬 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| MCP 보기와 켜고 끄기 | 없음 | — | 없음 | 없음 | 됨 | 없음 |
| MCP 로그인 | 없음 | 없음 | 없음 | 없음 | 됨 | 없음 |
| 할 일 목록 | 됨 | — | — | — | — | — |
| 하위 에이전트 | 없음 | — | — | — | — | — |
| 백그라운드 작업 | 없음 | — | — | — | 됨 | — |
| 바뀐 파일 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 이어 열기 | 됨 | 됨 | — | — | 됨 | 됨 |
| 지난 대화 고르기 | 됨 | 됨 | — | — | 됨 | 됨 |
| 대화 되돌리기와 고쳐 보내기 | 없음 | — | 없음 | 없음 | 됨 | 없음 |
| 파일 되돌리기 | 없음 | 없음 | 없음 | 없음 | 됨 | 없음 |
| 대화 복제 | 됨 | 됨 | — | — | 됨 | 됨 |
| 메시지부터 복제 | 없음 | — | — | — | 됨 | — |
| 압축 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| 컨텍스트 사용량 | 됨 | 됨 | — | — | — | — |
| 비용 | 없음 | — | — | — | 없음 | 없음 |
| 사용량 한도 보기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 한도가 풀리면 이어 가기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 계정 여럿(플러그인으로) | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 지시 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 훅, 권한, MCP 설정 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 팀 지시 전달 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 대화에 남기지 않고 묻기 | 됨 | 됨 | 없음 | 없음 | 됨 | 됨 |
| 보고서 | 됨 | 됨 | 없음 | 없음 | 됨 | 됨 |
| 작업 폴더 더하기 | 됨 | — | 없음 | 없음 | 없음 | 됨 |
| 작업 폴더 바꾸기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 그 에이전트의 원격 제어 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |

| 기능 | Cline | Kilo Code | Qoder | Hermes | OMP | MastraCode |
|---|---|---|---|---|---|---|
| 새로 열기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 로그인 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 말 보내기와 대기 줄 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 일하는 중에 바로 읽히기 | 없음 | 없음 | — | 없음 | 됨 | 없음 |
| 멈추기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 답과 생각 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 도구 쓰는 모습 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 승인 한 번 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 늘 승인 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| 거절하고 말하기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 실행 방식 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 계획 모드 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| 질문 창 | 없음 | 없음 | — | 됨 | 됨 | 없음 |
| 모델 고르기 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| 생각 수준 고르기 | 됨 | 됨 | — | 됨 | 됨 | 됨 |
| 그림 붙이기 | 됨 | 됨 | 됨 | 됨 | 됨 | 없음 |
| 파일 붙이기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| / 명령과 스킬 | 없음 | 됨 | 됨 | 됨 | 됨 | 됨 |
| MCP 보기와 켜고 끄기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| MCP 로그인 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 할 일 목록 | 없음 | 없음 | — | 됨 | 됨 | 없음 |
| 하위 에이전트 | 없음 | 없음 | — | 없음 | 없음 | 없음 |
| 백그라운드 작업 | 없음 | 없음 | — | 없음 | 없음 | 없음 |
| 바뀐 파일 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 이어 열기 | 됨 | 됨 | — | 됨 | 됨 | 없음 |
| 지난 대화 고르기 | 됨 | 됨 | — | 됨 | 됨 | 없음 |
| 대화 되돌리기와 고쳐 보내기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 파일 되돌리기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 대화 복제 | 없음 | 됨 | — | 됨 | 됨 | 없음 |
| 메시지부터 복제 | 없음 | 없음 | — | 없음 | 없음 | 없음 |
| 압축 | 없음 | 됨 | — | 됨 | 됨 | 없음 |
| 컨텍스트 사용량 | 없음 | 됨 | — | 됨 | 됨 | 됨 |
| 비용 | 없음 | 됨 | — | — | 됨 | 없음 |
| 사용량 한도 보기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 한도가 풀리면 이어 가기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 계정 여럿(플러그인으로) | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 지시 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 훅, 권한, MCP 설정 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 팀 지시 전달 | 됨 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 대화에 남기지 않고 묻기 | 없음 | 됨 | 없음 | 됨 | 됨 | 없음 |
| 보고서 | 없음 | 됨 | 없음 | 됨 | 됨 | 없음 |
| 작업 폴더 더하기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 작업 폴더 바꾸기 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 그 에이전트의 원격 제어 | 없음 | 없음 | 없음 | 없음 | 없음 | 없음 |

| 기능 | Maki | Muse Code | Pi | Amp | Letta Code |
|---|---|---|---|---|---|
| 새로 열기 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 로그인 | 됨 | 됨 | 없음 | 됨 | 됨 |
| 말 보내기와 대기 줄 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 일하는 중에 바로 읽히기 | 없음 | — | 됨 | 됨 | 없음 |
| 멈추기 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 답과 생각 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 도구 쓰는 모습 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 승인 한 번 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 늘 승인 | 됨 | — | 없음 | 됨 | 됨 |
| 거절하고 말하기 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 실행 방식 | 됨 | 됨 | 없음 | 됨 | 됨 |
| 계획 모드 | 됨 | — | 없음 | 없음 | 없음 |
| 질문 창 | 됨 | — | 됨 | 없음 | 없음 |
| 모델 고르기 | 됨 | — | 됨 | 됨 | 됨 |
| 생각 수준 고르기 | 됨 | — | 됨 | 됨 | 됨 |
| 그림 붙이기 | 됨 | — | 됨 | 됨 | 됨 |
| 파일 붙이기 | 됨 | 됨 | 됨 | 됨 | 됨 |
| / 명령과 스킬 | 됨 | — | 됨 | 됨 | 됨 |
| MCP 보기와 켜고 끄기 | 없음 | 없음 | 없음 | 없음 | 없음 |
| MCP 로그인 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 할 일 목록 | 없음 | — | 없음 | 됨 | 없음 |
| 하위 에이전트 | 없음 | — | 없음 | 없음 | 없음 |
| 백그라운드 작업 | 없음 | — | 없음 | 없음 | 없음 |
| 바뀐 파일 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 이어 열기 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 지난 대화 고르기 | 됨 | — | 됨 | 됨 | 됨 |
| 대화 되돌리기와 고쳐 보내기 | 없음 | 없음 | 됨 | 없음 | 없음 |
| 파일 되돌리기 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 대화 복제 | 없음 | — | 됨 | 없음 | 없음 |
| 메시지부터 복제 | 없음 | — | 됨 | 없음 | 없음 |
| 압축 | 됨 | — | 됨 | 없음 | 됨 |
| 컨텍스트 사용량 | 됨 | — | 됨 | 됨 | 없음 |
| 비용 | 됨 | — | 됨 | 됨 | 없음 |
| 사용량 한도 보기 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 한도가 풀리면 이어 가기 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 계정 여럿(플러그인으로) | 됨 | 됨 | 됨 | 됨 | 됨 |
| 지시 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 없음 |
| 훅, 권한, MCP 설정 파일 고치기 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 팀 지시 전달 | 됨 | 됨 | 됨 | 됨 | 됨 |
| 대화에 남기지 않고 묻기 | 없음 | 없음 | 됨 | 없음 | 없음 |
| 보고서 | 없음 | 없음 | 됨 | 없음 | 없음 |
| 작업 폴더 더하기 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 작업 폴더 바꾸기 | 없음 | 없음 | 없음 | 없음 | 없음 |
| 그 에이전트의 원격 제어 | 없음 | 없음 | 없음 | 없음 | 없음 |

## 근거

- **Codex**: <https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol>, <https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>, <https://developers.openai.com/codex>
  - 일하는 중에 바로 읽히기: turn/steer
  - 계획 모드: turn/start 의 collaborationMode(시험 기능)와 plan 항목
  - MCP 보기와 켜고 끄기: mcpServerStatus/list, config/value/write
  - MCP 로그인: mcpServer/oauth/login
  - 하위 에이전트: collabAgentToolCall, subAgentActivity 항목과 parentThreadId
  - 백그라운드 작업: thread/backgroundTerminals/list, terminate(시험 기능)
  - 대화 되돌리기와 고쳐 보내기: thread/fork 의 lastTurnId 로 앞부분만 남긴 대화로 옮긴다. thread/revert 는 paginated 대화에만 된다
  - 파일 되돌리기: thread/revert 설명에 「파일은 되돌리지 않는다」고 적혀 있다
  - 비용: app-server 알림에 대화 비용이 없다
  - 한도가 풀리면 이어 가기: codexErrorInfo usageLimitExceeded 와 account/rateLimits
  - 계정 여럿(플러그인으로): CODEX_HOME 폴더
  - 팀 지시 전달: developerInstructions
  - 작업 폴더 더하기: sandboxPolicy.writableRoots
  - 작업 폴더 바꾸기: turn/start 의 cwd
  - 그 에이전트의 원격 제어: remoteControl/enable, pairing/start(시험 기능)
- **Gemini**: <https://github.com/google-gemini/gemini-cli/tree/main/packages/cli/src/acp>, <https://geminicli.com/docs>
  - 일하는 중에 바로 읽히기: ACP 구현에 끼어 말하기가 없다
  - 생각 수준 고르기: ACP 구현에 생각 수준 옵션이 없다
  - 할 일 목록: plan 갱신을 보내지 않는다
  - 지난 대화 고르기: session/list 는 없고 session/load 는 있다. 목록은 Handler 가 읽는 ~/.gemini 기록에서 만든다
  - 질문 창: ACP 에서는 선택지 없이 허용과 거절만 묻는다
  - 계획 모드: 모드 plan 과 exit_plan_mode 승인
  - 압축: ACP 명령 목록에 압축이 없다
- **OpenCode**: <https://github.com/anomalyco/opencode/tree/dev/packages/cli/src/acp>, <https://opencode.ai/docs/acp>
  - 일하는 중에 바로 읽히기: _session/steering
  - 하위 에이전트: opencode/child-session 메타
  - 대화 복제: session/fork
  - 압축: /compact 명령과 compaction_update
  - 작업 폴더 더하기: additionalDirectories
  - 계획 모드: 모드 plan
  - 할 일 목록: ACP 구현이 plan 갱신을 보내지 않는다
- **Cursor**: <https://github.com/agentclientprotocol/registry/blob/main/cursor/agent.json>, <https://docs.grok.com/build/agents-window/rules.md>
- **Copilot**: <https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server>, <https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference>
  - / 명령과 스킬: available_commands_update 로 알린다. 기본 명령과 스킬이 함께 온다
  - 압축: /compact 명령
  - 계획 모드: /plan 명령은 된다. 실행 방식으로 고르는지는 적혀 있지 않다
- **Qwen Code**: <https://github.com/QwenLM/qwen-code/tree/main/packages/cli/src/acp-integration>, <https://qwenlm.github.io/qwen-code-docs>
  - 대화 되돌리기와 고쳐 보내기: 확장 메서드 rewindSession
  - 파일 되돌리기: 되돌릴 지점의 promptId 를 ACP 로 알려 주지 않는다
  - 하위 에이전트: 도구 메타의 parentToolCallId
  - 대화 복제: session/fork
- **Kimi Code**: <https://github.com/MoonshotAI/kimi-code/tree/main/packages/acp-server>, <https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-acp.md>
  - 일하는 중에 바로 읽히기: _session/steering
  - 하위 에이전트: ACP 구현이 하위 에이전트를 따로 알리지 않는다
  - 대화 복제: session/fork
  - 작업 폴더 더하기: additionalDirectories
  - 압축: /compact 명령
- **Kiro**: <https://kiro.dev/docs/cli/acp/>, <https://kiro.dev/docs/cli/v3/acp-migration/>
  - 대화 복제: session/fork
  - 압축: _kiro/session/compact
  - 계획 모드: planner 모드
  - / 명령과 스킬: available_commands_update
  - 일하는 중에 바로 읽히기: _session/steer
  - 컨텍스트 사용량: session_info_update 의 context_usage. 비율만 알린다
  - 대화 되돌리기와 고쳐 보내기: 고른 메시지에서 session/fork 로 나누라고만 적혀 있고 메시지를 가리키는 법이 없다
  - MCP 보기와 켜고 끄기: _kiro/mcp/status 를 그리라고만 적혀 있고 내용이 없다
- **Droid**: <https://docs.factory.com/droid-exec/overview.md>, <https://docs.factory.com/droid-cli/cli-reference.md>
- **Devin**: <https://docs.devin.ai/cli/acp/zed.md>, <https://docs.devin.ai/cli/reference/commands.md>
  - 압축: /compact 명령
  - 계획 모드: /plan 명령은 된다. 실행 방식으로 고르는지는 적혀 있지 않다
- **Grok**: <https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/agent/mvp_agent/acp_agent.rs>, <https://github.com/xai-org/grok-build/tree/main/crates/codegen/xai-grok-pager/docs/user-guide>
  - 일하는 중에 바로 읽히기: x.ai/interject
  - 그림 붙이기: promptCapabilities 에 그림이 없다
  - 대화 복제: x.ai/session/fork
  - 메시지부터 복제: x.ai/session/fork 의 targetPromptIndex
  - 대화 되돌리기와 고쳐 보내기: x.ai/rewind/execute
  - 파일 되돌리기: x.ai/rewind/execute 의 mode all, files_only
  - 대화에 남기지 않고 묻기: x.ai/btw
  - 백그라운드 작업: x.ai/task/list, x.ai/task/kill
  - MCP 보기와 켜고 끄기: x.ai/mcp/list, x.ai/mcp/toggle
  - MCP 로그인: x.ai/mcp/auth_trigger
  - 압축: x.ai/compact_conversation
- **Antigravity**: <https://antigravity.google/docs/ide/extensions/acp/>
  - 일하는 중에 바로 읽히기: 도는 중에 session/prompt 를 보내면 끼어든다
  - 대화 복제: session/fork
  - 계획 모드: 모드 plan
  - 압축: /compact 명령
- **Cline**: <https://github.com/cline/cline/tree/main/apps/cli/src/acp>, <https://docs.cline.bot>
- **Kilo Code**: <https://github.com/Kilo-Org/kilocode/tree/main/packages/opencode/src/acp>, <https://kilo.ai/docs>
- **Qoder**: <https://docs.qoder.com/cli/acp.md>
- **Hermes**: <https://github.com/NousResearch/hermes-agent/tree/main/acp_adapter>
- **OMP**: <https://github.com/can1357/oh-my-pi/tree/main/packages/coding-agent/src/modes/acp>
  - 일하는 중에 바로 읽히기: _session/steering
  - 대화 복제: session/fork
- **MastraCode**: <https://github.com/mastra-ai/mastra/tree/main/mastracode/sdk/src/acp>
  - 이어 열기: 소스에 loadSession: false
  - 그림 붙이기: promptCapabilities 를 알리지 않는다
- **Maki**: <https://github.com/tontinton/maki/tree/main/maki-acp/src>
  - 하위 에이전트: 승인에만 부모 도구를 적고 하위 대화는 알리지 않는다
- **Muse Code**: <https://github.com/agentclientprotocol/registry/blob/main/muse-code/agent.json>, <https://dev.meta.ai/docs/muse-code>, <https://dev.meta.ai/docs/muse-code/changelog>
  - 실행 방식: 변경 기록에 session/set_mode 가 적혀 있다
  - 이어 열기: 변경 기록에 저장된 대화를 불러온다고 적혀 있다
- **Pi**: <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md>
  - 대화 되돌리기와 고쳐 보내기: fork 명령
  - 대화 복제: clone 명령
  - 메시지부터 복제: fork 명령
  - 실행 방식: 승인 방식이 없다
  - 계획 모드: 계획 모드가 없다
  - 로그인: RPC 에 로그인이 없다. 터미널에서 pi 를 켜 /login 으로 한다
- **Amp**: <https://github.com/tao12345666333/amp-acp>, <https://ampcode.com/docs>
  - 일하는 중에 바로 읽히기: _amp/session/steer
  - 하위 에이전트: 어댑터가 하위 에이전트를 따로 알리지 않는다
- **Letta Code**: <https://github.com/letta-ai/letta-acp>, <https://docs.letta.com/platform/acp/index.md>
  - 지시 파일 고치기: 지시 파일 대신 에이전트의 기억을 쓴다

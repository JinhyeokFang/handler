# 플러그인 예시

[English](README.md) · 한국어

그대로 쓰거나, 읽거나, 고쳐 쓸 수 있는 온전한 플러그인이다. 저마다 다른 자리를 쓴다. 앱에 들어 있지 않고, 켜기 전에는 모두 꺼져 있다. 내 플러그인을 시작할 때 베껴도 된다. 라이선스는 Handler 와 같다.

## 켜 보기

이 저장소를 받았으면 이렇게 한다.

```sh
handler plugin link examples/plugins/focus-timer
```

받지 않았으면 이렇게 한다.

```sh
handler plugin install jinhyeokfang/handler/examples/plugins/focus-timer
```

끌 때는 설정의 「플러그인」이나 `handler plugin disable example.focus-timer` 를 쓴다. `link` 로 켠 것은 폴더의 파일을 고쳐 저장하면 0.5초쯤 뒤에 바뀐 것이 보인다.

| 예시 | 여기서 볼 것 | 단축키 | 되는 곳 |
|---|---|---|---|
| [블록 세상](plugins/block-world) | WebGL 과 소리를 쓰는 탭, 그 안에 그린 살아 있는 터미널 | `Ctrl+B`, `Shift+B` | macOS, Windows, Linux |
| [책상 배치](plugins/desk-layout) | 창 전체를 대신하는 배치 |  | macOS, Windows, Linux |
| [색 실험실](plugins/color-lab) | 메뉴의 화면, 고른 글의 메뉴, 클립보드 | `Ctrl+B`, `Shift+Y` | macOS, Windows, Linux |
| [발표](plugins/slides) | 앱을 다시 켜도 돌아오는 탭, `handler` 명령 |  | macOS, Windows, Linux |
| [픽셀 퀘스트](plugins/pixel-quest) | 모두 바꾸는 테마. 그림, 글꼴, 아이콘, 소리. CSS 는 없다 |  | macOS, Windows, Linux |
| [종이](plugins/paper) | 내 테마를 시작하기 좋은 밝은 테마 |  | macOS, Windows, Linux |
| [깊은 바다](plugins/deep-sea) | 짧은 테마, 움직이는 그림 |  | macOS, Windows, Linux |
| [저장하면 시험](plugins/test-on-save) | 데몬 코드, 이벤트, 대시보드의 덩이, 워크스페이스 밑의 한 줄 |  | macOS, Linux |
| [TODO 주석](plugins/todo-comments) | 사이드, 검색, Python 으로 쓴 메서드 | `Ctrl+B`, `M` | macOS, Linux. `python3` 과 `git` |
| [브랜치 정리](plugins/branch-sweeper) | 팝업, 탭 메뉴, 확인받기, 되돌리기 | `Ctrl+B`, `D` | macOS, Linux. `python3` 과 `git` |
| [집중 타이머](plugins/focus-timer) | 탭 줄의 글, 설정, 알림 | `Ctrl+B`, `T` | macOS, Windows, Linux |
| [스네이크](plugins/snake) | 팝업에서 도는 터미널 프로그램. 창 코드 없음 | `Ctrl+B`, `Shift+S` | macOS, Linux. `python3` |

블록 세상, 책상 배치, 테마 셋은 Handler 0.2.0 이상에서 된다.

## 블록 세상

`Ctrl+B` 를 누르고 `Shift+B` 를 눌러 연다. 화면을 누르면 둘러볼 수 있다. `W`, `A`, `S`, `D` 로 걷고 `Space` 로 뛰고 마우스나 화살표로 본다. 왼쪽 단추나 `F` 로 부수고, 오른쪽 단추나 `G` 로 놓는다. 블록은 `1`~`6` 으로 고른다. 터미널 앞에서 `E` 를 누르면 글자를 치고, `Esc` 로 돌아온다.

![블록 세상](images/ko/block-world.png)

## 책상 배치

쓰고 있는 칸이 책상 가운데에 놓이고, 그 워크스페이스의 다른 칸은 여덟 개까지 작게 줄어 둘레에 뜬 채로 계속 움직인다. 누르면 가운데로 온다. 위의 화살표로 다른 워크스페이스에 간다. 검색의 「기본 배치로 바꾸기」로 오간다.

![책상 배치](images/ko/desk-layout.png)

## 색 실험실

왼쪽 메뉴에서 연다. 색을 적거나 「아무 색이나」를 누른다. 한 단계를 누르면 그 색이, 「CSS로 복사」를 누르면 열 단계가 모두 복사된다. 터미널에서 `#0ea5a4` 같은 색을 골라 오른쪽 클릭하면 여기서 열린다.

![색 실험실](images/ko/color-lab.png)

## 발표

`handler slides talk.md` 를 치거나 새 탭 목록에서 「발표」를 고른다. 줄표 셋만 있는 줄에서 다음 장이 시작된다. `←` `→` 로 넘기고, `O` 로 모두 보고, `R` 로 파일을 다시 읽는다.

![발표](images/ko/slides.png)

## 픽셀 퀘스트

창을 옆에서 보는 도트 모험으로 바꾼다. 그림, 글자, 소리는 모두 이 테마를 위해 만들었고, 그리는 스크립트가 `draw` 에 있다.

![픽셀 퀘스트](images/ko/pixel-quest.png)

## 종이

따뜻한 종이에 잉크로 쓴 모양이다. 짧아서 베끼기 좋고, `extends = "example.paper"` 로 이어 만들어도 된다.

![종이](images/ko/paper.png)

## 깊은 바다

색과 물결의 움직임은 `theme.toml` 에, 물결 그림은 `waves.svg` 에 있다. 내 테마를 시작할 때 폴더째 베껴 쓴다.

![깊은 바다](images/ko/deep-sea.png)

## 저장하면 시험

프로젝트에서 터미널을 열고 검색에서 「저장하면 시험: 이 폴더 지켜보기」를 고른다. 결과는 메뉴 맨 아래, 워크스페이스 이름 밑, 대시보드에 나온다. 실패하기 시작하거나 다시 통과하면, 열린 창이 있을 때 알림이 온다. git 이 무시하는 파일은 바뀌어도 시험을 돌리지 않는다.

![저장하면 시험](images/ko/test-on-save.png)

## TODO 주석

지금 있는 저장소의 주석을 파일별로 500개까지 모은다. 누르면 그 줄이 열리고 검색에도 나온다. 찾을 낱말은 설정에서 바꾼다.

![TODO 주석](images/ko/todo-comments.png)

![검색에 나온 TODO 주석](images/ko/todo-comments-search.png)

## 브랜치 정리

기본 브랜치에 합쳐진 것은 미리 골라 둔다. 합쳐지지 않은 것을 지울 때는 먼저 묻는다. 방금 지운 것은 되살릴 수 있다.

![브랜치 정리](images/ko/branch-sweeper.png)

## 집중 타이머

탭 줄의 시간을 누르면 시작하고 멈춘다. 길이는 설정에서 정한다. 창이 여럿이어도 같은 타이머가 보인다.

![집중 타이머](images/ko/focus-timer.png)

## 스네이크

화살표나 `W`, `A`, `S`, `D` 로 움직인다. 최고 점수를 기억한다. 터미널 프로그램이라 ssh 로 들어가 쓰는 터미널 화면에서도 된다. 거기서는 `handler plugin action invoke example.snake.play` 로 연다.

![스네이크](images/ko/snake.png)

## 예시 확인하기

| 명령 | 하는 일 |
|---|---|
| `node examples/test.mjs` | 매니페스트, 글, 타입을 확인하고 메서드, 명령, 데몬 코드를 돌린다. [플러그인 가이드](../docs/plugin-guide.ko.md)의 코드도 꺼내 돌린다. 창은 열지 않는다 |
| `node examples/window.mjs [이름…] [--ko]` | 예시를 진짜 창에서 하나씩 쓰고 이 글의 그림을 찍는다 |
| `node examples/guide-window.mjs [이름…] [--ko]` | 가이드도 같은 식으로 한다. 「첫 플러그인」은 터미널에 그대로 친다 |

먼저 `npm run build` 를 한다. 설정 폴더를 따로 쓰므로 내가 쓰는 Handler 는 건드리지 않는다.

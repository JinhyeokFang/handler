import curses
import json
import os
import random

WIDTH, HEIGHT = 20, 15
TURNS = {curses.KEY_UP: (0, -1), curses.KEY_DOWN: (0, 1), curses.KEY_LEFT: (-1, 0), curses.KEY_RIGHT: (1, 0)}
TURNS |= {ord(key): TURNS[arrow] for key, arrow in zip("wsad", TURNS)}
WAIT = {"slow": 180, "normal": 120, "fast": 75}

root = os.environ["HANDLER_PLUGIN_ROOT"]
state = os.environ["HANDLER_PLUGIN_STATE_DIR"]
settings = json.loads(os.environ["HANDLER_PLUGIN_SETTINGS_JSON"])
best_file = os.path.join(state, "best.txt")


def read_texts():
    language = os.environ.get("HANDLER_LANGUAGE", "en")
    texts = {}
    for name in ("en", language):
        path = os.path.join(root, "locales", f"{name}.json")
        if os.path.exists(path):
            texts |= json.load(open(path, encoding="utf-8"))
    return texts


def read_best():
    return int(open(best_file).read()) if os.path.exists(best_file) else 0


def write_best(score):
    os.makedirs(state, exist_ok=True)
    with open(best_file, "w") as file:
        file.write(str(score))


def place_food(snake):
    return random.choice([(x, y) for x in range(WIDTH) for y in range(HEIGHT) if (x, y) not in snake])


def draw(screen, snake, food, top):
    screen.erase()
    screen.addstr(0, 1, top)
    screen.addstr(1, 0, "┌" + "─" * WIDTH * 2 + "┐", curses.A_DIM)
    for y in range(HEIGHT):
        screen.addstr(y + 2, 0, "│", curses.A_DIM)
        screen.addstr(y + 2, WIDTH * 2 + 1, "│", curses.A_DIM)
    screen.addstr(HEIGHT + 2, 0, "└" + "─" * WIDTH * 2 + "┘", curses.A_DIM)
    screen.addstr(food[1] + 2, food[0] * 2 + 1, "██", curses.color_pair(2))
    for at, (x, y) in enumerate(snake):
        screen.addstr(y + 2, x * 2 + 1, "██", curses.color_pair(1) | (curses.A_BOLD if at == 0 else 0))
    screen.refresh()


def play(screen, texts, best):
    snake = [(6, 7), (5, 7), (4, 7)]
    way = (1, 0)
    food = place_food(snake)
    screen.timeout(WAIT[settings["speed"]])
    while True:
        score = len(snake) - 3
        draw(screen, snake, food, f"{texts['score']} {score}   {texts['best']} {max(best, score)}")
        key = screen.getch()
        if key in (ord("q"), 27):
            return score, False
        turn = TURNS.get(key, way)
        if (turn[0] + way[0], turn[1] + way[1]) != (0, 0):
            way = turn
        head = (snake[0][0] + way[0], snake[0][1] + way[1])
        if head in snake[:-1] or not (0 <= head[0] < WIDTH and 0 <= head[1] < HEIGHT):
            return score, True
        snake.insert(0, head)
        if head == food:
            food = place_food(snake)
        else:
            snake.pop()


def main(screen):
    curses.curs_set(0)
    curses.use_default_colors()
    curses.init_pair(1, curses.COLOR_GREEN, -1)
    curses.init_pair(2, curses.COLOR_RED, -1)
    texts = read_texts()
    playing = True
    while playing:
        best = read_best()
        score, over = play(screen, texts, best)
        if score > best:
            write_best(score)
        if not over:
            return
        screen.addstr(HEIGHT + 3, 1, texts["over"])
        screen.timeout(-1)
        key = screen.getch()
        while key not in (ord("q"), 27, ord(" "), ord("\n")):
            key = screen.getch()
        playing = key not in (ord("q"), 27)


os.environ.setdefault("ESCDELAY", "25")
curses.wrapper(main)

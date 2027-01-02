const MINUTE = 60_000;

export function activate(api) {
  let shown = "";
  let remove = () => undefined;

  const lengthOf = (part) => Math.max(1, api.settings.get(part)) * MINUTE;
  const fresh = (part, running = false) => ({ part, length: lengthOf(part), left: lengthOf(part), endsAt: running ? Date.now() + lengthOf(part) : null });
  const read = () => JSON.parse(api.storage.get("timer") ?? "null") ?? fresh("focus");
  const leftOf = (timer) => (timer.endsAt ? Math.max(0, timer.endsAt - Date.now()) : timer.left);
  const other = (part) => (part === "focus" ? "break" : "focus");

  function write(timer) {
    api.storage.set("timer", JSON.stringify(timer));
    draw();
  }

  function toggle() {
    const timer = read();
    write(timer.endsAt ? { ...timer, left: leftOf(timer), endsAt: null } : { ...timer, endsAt: Date.now() + timer.left });
  }

  function draw() {
    const timer = read();
    const seconds = Math.ceil(leftOf(timer) / 1000);
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const text = `${timer.endsAt ? "●" : "○"} ${api.t(timer.part)} ${clock}`;
    if (text === shown) return;
    shown = text;
    const previous = remove;
    remove = api.setTabBarItem({ text, title: api.t(timer.endsAt ? "pause" : "start"), onClick: toggle });
    previous();
  }

  function tick() {
    const timer = read();
    if (timer.endsAt && leftOf(timer) === 0) {
      api.host.notify(api.t(`${timer.part}.over`), api.t(`${timer.part}.next`));
      write(fresh(other(timer.part), api.settings.get("continue")));
    } else draw();
  }

  api.registerAction("toggle", toggle);
  api.registerAction("skip", () => write(fresh(other(read().part), read().endsAt !== null)));
  api.registerAction("reset", () => write(fresh("focus")));
  api.settings.onChange(() => {
    const { part, length, endsAt } = read();
    if (!endsAt && length !== lengthOf(part)) write(fresh(part));
  });

  const clock = setInterval(tick, 500);
  api.onDispose(() => clearInterval(clock));
  draw();
}

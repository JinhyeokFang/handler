import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("e2e-terminal-images");
const { configDir, requestOnce: call } = env;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const until = async (act, ok, ms = 8000) => {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    got = await act();
    if (ok(got)) return got;
  }
  return got;
};
const image = (control, data) => `\x1b_G${control};${data.toString("base64")}\x1b\\`;
const solid = (width, height, color) => Buffer.concat(Array.from({ length: width * height }, () => Buffer.from(color)));

const withSharedMemory = process.platform === "linux" || !!process.env.TEST_SHARED_MEMORY;
writeFileSync(join(configDir, "config.toml"), `onboarding = false\n[terminal]\nshared_memory_images = ${withSharedMemory}\n`);
for (const name of [".zprofile", ".zshrc", ".profile"]) writeFileSync(join(env.home, name), "PS1='$ '\n", { flag: "a" });
try {
  const app = await env.launch();
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForSelector("#sidebar", { timeout: 20_000 });
  const pane = (await call("workspace.create", { label: "images", cwd: configDir, focus: true })).root_pane.pane_id;
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await sleep(1500);
  let turn = 0;
  const show = async (text) => {
    const file = join(configDir, `out-${++turn}.bin`);
    writeFileSync(file, text);
    await call("pane.send_input", { pane_id: pane, text: `clear; cat ${file}; echo; echo shown-${turn}`, keys: ["enter"] });
    await call("pane.wait_for_output", { pane_id: pane, source: "recent", match: { type: "regex", value: `^shown-${turn}` }, timeout_ms: 8000 });
  };
  const drawn = () =>
    page.locator(".terminal-images canvas").evaluateAll((all) =>
      all.map((canvas) => {
        const { width, height } = canvas;
        const pixel = width && height ? [...canvas.getContext("2d").getImageData(Math.floor(width / 2), Math.floor(height / 2), 1, 1).data] : null;
        return { width, height, pixel, shown: canvas.style.display !== "none" };
      }),
    );
  const awake = async () => {
    const started = Date.now();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
    return Date.now() - started;
  };

  await show(image("a=T,f=24,s=40,v=40,i=1,q=2", solid(40, 40, [255, 0, 0])));
  const red = await until(drawn, (all) => all.length === 1 && all[0].pixel?.[0] === 255);
  check("a picture sent plainly is drawn", red.length === 1 && red[0].width === 40 && red[0].pixel[1] === 0, JSON.stringify(red));
  await show(image("a=T,f=32,o=z,s=30,v=30,i=2,q=2", deflateSync(solid(30, 30, [0, 0, 255, 255]))));
  const blue = await until(drawn, (all) => all.some((one) => one.pixel?.[2] === 255 && one.width === 30));
  check("a compressed picture is drawn", blue.some((one) => one.width === 30 && one.pixel[2] === 255), JSON.stringify(blue));

  const huge = 4294967295;
  const small = solid(2, 2, [0, 255, 0]);
  await show(
    [
      image(`a=T,f=24,s=2,v=2,i=10,q=2,c=${huge},r=${huge},z=-1,C=1`, small),
      image(`a=T,f=24,s=2,v=2,i=11,q=2,c=-5,r=-5,x=-9,y=-9,w=-3,h=-3,X=-7,Y=-7,z=-2,C=1`, small),
      image(`a=T,f=24,s=2,v=2,i=12,q=2,x=${huge},y=${huge},w=${huge},h=${huge},X=${huge},Y=${huge},z=-3,C=1`, small),
      image(`a=T,f=24,s=2,v=2,i=13,q=2,r=${huge},U=1`, small),
    ].join(""),
  );
  await sleep(500);
  const slow = Math.max(await awake(), await awake());
  check("negative and very large positions don't stop the window", slow < 1000, `${slow}ms`);

  const bomb = deflateSync(Buffer.alloc(300 * 1024 * 1024));
  await show(Array.from({ length: 5 }, (_, index) => image(`a=T,f=24,o=z,s=2,v=2,i=${20 + index},q=2`, bomb)).join(""));
  await show(image("a=T,f=24,s=60000,v=60000,i=30,q=2", small) + image("a=T,f=24,o=z,s=10001,v=1,i=31,q=2", bomb) + image("a=T,f=100,i=32,q=2", Buffer.from("not a png")));
  const lag = await awake();
  check("a 300 MB picture in a small package and one of the wrong size aren't drawn", (await drawn()).every((one) => one.width !== 60000 && one.width !== 10001) && lag < 1000, `${lag}ms`);
  await show(image("a=T,f=24,s=20,v=20,i=40,q=2", solid(20, 20, [255, 255, 0])));
  const after = await until(drawn, (all) => all.some((one) => one.width === 20 && one.pixel?.[0] === 255 && one.pixel[1] === 255));
  check("the next picture is drawn as usual", after.some((one) => one.width === 20 && one.pixel[1] === 255), JSON.stringify(after));
  await show(image("a=T,f=24,s=1000,v=1000,c=4,r=2,i=41,q=2", solid(1000, 1000, [255, 0, 255])));
  const shrunk = await until(drawn, (all) => all.some((one) => one.pixel?.[0] === 255 && one.pixel[1] === 0 && one.pixel[2] === 255));
  check("a picture shown small is drawn only at that size", shrunk.some((one) => one.pixel?.[2] === 255 && one.width < 200 && one.height < 200) && shrunk.every((one) => one.width !== 1000), JSON.stringify(shrunk));
  await show(`\x1b_Ga=T,f=24,s=20,v=20,i=42,m=1;AAAA\x1b[0m`);
  await show(image("a=T,f=24,s=22,v=22,i=43,q=2", solid(22, 22, [0, 255, 255])));
  const next = await until(drawn, (all) => all.some((one) => one.width === 22 && one.pixel?.[1] === 255));
  check("a picture after a cut-off one is drawn", next.some((one) => one.width === 22 && one.pixel[2] === 255), JSON.stringify(next));
  mkdirSync(shotRoot, { recursive: true });
  await page.screenshot({ path: join(shotRoot, "terminal-images.png") });
  const RED = solid(24, 24, [255, 0, 0]);
  const LIME = solid(24, 24, [0, 255, 0]);
  const colorsFor = async (ms) => {
    const seen = new Set();
    for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) for (const one of await drawn()) if (one.width === 24) seen.add(one.pixel.slice(0, 3).join(","));
    return seen;
  };
  await show([image("a=T,f=24,s=24,v=24,i=40,q=2", RED), image("a=f,i=40,f=24,s=24,v=24,z=150,q=2", LIME), "\x1b_Ga=a,i=40,r=1,z=150,q=2\x1b\\", "\x1b_Ga=a,i=40,s=3,v=1,q=2\x1b\\"].join(""));
  const moving = await colorsFor(1500);
  check("an animation shows its frames in turn", moving.has("255,0,0") && moving.has("0,255,0"), [...moving].join(" "));
  await page.reload();
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await until(drawn, (all) => all.some((one) => one.width === 24));
  const again = await colorsFor(1500);
  check("it keeps moving after the window reopens", again.has("255,0,0") && again.has("0,255,0"), [...again].join(" "));
  await show([image("a=T,f=24,s=24,v=24,i=41,q=2", RED), image("a=f,i=41,f=24,s=24,v=24,q=2", LIME), "\x1b_Ga=a,i=41,c=2,q=2\x1b\\"].join(""));
  const stopped = await until(() => colorsFor(300), (seen) => seen.size === 1 && seen.has("0,255,0"));
  check("a stopped animation shows only the chosen frame", stopped.size === 1 && stopped.has("0,255,0"), [...stopped].join(" "));

  const shared = withSharedMemory && spawnSync("python3", ["-I", "-c", "import _posixshmem, mmap, os, sys\nfile = _posixshmem.shm_open('/handler-e2e', os.O_CREAT | os.O_RDWR, 0o600)\nos.ftruncate(file, 28 * 28 * 3)\nmmap.mmap(file, 28 * 28 * 3)[:] = bytes([0, 0, 255]) * (28 * 28)"]);
  if (shared && shared.status === 0) {
    await show(image("a=T,t=s,f=24,s=28,v=28,i=42,q=2", Buffer.from("/handler-e2e")));
    const fromMemory = await until(drawn, (all) => all.some((one) => one.width === 28 && one.pixel?.[2] === 255));
    check("a picture sent through shared memory is drawn", fromMemory.some((one) => one.width === 28 && one.pixel[2] === 255), JSON.stringify(fromMemory));
  }
  check("no errors in the window", errors.length === 0, errors.join(" | "));
} finally {
  await env.stop();
}
process.exit(failed > 0 ? 1 : 0);

import { tr } from "@handler/shared/i18n";
import { themeFiles } from "./plugin-theme.js";

export const PLUGIN_KINDS = ["screen", "theme", "game", "command", "wrap"] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];
export type PluginFiles = Record<string, string | Uint8Array>;

const head = (id: string, about: string) => `id = "${id}"
name = "${id}"
version = "0.1.0"
description = ${JSON.stringify(about)}
platforms = ["macos", "linux", "windows"]
`;

const wrapFiles = (id: string): PluginFiles => ({
  "handler-plugin.toml": `${head(id, tr("plugins.kind_wrap"))}
[app]
script = "app.js"
style = "style.css"
`,
  "app.js": `export function activate(api) {
  const { h } = api.ui;

  api.registerPart("sidebar.team", {
    place: "wrap",
    create({ props, original }) {
      const mark = h("span", { class: "my-mark" });
      const element = h("div", { class: "my-team" }, mark, original);
      const update = ({ status, active }) => {
        mark.textContent = status === "working" ? "▶" : "■";
        element.classList.toggle("active", active);
      };
      update(props);
      return { element, update };
    },
  });

  api.registerPart("chat.input", {
    place: "before",
    create({ props }) {
      const element = h("div", { class: "my-words" });
      const words = ${JSON.stringify([tr("plugins.sample_word_go_on"), tr("plugins.sample_word_short")])};
      for (const word of words) element.append(h("button", { class: "my-word", type: "button", onclick: () => props.send(word) }, word));
      return { element };
    },
  });
}
`,
  "style.css": `.my-team {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 8px;
}

.my-team > .part-slot > * {
  flex: 1;
  min-width: 0;
}

.my-mark {
  color: var(--hd-accent);
  font-size: 10px;
}

.my-words {
  display: flex;
  gap: 6px;
  margin: 0 max(20px, calc((100% - 884px) / 2));
  padding: 4px 0;
}

.my-word {
  padding: 2px 10px;
  border: 1px solid var(--hd-separator);
  border-radius: 999px;
  background: none;
}
`,
});

const commandFiles = (id: string): PluginFiles => ({
  "handler-plugin.toml": `${head(id, tr("plugins.kind_command"))}
[app]
script = "app.js"

[daemon]
script = "daemon.js"

[[actions]]
id = "count"
title = ${JSON.stringify(tr("plugins.sample_count"))}

[[commands]]
name = "${id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40) || "sample"}"
script = "command.js"
help = ${JSON.stringify(tr("plugins.sample_count"))}
`,
  "app.js": `export function activate(api) {
  api.registerAction("count", async () => {
    const { panes, times } = await api.request("${id}.count").then(({ result }) => result);
    api.ui.toast(\`${tr("plugins.sample_counted", { panes: "${panes}", times: "${times}" })}\`);
  });
}
`,
  "daemon.js": `export function activate(api) {
  api.registerMethod("${id}.count", () => {
    const times = (api.storage.get("times") ?? 0) + 1;
    api.storage.set("times", times);
    return { panes: api.panes().length, times };
  });
}
`,
  "command.js": `export async function run(args, cli) {
  const { result } = await cli.request("${id}.count");
  cli.out(JSON.stringify(result));
  return 0;
}
`,
  "package.json": `{ "type": "module" }
`,
});

const gameFiles = (id: string): PluginFiles => ({
  "handler-plugin.toml": `${head(id, tr("plugins.kind_game"))}
[app]
script = "app.js"
style = "style.css"

[[panes]]
id = "game"
title = "${id}"
placement = "tab"

[[actions]]
id = "play"
title = ${JSON.stringify(tr("plugins.sample_play"))}
`,
  "app.js": `import { createScene } from "./scene.js";

export function activate(api) {
  api.registerView("game", ({ saved }) => {
    const canvas = api.ui.h("canvas", { class: "my-game", tabindex: "0" });
    const scene = createScene(canvas, saved);
    const held = new Set();
    let frame = 0;
    let before = 0;

    const draw = (now) => {
      scene.step(Math.min(0.05, (now - before) / 1000), held);
      before = now;
      frame = requestAnimationFrame(draw);
    };

    canvas.addEventListener("keyup", (event) => held.delete(event.code));
    canvas.addEventListener("blur", () => held.clear());

    return {
      element: canvas,
      focus: () => canvas.focus(),
      handleKey(event) {
        if (!event.code.startsWith("Arrow")) return false;
        held.add(event.code);
        return true;
      },
      shown(visible) {
        cancelAnimationFrame(frame);
        before = performance.now();
        if (visible) frame = requestAnimationFrame(draw);
      },
      save: () => scene.save(),
      dispose: () => cancelAnimationFrame(frame),
    };
  }, { tab: { title: "${id}", icon: "bolt" } });

  api.registerAction("play", () => api.ui.openTab("game"));
}
`,
  "scene.js": `const VERTEX = \`#version 300 es
in vec3 place;
uniform vec2 turn;
uniform float wide;
out vec3 tint;
void main() {
  vec3 p = place;
  p.xz = mat2(cos(turn.x), -sin(turn.x), sin(turn.x), cos(turn.x)) * p.xz;
  p.yz = mat2(cos(turn.y), -sin(turn.y), sin(turn.y), cos(turn.y)) * p.yz;
  tint = place + 0.5;
  gl_Position = vec4(p.x / wide, p.y, p.z * 0.1, 1.5 + p.z);
}\`;

const FRAGMENT = \`#version 300 es
precision mediump float;
in vec3 tint;
out vec4 color;
void main() {
  color = vec4(tint, 1.0);
}\`;

const CORNERS = [0, 1, 2, 2, 1, 3, 4, 6, 5, 5, 6, 7, 0, 2, 4, 4, 2, 6, 1, 5, 3, 3, 5, 7, 0, 4, 1, 1, 4, 5, 2, 3, 6, 6, 3, 7];

function program(gl) {
  const made = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  return made;
}

export function createScene(canvas, saved) {
  const gl = canvas.getContext("webgl2");
  const shaders = program(gl);
  const points = CORNERS.flatMap((corner) => [(corner & 1) - 0.5, ((corner >> 1) & 1) - 0.5, (corner >> 2) - 0.5]);
  const turn = saved?.turn ?? [0.6, 0.4];

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
  const place = gl.getAttribLocation(shaders, "place");
  gl.enableVertexAttribArray(place);
  gl.vertexAttribPointer(place, 3, gl.FLOAT, false, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.useProgram(shaders);

  return {
    step(seconds, held) {
      turn[0] += seconds * (0.4 + (held.has("ArrowRight") ? 3 : 0) - (held.has("ArrowLeft") ? 3 : 0));
      turn[1] += seconds * ((held.has("ArrowUp") ? 3 : 0) - (held.has("ArrowDown") ? 3 : 0));
      const width = Math.round(canvas.clientWidth * devicePixelRatio);
      const height = Math.round(canvas.clientHeight * devicePixelRatio);
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      gl.viewport(0, 0, width, height);
      gl.clearColor(0.08, 0.08, 0.1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform2f(gl.getUniformLocation(shaders, "turn"), turn[0], turn[1]);
      gl.uniform1f(gl.getUniformLocation(shaders, "wide"), width / Math.max(1, height));
      gl.drawArrays(gl.TRIANGLES, 0, CORNERS.length);
    },
    save: () => ({ turn }),
  };
}
`,
  "style.css": `.my-game {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
}
`,
});

export function kindFiles(kind: Exclude<PluginKind, "screen">, id: string): PluginFiles {
  return { theme: themeFiles, game: gameFiles, command: commandFiles, wrap: wrapFiles }[kind](id);
}

import { drawTile, LAYERS } from "./art.js";
import { viewMatrix } from "./math.js";
import { buildMesh } from "./mesh.js";
import { CHUNK, SIZE } from "./world.js";

const FAR = 90;
const SKY = [0.56, 0.74, 0.9];

const BLOCK_VERTEX = `#version 300 es
layout(location = 0) in vec3 place;
layout(location = 1) in vec3 spot;
layout(location = 2) in float light;
uniform mat4 view;
uniform vec3 eye;
out vec3 tile;
out float bright;
out float away;
void main() {
  tile = spot;
  bright = light;
  away = length(place - eye);
  gl_Position = view * vec4(place, 1.0);
}`;

const BLOCK_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec3 tile;
in float bright;
in float away;
uniform sampler2DArray tiles;
uniform vec3 sky;
out vec4 color;
void main() {
  vec3 base = texture(tiles, vec3(tile.xy, floor(tile.z + 0.5))).rgb * bright;
  color = vec4(mix(base, sky, smoothstep(${(FAR * 0.5).toFixed(1)}, ${FAR.toFixed(1)}, away)), 1.0);
}`;

const FLAT_VERTEX = `#version 300 es
layout(location = 0) in vec3 place;
layout(location = 1) in vec2 spot;
uniform mat4 view;
out vec2 at;
void main() {
  at = spot;
  gl_Position = view * vec4(place, 1.0);
}`;

const FLAT_FRAGMENT = `#version 300 es
precision mediump float;
in vec2 at;
uniform sampler2D picture;
uniform vec4 paint;
out vec4 color;
void main() {
  color = paint.a > 0.0 ? paint : vec4(texture(picture, at).rgb, 1.0);
}`;

function build(gl, vertex, fragment) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return { program, at: (name) => gl.getUniformLocation(program, name) };
}

function shape(gl, sizes) {
  const array = gl.createVertexArray();
  const points = gl.createBuffer();
  const order = gl.createBuffer();
  const stride = sizes.reduce((sum, size) => sum + size, 0) * 4;
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order);
  sizes.reduce((offset, size, index) => {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride, offset * 4);
    return offset + size;
  }, 0);
  gl.bindVertexArray(null);
  return {
    count: 0,
    fill(mesh) {
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, points);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.points, gl.STATIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.order, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.count = mesh.order.length;
    },
    draw(mode = gl.TRIANGLES) {
      if (this.count === 0) return;
      gl.bindVertexArray(array);
      gl.drawElements(mode, this.count, gl.UNSIGNED_INT, 0);
    },
  };
}

function tileTexture(gl) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 5, gl.RGBA8, 16, 16, LAYERS.length);
  LAYERS.forEach((name, layer) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, 16, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, drawTile(name)));
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

export function createRenderer(canvas, world) {
  const gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "high-performance" });
  if (!gl) return null;
  const blocks = build(gl, BLOCK_VERTEX, BLOCK_FRAGMENT);
  const flat = build(gl, FLAT_VERTEX, FLAT_FRAGMENT);
  const tiles = tileTexture(gl);
  const picture = gl.createTexture();
  const quad = shape(gl, [3, 2]);
  const outline = shape(gl, [3, 2]);
  const chunks = new Map();
  const stale = new Set();
  const across = SIZE.x / CHUNK;
  let screen = null;

  gl.bindTexture(gl.TEXTURE_2D, picture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  for (let index = 0; index < across * (SIZE.z / CHUNK); index += 1) stale.add(index);

  function rebuild(most) {
    for (const index of [...stale].slice(0, most)) {
      stale.delete(index);
      const chunk = chunks.get(index) ?? shape(gl, [3, 3, 1]);
      chunks.set(index, chunk);
      chunk.fill(buildMesh(world, index % across, Math.floor(index / across)));
    }
  }
  rebuild(Infinity);

  return {
    changed(x, z) {
      for (const [cx, cz] of [[x, z], [x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]) if (cx >= 0 && cz >= 0 && cx < SIZE.x && cz < SIZE.z) stale.add(Math.floor(cx / CHUNK) + across * Math.floor(cz / CHUNK));
    },
    setScreen(box, source) {
      const size = `${source.width} ${source.height}`;
      if (screen !== size) {
        screen = size;
        const { left, right, bottom, top, z } = box;
        quad.fill({ points: new Float32Array([left, bottom, z, 0, 1, right, bottom, z, 1, 1, right, top, z, 1, 0, left, top, z, 0, 0]), order: new Uint32Array([0, 1, 2, 0, 2, 3]) });
      }
      gl.bindTexture(gl.TEXTURE_2D, picture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    },
    clearScreen() {
      screen = null;
      quad.count = 0;
    },
    draw(eye, { yaw, pitch }, target) {
      rebuild(2);
      const width = Math.round(canvas.clientWidth * devicePixelRatio);
      const height = Math.round(canvas.clientHeight * devicePixelRatio);
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      if (width === 0 || height === 0) return;
      const view = viewMatrix(eye, yaw, pitch, width / height, FAR * 1.5);
      gl.viewport(0, 0, width, height);
      gl.clearColor(...SKY, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(blocks.program);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tiles);
      gl.uniformMatrix4fv(blocks.at("view"), false, view);
      gl.uniform3fv(blocks.at("eye"), eye);
      gl.uniform3fv(blocks.at("sky"), SKY);
      for (const chunk of chunks.values()) chunk.draw();
      gl.useProgram(flat.program);
      gl.uniformMatrix4fv(flat.at("view"), false, view);
      gl.uniform4f(flat.at("paint"), 0, 0, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, picture);
      quad.draw();
      if (!target) return;
      const points = [];
      for (let corner = 0; corner < 8; corner += 1) points.push(...target.map((value, axis) => value + ((corner >> axis) & 1 ? 1.003 : -0.003)), 0, 0);
      outline.fill({ points: new Float32Array(points), order: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7]) });
      gl.uniform4f(flat.at("paint"), 0.05, 0.05, 0.08, 1);
      outline.draw(gl.LINES);
    },
    dispose: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}

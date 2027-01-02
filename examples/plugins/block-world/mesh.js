import { layerOf } from "./art.js";
import { AIR, CHUNK, SIZE } from "./world.js";

const FACES = [
  { face: "up", normal: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1], from: [0, 1, 1], light: 1 },
  { face: "down", normal: [0, -1, 0], right: [1, 0, 0], up: [0, 0, 1], from: [0, 0, 0], light: 0.5 },
  { face: "south", normal: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], from: [0, 0, 1], light: 0.86 },
  { face: "north", normal: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0], from: [1, 0, 0], light: 0.74 },
  { face: "east", normal: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0], from: [1, 0, 1], light: 0.8 },
  { face: "west", normal: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0], from: [0, 0, 0], light: 0.66 },
];
const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
const NUMBERS = 7;

function corner(world, x, y, z, { normal, right, up }, spot) {
  const step = (a, b) => [0, 1, 2].map((axis) => [x, y, z][axis] + normal[axis] + right[axis] * a + up[axis] * b);
  const [a, b] = spot.map((value) => value * 2 - 1);
  const solid = (place) => (world.get(...place) === AIR ? 0 : 1);
  const [one, two] = [solid(step(a, 0)), solid(step(0, b))];
  return 1 - 0.17 * (one && two ? 3 : one + two + solid(step(a, b)));
}

export function buildMesh(world, chunkX, chunkZ) {
  const points = [];
  const order = [];
  for (let y = 0; y < SIZE.y; y += 1) {
    for (let z = chunkZ * CHUNK; z < (chunkZ + 1) * CHUNK; z += 1) {
      for (let x = chunkX * CHUNK; x < (chunkX + 1) * CHUNK; x += 1) {
        const id = world.get(x, y, z);
        if (id === AIR) continue;
        for (const side of FACES) {
          const [nx, ny, nz] = side.normal;
          if (world.get(x + nx, y + ny, z + nz) !== AIR) continue;
          const first = points.length / NUMBERS;
          const layer = layerOf(id, side.face);
          const lights = CORNERS.map((spot) => corner(world, x, y, z, side, spot));
          CORNERS.forEach(([u, v], index) => {
            const place = [x, y, z].map((value, axis) => value + side.from[axis] + side.right[axis] * u + side.up[axis] * v);
            points.push(...place, u, 1 - v, layer, lights[index] * side.light);
          });
          order.push(...(lights[0] + lights[2] >= lights[1] + lights[3] ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 1, 3, 0]).map((index) => first + index));
        }
      }
    }
  }
  return { points: new Float32Array(points), order: new Uint32Array(order) };
}

export const SIZE = { x: 96, y: 40, z: 96 };
export const CHUNK = 16;
export const AIR = 0;
export const BLOCKS = ["air", "grass", "dirt", "stone", "log", "leaves", "planks", "brick", "frame"];
export const HOTBAR = ["dirt", "stone", "planks", "log", "leaves", "brick"];
export const SCREEN = { x: 44, y: 0, z: 40, width: 9, height: 7 };

const idOf = Object.fromEntries(BLOCKS.map((name, id) => [name, id]));
const inside = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < SIZE.x && y < SIZE.y && z < SIZE.z;
const at = (x, y, z) => x + SIZE.x * (z + SIZE.z * y);

function noise(seed) {
  const spot = (x, z) => {
    const value = Math.sin(x * 127.1 + z * 311.7 + seed * 74.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const soft = (t) => t * t * (3 - 2 * t);
  return (x, z) => {
    const [left, top] = [Math.floor(x), Math.floor(z)];
    const [u, v] = [soft(x - left), soft(z - top)];
    const upper = spot(left, top) * (1 - u) + spot(left + 1, top) * u;
    const lower = spot(left, top + 1) * (1 - u) + spot(left + 1, top + 1) * u;
    return upper * (1 - v) + lower * v;
  };
}

export function createWorld(saved) {
  const seed = saved?.seed ?? Math.floor(Math.random() * 10_000);
  const edits = new Map(saved?.edits ?? []);
  const fresh = new Map();
  const watchers = new Set();
  const cells = new Uint8Array(SIZE.x * SIZE.y * SIZE.z);
  const hills = noise(seed);
  const heightAt = (x, z) => {
    const plain = Math.min(1, Math.max(0, Math.hypot(x - 48, z - 48) - 12) / 14);
    return Math.floor(12 + plain * (hills(x / 18, z / 18) * 11 + hills(x / 7, z / 7) * 3 - 4));
  };
  const put = (x, y, z, id) => inside(x, y, z) && (cells[at(x, y, z)] = id);

  function tree(x, z) {
    const ground = heightAt(x, z);
    const tall = 4 + Math.floor(hills(x * 3.1, z * 2.7) * 3);
    for (let y = tall - 2; y <= tall + 1; y += 1) {
      const reach = y > tall - 1 ? 1 : 2;
      for (let dx = -reach; dx <= reach; dx += 1) for (let dz = -reach; dz <= reach; dz += 1) if (Math.abs(dx) + Math.abs(dz) < reach * 2) put(x + dx, ground + y, z + dz, idOf.leaves);
    }
    for (let y = 1; y < tall; y += 1) put(x, ground + y, z, idOf.log);
  }

  for (let x = 0; x < SIZE.x; x += 1) {
    for (let z = 0; z < SIZE.z; z += 1) {
      const top = heightAt(x, z);
      for (let y = 0; y <= top; y += 1) cells[at(x, y, z)] = y === top ? idOf.grass : y > top - 3 ? idOf.dirt : idOf.stone;
    }
  }
  for (let x = 4; x < SIZE.x - 4; x += 5) for (let z = 4; z < SIZE.z - 4; z += 5) if (Math.hypot(x - 48, z - 48) > 15 && hills(x * 1.7, z * 1.3) > 0.68) tree(x, z);

  const base = heightAt(48, 48) + 1;
  for (let x = 0; x < SCREEN.width; x += 1) for (let y = 0; y < SCREEN.height; y += 1) put(SCREEN.x + x, base + y, SCREEN.z, idOf.frame);
  for (const [index, id] of edits) cells[index] = id;

  return {
    seed,
    base,
    get: (x, y, z) => (inside(x, y, z) ? cells[at(x, y, z)] : y < 0 ? idOf.stone : AIR),
    fixed: (x, y, z) => y <= 0 || !inside(x, y, z) || cells[at(x, y, z)] === idOf.frame,
    set(x, y, z, id) {
      if (!inside(x, y, z)) return;
      cells[at(x, y, z)] = id;
      edits.set(at(x, y, z), id);
      fresh.set(at(x, y, z), id);
      for (const run of watchers) run(x, z);
    },
    onChange(run) {
      watchers.add(run);
      return () => watchers.delete(run);
    },
    unsaved: () => fresh.size > 0,
    save(before) {
      const kept = before?.seed === seed ? before.edits : [...edits];
      const all = new Map([...kept, ...fresh]);
      fresh.clear();
      return { seed, edits: [...all] };
    },
  };
}

export function blockId(name) {
  return idOf[name];
}

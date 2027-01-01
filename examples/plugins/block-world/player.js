import { AIR } from "./world.js";

const WIDE = 0.3;
const TALL = 1.8;
const EYES = 1.62;
const WALK = 4.6;
const JUMP = 8.2;
const FALL = 24;
const REACH = 6;
const STEP = 1 / 120;

export function createPlayer(world, saved) {
  const place = saved?.place ?? [48.5, world.base + 0.01, 49.5];
  const speed = [0, 0, 0];
  const look = { yaw: saved?.yaw ?? 0, pitch: saved?.pitch ?? 0.05 };
  let grounded = false;

  const touches = ([x, y, z]) => {
    for (let bx = Math.floor(x - WIDE); bx <= Math.floor(x + WIDE); bx += 1)
      for (let by = Math.floor(y); by <= Math.floor(y + TALL); by += 1)
        for (let bz = Math.floor(z - WIDE); bz <= Math.floor(z + WIDE); bz += 1) if (world.get(bx, by, bz) !== AIR) return true;
    return false;
  };

  function move(axis, distance) {
    place[axis] += distance;
    if (!touches(place)) return false;
    place[axis] -= distance;
    speed[axis] = 0;
    return true;
  }

  function tick(held) {
    const ahead = Number(held.has("KeyW")) - Number(held.has("KeyS"));
    const aside = Number(held.has("KeyD")) - Number(held.has("KeyA"));
    const length = Math.hypot(ahead, aside) || 1;
    const [sin, cos] = [Math.sin(look.yaw), Math.cos(look.yaw)];
    speed[0] = ((-sin * ahead + cos * aside) / length) * WALK;
    speed[2] = ((-cos * ahead - sin * aside) / length) * WALK;
    if (held.has("Space") && grounded) speed[1] = JUMP;
    speed[1] = Math.max(-40, speed[1] - FALL * STEP);
    move(0, speed[0] * STEP);
    move(2, speed[2] * STEP);
    const falling = speed[1] < 0;
    grounded = move(1, speed[1] * STEP) && falling;
    if (place[1] < -10) place.splice(0, 3, 48.5, world.base + 6, 49.5);
  }

  let owed = 0;
  return {
    look,
    place,
    get grounded() {
      return grounded;
    },
    eyes: () => [place[0], place[1] + EYES, place[2]],
    step(seconds, held) {
      owed += seconds;
      for (; owed >= STEP; owed -= STEP) tick(held);
    },
    covers: (x, y, z) => x + 1 > place[0] - WIDE && x < place[0] + WIDE && z + 1 > place[2] - WIDE && z < place[2] + WIDE && y + 1 > place[1] && y < place[1] + TALL,
    save: () => ({ place: [...place], ...look }),
  };
}

export function aim(world, from, toward) {
  const cell = from.map(Math.floor);
  const step = toward.map(Math.sign);
  const each = toward.map((value) => (value === 0 ? Infinity : Math.abs(1 / value)));
  const next = toward.map((value, axis) => (value === 0 ? Infinity : (value > 0 ? cell[axis] + 1 - from[axis] : from[axis] - cell[axis]) * each[axis]));
  let before = [...cell];
  for (let gone = 0; gone <= REACH; ) {
    if (world.get(...cell) !== AIR) return { cell, before, distance: gone };
    before = [...cell];
    const axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : next[1] < next[2] ? 1 : 2;
    gone = next[axis];
    next[axis] += each[axis];
    cell[axis] += step[axis];
  }
  return null;
}

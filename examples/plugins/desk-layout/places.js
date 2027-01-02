const TOP = 52;
const EDGE = 22;
const MOST = 8;

export function pick(panes, middle) {
  return panes.filter((pane) => pane.pane_id !== middle).slice(0, MOST);
}

export function arrange(width, height, count) {
  const wide = Math.round(width * (count > 0 ? 0.62 : 0.9));
  const tall = height - TOP - EDGE;
  const middle = { left: Math.round((width - wide) / 2), top: TOP, width: wide, height: tall };
  const room = middle.left - EDGE * 2;
  const rows = Math.ceil(count / 2);
  const space = tall / Math.max(1, rows);
  const scale = Math.min(room / wide, (space - EDGE) / tall);
  const around = Array.from({ length: count }, (_, index) => {
    const right = index % 2 === 1;
    const row = Math.floor(index / 2);
    const left = (right ? width - middle.left + EDGE : EDGE) + (room - wide * scale) / 2;
    const top = TOP + space * (row + 0.5) - (tall * scale) / 2;
    return { x: left - middle.left, y: top - middle.top, scale, tilt: (right ? 1 : -1) * (row % 2 === 0 ? 1.6 : -1.1) };
  });
  return { middle, around };
}

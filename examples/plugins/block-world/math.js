export function viewMatrix([x, y, z], yaw, pitch, wide, far) {
  const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  const right = [cy, 0, -sy];
  const up = [sy * sp, cp, cy * sp];
  const back = [sy * cp, -sp, cy * cp];
  const near = 0.05;
  const tall = 1 / Math.tan((72 * Math.PI) / 360);
  const depth = (far + near) / (near - far);
  const shift = (2 * far * near) / (near - far);
  const move = [right, up, back].map((axis) => -(axis[0] * x + axis[1] * y + axis[2] * z));
  const column = (i) => [(right[i] * tall) / wide, up[i] * tall, back[i] * depth, -back[i]];
  return new Float32Array([...column(0), ...column(1), ...column(2), (move[0] * tall) / wide, move[1] * tall, move[2] * depth + shift, -move[2]]);
}

export function lookingAt(yaw, pitch) {
  return [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
}

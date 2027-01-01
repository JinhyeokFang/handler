const RATE = 22_050;
const NOTE = { C5: 523.25, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5, D5: 587.33, B5: 987.77 };

function wave(notes, { duty = 0.25, loud = 0.35 } = {}) {
  const samples = [];
  for (const [name, seconds, slide = 0] of notes) {
    const count = Math.round(RATE * seconds);
    let phase = 0;
    for (let i = 0; i < count; i += 1) {
      const part = i / count;
      const pitch = name ? NOTE[name] * (1 + slide * part) : 0;
      phase = (phase + pitch / RATE) % 1;
      const fade = Math.min(1, i / 60) * (1 - part) ** 1.4;
      samples.push(name ? (phase < duty ? 1 : -1) * loud * fade : 0);
    }
  }
  const body = Buffer.alloc(samples.length * 2);
  samples.forEach((value, at) => body.writeInt16LE(Math.round(value * 32_767), at * 2));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + body.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(body.length, 40);
  return Buffer.concat([head, body]);
}

export const sounds = () => ({
  send: wave([["C5", 0.05, 0.3], ["G5", 0.09, 0.2]], { duty: 0.5, loud: 0.25 }),
  done: wave([["C5", 0.08], ["E5", 0.08], ["G5", 0.08], ["C6", 0.14], ["G5", 0.07], ["C6", 0.3]]),
  request: wave([["A5", 0.1], ["E6", 0.16], [null, 0.06], ["A5", 0.1], ["E6", 0.26]], { duty: 0.125 }),
});

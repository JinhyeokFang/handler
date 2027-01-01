const HEAD_CHARS = 64 * 1024;

export interface PictureSize {
  width: number;
  height: number;
}

function jpegSize(head: Buffer): PictureSize | null {
  let at = 2;
  while (at + 9 <= head.length && head[at] === 0xff) {
    const marker = head[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: head.readUInt16BE(at + 7), height: head.readUInt16BE(at + 5) };
    at += 2 + head.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(head: Buffer): PictureSize | null {
  const kind = head.toString("latin1", 12, 16);
  if (kind === "VP8X") return { width: head.readUIntLE(24, 3) + 1, height: head.readUIntLE(27, 3) + 1 };
  if (kind === "VP8 ") return { width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff };
  if (kind !== "VP8L") return null;
  const bits = head.readUInt32LE(21);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

export function pictureSize(data: string): PictureSize | null {
  const head = Buffer.from(data.slice(0, HEAD_CHARS), "base64");
  if (head.length < 30) return null;
  let size: PictureSize | null = null;
  if (head.readUInt32BE(0) === 0x89504e47) size = { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  else if (head.toString("latin1", 0, 4) === "GIF8") size = { width: head.readUInt16LE(6), height: head.readUInt16LE(8) };
  else if (head.readUInt16BE(0) === 0xffd8) size = jpegSize(head);
  else if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") size = webpSize(head);
  return size && size.width > 0 && size.height > 0 ? size : null;
}

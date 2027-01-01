const MONO = ["SFMono", "Menlo", "CascadiaMono", "Consolas", "DejaVuSansMono", "NotoSansMono"];
const NAMES: Record<string, string[]> = { SFMono: ["SF Mono"], CascadiaMono: ["Cascadia Mono"], DejaVuSansMono: ["DejaVu Sans Mono"], NotoSansMono: ["Noto Sans Mono"] };

export const MONO_FAMILY = `m${[...crypto.getRandomValues(new Uint8Array(8))].map((each) => each.toString(36)).join("")}`;

const installed = (bold: boolean) =>
  MONO.flatMap((name) => {
    const plain = NAMES[name] ?? [name];
    return bold ? [`${name}-Bold`, ...plain.map((each) => `${each} Bold`)] : [`${name}-Regular`, `${plain[0]} Regular`, ...plain];
  })
    .map((name) => `local("${name}")`)
    .join(", ");

export async function loadApprovalFonts(): Promise<void> {
  const faces = [new FontFace(MONO_FAMILY, installed(false), { weight: "400" }), new FontFace(MONO_FAMILY, installed(true), { weight: "600 700" })];
  const loaded = await Promise.allSettled(faces.map((face) => face.load()));
  for (const each of loaded) if (each.status === "fulfilled") document.fonts.add(each.value);
}

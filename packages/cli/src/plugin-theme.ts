import { tr } from "@handler/shared/i18n";

const STARS = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
  <g fill="#ffffff">
    <circle cx="22" cy="34" r="1.2" opacity="0.5"/>
    <circle cx="88" cy="18" r="0.8" opacity="0.35"/>
    <circle cx="151" cy="62" r="1.5" opacity="0.45"/>
    <circle cx="205" cy="29" r="0.9" opacity="0.3"/>
    <circle cx="58" cy="104" r="1" opacity="0.3"/>
    <circle cx="118" cy="141" r="0.8" opacity="0.5"/>
    <circle cx="190" cy="128" r="1.1" opacity="0.35"/>
    <circle cx="31" cy="182" r="1.4" opacity="0.4"/>
    <circle cx="97" cy="214" r="0.9" opacity="0.3"/>
    <circle cx="168" cy="201" r="1.2" opacity="0.5"/>
    <circle cx="224" cy="186" r="0.8" opacity="0.4"/>
  </g>
</svg>
`;

export function themeFiles(id: string): Record<string, string | Uint8Array> {
  return {
    "handler-plugin.toml": `id = "${id}"
name = "${id}"
version = "0.1.0"
description = ${JSON.stringify(tr("plugins.kind_theme"))}
platforms = ["macos", "linux", "windows"]

[config.theme]
use = ["${id}"]
`,
    "theme.toml": `# ${tr("plugins.theme_save")}
base = "dark"

[colors]
background = "#151a2b"
sidebar = "#10142280"
panel = "#1f2640"
text = "#eef1fb"
accent = "#ffb454"
on_accent = "#1c1408"

[fonts]
# text = "Georgia"
size = 1.0

[shape]
round = 1.4

[backgrounds]
window = { image = "stars.svg", color = "#151a2b", size = 240 }

[parts.bubble_me]
fill = "#34406e"
text = "#ffffff"

[parts.button]
fill = "#2b3457"
hover_fill = "#37426c"

[terminal]
background = "#111526"
text = "#eef1fb"

[motion]
appear = "slide"
`,
    "stars.svg": STARS,
  };
}

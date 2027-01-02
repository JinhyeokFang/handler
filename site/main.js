const VERSION = "0.1.0";
const RELEASE = `https://github.com/jinhyeokfang/handler/releases/download/v${VERSION}/Handler-${VERSION}-`;
const SHOTS = {
  handler: { name: "todo-comments", ko: "기본 모습의 Handler", en: "Handler with its default look" },
  pixel: { name: "pixel-quest", ko: "「픽셀 퀘스트」 테마를 입힌 Handler", en: "Handler with the Pixel quest theme" },
  paper: { name: "paper", ko: "「종이」 테마를 입힌 Handler", en: "Handler with the Paper theme" },
  sea: { name: "deep-sea", ko: "「깊은 바다」 테마를 입힌 Handler", en: "Handler with the Deep sea theme" },
};
const MOCK = { ko: "칸과 플러그인을 넣고 빼며 바꿔 보는 Handler 창 모형", en: "A model of the Handler window that changes as you add and remove panes and plugins" };
const BAR = { handler: "#ffc23d", pixel: "#6b4226", paper: "#f7f3e9", sea: "#0a1e2b" };
const TITLES = { ko: document.title, en: "Handler: a terminal you put together yourself" };
const GET = { mac: ["macOS용 내려받기", "Download for macOS"], windows: ["Windows용 내려받기", "Download for Windows"], linux: ["Linux용 내려받기", "Download for Linux"] };

const root = document.documentElement;
const shot = document.querySelector("#shot");
const mock = document.querySelector("#mock");
const get = document.querySelector("#get");
const texts = [...document.querySelectorAll("[data-en]")].map((node) => ({ node, ko: node.innerHTML, en: node.dataset.en }));
const links = [...document.querySelectorAll("[data-en-href]")].map((node) => ({ node, ko: node.href, en: node.dataset.enHref }));
const images = [...document.querySelectorAll("[data-shot]")].map((node) => ({ node, ko: node.alt, en: node.dataset.enAlt }));
const agent = navigator.userAgent;
const os = /iPhone|iPad|Android/.test(agent) ? null : /Mac/.test(agent) ? "mac" : /Windows/.test(agent) ? "windows" : /Linux/.test(agent) ? "linux" : null;

const saved = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key, value) => { try { localStorage.setItem(key, value); } catch {} };

let lang = saved("lang") ?? (navigator.language.startsWith("ko") ? "ko" : "en");
let theme = "handler";

function showShot() {
  shot.src = `img/${SHOTS[theme].name}-${lang}.webp`;
  shot.alt = SHOTS[theme][lang];
}

function showLang() {
  root.lang = lang;
  document.title = TITLES[lang];
  for (const each of texts) each.node.innerHTML = each[lang];
  for (const each of links) each.node.href = each[lang];
  for (const each of images) {
    each.node.src = `img/${each.node.dataset.shot}-${lang}.webp`;
    each.node.alt = each[lang];
  }
  if (os) get.textContent = GET[os][lang === "ko" ? 0 : 1];
  const button = document.querySelector("#lang");
  button.textContent = lang === "ko" ? "English" : "한국어";
  button.lang = lang === "ko" ? "en" : "ko";
  mock.setAttribute("aria-label", MOCK[lang]);
  showShot();
}

function showTheme(next) {
  theme = next;
  root.dataset.theme = next;
  document.querySelector("meta[name=theme-color]").content = BAR[next];
  showShot();
}

async function changeTheme(input) {
  const ready = new Image();
  ready.src = `img/${SHOTS[input.value].name}-${lang}.webp`;
  await Promise.all([ready.decode().catch(() => {}), input.value === "pixel" ? document.fonts.load('16px "Quest Dots"', "가A").catch(() => {}) : null]);
  if (!input.checked) return;
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return showTheme(input.value);
  const box = input.parentElement.getBoundingClientRect();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const change = document.startViewTransition(() => showTheme(input.value));
  await change.ready.catch(() => {});
  root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] }, { duration: 650, easing: "cubic-bezier(.3,0,.2,1)", pseudoElement: "::view-transition-new(root)" });
}

for (const link of document.querySelectorAll("[data-file]")) link.href = RELEASE + link.dataset.file;
if (os) for (const row of document.querySelectorAll(`[data-os="${os}"]`)) row.classList.add("mine");
for (const input of document.querySelectorAll("[name=theme]")) {
  input.checked = input.value === theme;
  input.addEventListener("change", () => changeTheme(input));
}
const adds = [...document.querySelectorAll("[name=add]")];
let left = 25 * 60;
for (const input of adds) {
  input.checked = input.defaultChecked;
  input.addEventListener("change", () => {
    mock.dataset.on = adds.filter((each) => each.checked).map((each) => each.value).join(" ");
    if (input.value === "timer") left = 25 * 60;
  });
}
setInterval(() => {
  if (!mock.dataset.on.includes("timer")) return;
  left = left > 0 ? left - 1 : 25 * 60;
  document.querySelector("#clock").textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
}, 1000);
document.querySelector("#lang").addEventListener("click", () => {
  lang = lang === "ko" ? "en" : "ko";
  save("lang", lang);
  showLang();
});
showLang();

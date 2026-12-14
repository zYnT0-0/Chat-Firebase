// Utilidades de interface (sem dependências)
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  const add = (c) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c.nodeType ? c : String(c));
  };
  kids.forEach(add);
  return el;
}

/* ---------- Ícones ---------- */
const ICONS = {
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
  hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M10.7 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.5M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1Z"/>',
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9Z"/>',
  down: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1.2a1.8 1.8 0 0 0 1.4-3c-.6-.7-.1-1.8.9-1.8H18a3 3 0 0 0 3-3c0-5-4-10.2-9-10.2Z"/><circle cx="7.5" cy="10" r="1"/><circle cx="10" cy="6.5" r="1"/><circle cx="15" cy="7.5" r="1"/><circle cx="17" cy="12" r="1"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M12 17v5M9 3h6l-1 7 3 3H7l3-3Z"/>',
  poll: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
  flag: '<path d="M4 22V4M4 4h13l-2.5 4L17 12H4"/>',
  atSign: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  forward: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a4 4 0 0 0-4 4v7"/>',
  paperclip: '<path d="m21.4 11.1-8.5 8.5a5 5 0 0 1-7.1-7.1l9.2-9.2a3.3 3.3 0 0 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l8.5-8.5"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  bellOff: '<path d="M8.7 3A6 6 0 0 1 18 8c0 2.6.4 4.5.9 5.8M17 17H3s3-2 3-9c0-.7.1-1.3.3-1.9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0M2 2l20 20"/>',
  play: '<path d="m7 4 13 8-13 8Z"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.9 3.9A2 2 0 0 0 8.2 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>',
};
export function iconEl(name) {
  const t = document.createElement("template");
  t.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  return t.content.firstChild;
}
export function hydrateIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((el) => {
    if (el.dataset.done) return;
    el.dataset.done = "1";
    el.prepend(iconEl(el.dataset.icon));
  });
}

/* ---------- Tema e cores personalizadas ---------- */
let customThemeColors = null;
const SAFE_HEX = /^#[0-9a-fA-F]{6}$/;
function safeColor(value, fallback) { return typeof value === "string" && SAFE_HEX.test(value) ? value : fallback; }
function contrastInk(hex) {
  const n = parseInt(hex.slice(1), 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
  });
  return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2] > .179 ? "#171821" : "#ffffff";
}
export function applyThemeColors(colors) {
  customThemeColors = colors && typeof colors === "object" ? colors : null;
  const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  const defaults = { dark: { primary: "#5865f2", secondary: "#4752c4" }, light: { primary: "#5865f2", secondary: "#4752c4" } };
  const selected = (customThemeColors && customThemeColors[theme]) || {};
  const primary = safeColor(selected.primary, defaults[theme].primary);
  const secondary = safeColor(selected.secondary, defaults[theme].secondary);
  const root = document.documentElement;
  root.style.setProperty("--accent", primary);
  root.style.setProperty("--accent-2", secondary);
  root.style.setProperty("--own", `linear-gradient(135deg, ${primary} 0%, ${secondary} 100%)`);
  root.style.setProperty("--accent-ink", contrastInk(primary));
}
export function toggleTheme() {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  applyThemeColors(customThemeColors);
  syncBarColor();
  try { localStorage.setItem("chat_theme", next); } catch (e) { /* ignora */ }
}
// cor da barra do sistema acompanha o tema (evita faixa de outra cor no topo do app instalado)
export function syncBarColor() {
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() || "#2b2d31";
}
document.addEventListener("DOMContentLoaded", syncBarColor);
export function themeFab() {
  document.body.append(h("button", { class: "btn icon ghost theme-fab", type: "button", "aria-label": "Alternar tema", onclick: toggleTheme }, iconEl("sun")));
}

/* ---------- Avatar ---------- */
export function hue(name) { let x = 0; for (const c of String(name)) x = (x * 31 + c.charCodeAt(0)) % 360; return x; }
const PHOTO_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
export function avatar(name, { size = "", online, photo } = {}) {
  const hh = hue(name || "?");
  const ok = typeof photo === "string" && PHOTO_RE.test(photo);
  const el = h("div", { class: ("avatar " + size).trim(), style: `background:linear-gradient(135deg,hsl(${hh} 65% 52%),hsl(${(hh + 40) % 360} 65% 42%))` }, ok ? null : (name || "?")[0]);
  if (ok) el.append(h("img", { src: photo, alt: "" }));
  if (online !== undefined) el.append(h("span", { class: "dot" + (online === true ? " on" : typeof online === "string" && online ? " " + online : "") }));
  return el;
}

// recorta no centro e reduz para um JPEG quadrado pequeno (data URL)
export function resizeImage(file, size = 128) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error("Escolha um arquivo de imagem."));
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const s = Math.min(img.width, img.height), c = document.createElement("canvas");
      c.width = c.height = size;
      c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      let q = 0.85, d = c.toDataURL("image/jpeg", q);
      while (d.length > 28000 && q > 0.3) { q -= 0.1; d = c.toDataURL("image/jpeg", q); }
      resolve(d);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Imagem inválida.")); };
    img.src = url;
  });
}

/* ---------- Toast e confirmação ---------- */
export function toast(text, type = "info", ms = 4200, onClick = null) {
  let box = document.querySelector(".toasts");
  if (!box) { box = h("div", { class: "toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
  const toastIcon = type === "ok" ? "check" : type === "err" ? "alert" : type === "mention" ? "atSign" : "info";
  const t = h("div", { class: "toast " + type + (onClick ? " clickable" : "") }, h("span", { class: "toast-ic" }, iconEl(toastIcon)), h("div", { class: "t" }, text));
  if (onClick) t.addEventListener("click", () => { t.remove(); onClick(); });
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

export function confirmDialog({ title, text = "", ok = "Confirmar", danger = false }) {
  return new Promise((resolve) => {
    const onKey = (e) => { if (e.key === "Escape") close(false); };
    const close = (v) => { ov.remove(); document.removeEventListener("keydown", onKey); resolve(v); };
    const okBtn = h("button", { class: "btn " + (danger ? "danger solid" : "primary"), type: "button", onclick: () => close(true) }, ok);
    const ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) close(false); } },
      h("div", { class: "modal", role: "dialog", "aria-modal": "true" },
        h("h3", null, title), h("p", null, text),
        h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: () => close(false) }, "Cancelar"), okBtn)));
    document.addEventListener("keydown", onKey);
    document.body.append(ov);
    okBtn.focus();
  });
}

/* ---------- Datas ---------- */
const num = (ts) => (typeof ts === "number" ? ts : Date.now());
export const timeHM = (ts) => new Date(num(ts)).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
export const dayKey = (ts) => new Date(num(ts)).toDateString();
export function dayLabel(ts) {
  const d = new Date(num(ts)), n = new Date();
  if (d.toDateString() === n.toDateString()) return "Hoje";
  const y = new Date(); y.setDate(n.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Ontem";
  return d.toLocaleDateString("pt-BR");
}
export const dateTime = (ts) => (ts ? new Date(ts).toLocaleString("pt-BR") : "—");

/* ---------- Markdown seguro ---------- */
let purifyReady = false;
export function renderMarkdown(text) {
  const t = String(text || "");
  if (window.marked && window.DOMPurify) {
    try {
      if (!purifyReady) {
        purifyReady = true;
        DOMPurify.addHook("afterSanitizeAttributes", (n) => {
          if (n.tagName === "A") { n.setAttribute("target", "_blank"); n.setAttribute("rel", "noopener noreferrer nofollow"); }
        });
      }
      const html = window.marked.parse(t, { breaks: true, gfm: true });
      return DOMPurify.sanitize(html, { FORBID_TAGS: ["img", "style", "form", "input", "iframe", "svg"], FORBID_ATTR: ["style"] })
        .replace(/>\n+(?=<)/g, ">").replace(/<br>\n/g, "<br>").trim();
    } catch (e) { console.error(e); }
  }
  return esc(t).replace(/\n/g, "<br>");
}

/* ---------- Botão voltar (Android/navegador) fecha modais e o menu lateral ---------- */
let backGuard = false, pendingPops = 0;
export function installBackNavigation() {
  const overlays = () => document.querySelectorAll(".overlay");
  const drawer = () => { const app = document.getElementById("app"); return app && app.classList.contains("drawer") ? app : null; };
  const needsGuard = () => overlays().length > 0 || !!drawer() || !!document.querySelector(".reaction-picker");
  const closeOverlay = (ov) => {
    ov.click(); // fecha pelo fundo, como o usuário faria
    if (!document.body.contains(ov)) return;
    const btn = ov.querySelector('.modal button[aria-label="Fechar"], .sheet button[aria-label="Fechar"]');
    if (btn) btn.click();
    else if (document.body.contains(ov)) ov.remove();
  };
  const sync = () => {
    if (needsGuard()) {
      if (!backGuard) { backGuard = true; try { history.pushState({ chatBackGuard: 1 }, ""); } catch (e) { /* ignora */ } }
    } else if (backGuard) {
      backGuard = false;
      pendingPops += 1;
      try { history.back(); } catch (e) { pendingPops = Math.max(0, pendingPops - 1); }
    }
  };
  let scheduled = false;
  const scheduleSync = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; sync(); });
  };
  const obs = new MutationObserver(scheduleSync);
  obs.observe(document.body, { childList: true, subtree: true });
  const app = document.getElementById("app");
  if (app) new MutationObserver(scheduleSync).observe(app, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("popstate", () => {
    if (pendingPops > 0) { pendingPops -= 1; return; }
    backGuard = false;
    const d = drawer();
    if (d) { d.classList.remove("drawer"); setTimeout(sync, 0); return; }
    const picker = document.querySelector(".reaction-picker");
    if (picker) { picker.remove(); setTimeout(sync, 0); return; }
    const list = overlays();
    const last = list[list.length - 1];
    if (last) closeOverlay(last);
    setTimeout(sync, 0);
  });
  sync();
}

/* ---------- PWA: registra o service worker (necessário para instalar o app) ---------- */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("sw", e)); });
}
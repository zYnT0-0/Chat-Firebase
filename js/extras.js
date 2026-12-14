// Extras: limite de envio no chat global, busca de mensagens (Ctrl+K) e atalhos de teclado.
import { db, ref, onValue } from "./firebase.js";
import { h, iconEl, toast, timeHM, dayLabel } from "./ui.js";

const $ = (id) => document.getElementById(id);
const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const SHORTCUTS = [
  ["Ctrl + K ou Ctrl + F", "Buscar nas mensagens da conversa aberta"],
  ["Ctrl + /", "Abrir as configurações do app"],
  ["Alt + ↑ / Alt + ↓", "Conversa anterior / próxima"],
  ["Alt + B", "Buscar usuários"],
  ["Alt + V", "Gravar / parar mensagem de voz"],
  ["Alt + E", "Abrir os emojis"],
  ["Alt + M", "Silenciar a conversa aberta"],
  ["Alt + S", "Mudar seu status"],
  ["Alt + N", "Notificações"],
  ["Alt + T", "Alternar tema claro/escuro"],
  ["Enter / Shift + Enter", "Enviar / quebrar linha"],
  ["Esc", "Fechar janelas e cancelar resposta"],
];

function overlay(content, cls = "") {
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); if (ov._onClose) ov._onClose(); };
  const ov = h("div", { class: "overlay " + cls, onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal " + cls, role: "dialog", "aria-modal": "true" }, content));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
  return { ov, close };
}

/* ---------- Busca de mensagens (Ctrl+K) ---------- */
function openSearch(ctx) {
  if ($("msgSearch")) return $("msgSearch").querySelector("input").focus();
  const { S } = ctx;
  const input = h("input", { class: "input", placeholder: "Buscar nas mensagens desta conversa...", autocomplete: "off", "aria-label": "Buscar mensagens" });
  const list = h("div", { class: "ms-list" });
  const foot = h("div", { class: "ms-foot" });
  const box = overlay(h("div", { id: "msgSearch" }, input, list, foot), "ms-modal");
  let results = [], idx = 0, lastLen = -1, timer = null;
  const go = (m) => { box.close(); ctx.jumpTo(m.id); };
  const draw = () => {
    const q = norm(input.value.trim());
    const all = S.msgs || [];
    lastLen = all.length;
    results = q ? all.filter((m) => norm(m.text).includes(q) || norm(m.username).includes(q)).slice(-50).reverse() : [];
    idx = Math.min(idx, Math.max(0, results.length - 1));
    list.replaceChildren(...results.map((m, i) => {
      const t = String(m.text || ""), n = norm(t), at = n.length === t.length ? n.indexOf(q) : -1;
      const snippet = at < 0 ? [t.slice(0, 140)] : [t.slice(Math.max(0, at - 30), at), h("mark", null, t.slice(at, at + q.length)), t.slice(at + q.length, at + 120)];
      return h("button", { type: "button", class: "ms-row" + (i === idx ? " on" : ""), onclick: () => go(m) },
        h("div", { class: "ms-head" }, h("b", null, m.username || "?"), h("small", null, `${dayLabel(m.timestamp)} ${timeHM(m.timestamp)}`)),
        h("div", { class: "ms-txt" }, ...snippet));
    }));
    if (q && !results.length) list.append(h("div", { class: "empty" }, "Nada encontrado nas mensagens carregadas."));
    foot.replaceChildren(
      h("span", null, `${all.length} mensagens carregadas`),
      h("button", { class: "btn sm", type: "button", onclick: () => ctx.loadMore() }, "Carregar anteriores"));
  };
  input.addEventListener("input", () => { idx = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (results.length) idx = (idx + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      draw(); const on = list.querySelector(".on"); if (on) on.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && results[idx]) { e.preventDefault(); go(results[idx]); }
  });
  timer = setInterval(() => { if ((S.msgs ? S.msgs.length : 0) !== lastLen) draw(); }, 500);
  box.ov._onClose = () => clearInterval(timer);
  draw(); input.focus();
}

/* ---------- Configurações do app (atalhos e notificações) ---------- */
function openSettings(ctx, tab = "atalhos") {
  const body = h("div");
  const tabs = h("div", { class: "tabs" });
  const box = overlay(h("div", null, h("h3", null, "Configurações do app"), tabs, body, h("div", { class: "btns", style: "margin-top:16px" }, h("button", { class: "btn", type: "button", onclick: () => box.close() }, "Fechar"))), "settings-modal");
  const draw = () => {
    tabs.replaceChildren(
      h("button", { class: tab === "atalhos" ? "on" : "", type: "button", onclick: () => { tab = "atalhos"; draw(); } }, "Atalhos"),
      h("button", { class: tab === "notif" ? "on" : "", type: "button", onclick: () => { tab = "notif"; draw(); } }, "Notificações"),
      h("button", { class: tab === "visual" ? "on" : "", type: "button", onclick: () => { tab = "visual"; draw(); } }, "Aparência"));
    if (tab === "atalhos") body.replaceChildren(h("div", { class: "kbd-list" }, SHORTCUTS.map(([k, d]) => h("div", { class: "kbd-row" }, h("span", null, d), h("span", { class: "kbd-keys" }, k)))));
    else if (tab === "visual") body.replaceChildren(h("p", null, "Cores principal e secundária dos temas claro e escuro."), h("button", { class: "btn primary", type: "button", onclick: () => { box.close(); ctx.openAppearanceDialog(); } }, "Personalizar cores"), h("p", null, "Fundo do chat, balões e tamanho da letra."), h("button", { class: "btn primary", type: "button", onclick: () => { box.close(); ctx.openChatStyleDialog(); } }, "Fundo e balões"));
    else body.replaceChildren(h("p", null, "Avisos de mensagens novas e silenciar conversas."), h("button", { class: "btn primary", type: "button", onclick: () => { box.close(); ctx.openNotifyDialog(); } }, "Gerenciar notificações"));
  };
  draw();
}

/* ---------- Atalhos ---------- */
function conversations(S) {
  const list = [{ type: "global", id: "global", title: "Chat global" }];
  Object.values(S.groups).sort((a, b) => (a.name || "").localeCompare(b.name || "")).forEach((g) => list.push({ type: "group", id: g.id, title: g.name, photo: g.photo }));
  const on = (u) => !!(S.status[u] && S.status[u].state === "online");
  Object.keys(S.friends).sort((a, b) => (on(b) - on(a)) || (S.names[a] || "").localeCompare(S.names[b] || ""))
    .forEach((uid) => list.push({ type: "dm", id: [S.uid, uid].sort().join("_"), uid, title: S.names[uid] || "usuário" }));
  return list;
}

function bindShortcuts(ctx) {
  const { S } = ctx;
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && (e.code === "KeyK" || e.code === "KeyF")) { e.preventDefault(); return openSearch(ctx); }
    if (mod && !e.altKey && !e.shiftKey && e.code === "Slash") { e.preventDefault(); return openSettings(ctx); }
    if (!e.altKey || mod || e.shiftKey || document.querySelector(".overlay")) return;
    const click = (id) => { const b = $(id); if (b && !b.disabled) b.click(); };
    switch (e.code) {
      case "ArrowUp": case "ArrowDown": {
        e.preventDefault();
        const list = conversations(S);
        const cur = list.findIndex((r) => r.type === S.room.type && r.id === S.room.id);
        const next = list[(cur + (e.code === "ArrowDown" ? 1 : -1) + list.length) % list.length];
        if (next) ctx.openRoom(next);
        break;
      }
      case "KeyB": e.preventDefault(); $("search").focus(); break;
      case "KeyV": e.preventDefault(); click("voiceBtn"); break;
      case "KeyE": e.preventDefault(); click("emojiBtn"); break;
      case "KeyM": e.preventDefault(); click("muteBtn"); break;
      case "KeyS": e.preventDefault(); click("statusBtn"); break;
      case "KeyN": e.preventDefault(); click("notifyBtn"); break;
      case "KeyT": e.preventDefault(); click("themeBtn"); break;
    }
  });
}

/* ---------- Limite de envio / chat global fechado (config feita pelo admin) ---------- */
function bindGlobalLimits(ctx) {
  const { S } = ctx;
  S.cfg = { slowMode: 0, locked: false };
  S.globalLast = null;
  onValue(ref(db, "config/global"), (snap) => {
    const v = snap.val() || {};
    S.cfg = { slowMode: Number(v.slowMode) || 0, locked: v.locked === true };
    ctx.renderComposer(); ctx.slowTick();
  }, () => {});
  onValue(ref(db, `globalLast/${S.uid}`), (snap) => { S.globalLast = snap.val(); ctx.slowTick(); }, () => {});
}

export function initExtras(ctx) {
  bindGlobalLimits(ctx);
  bindShortcuts(ctx);
  $("msgSearchBtn").addEventListener("click", () => openSearch(ctx));
  const btn = h("button", { id: "settingsBtn", type: "button", onclick: () => { $("menuPop").hidden = true; openSettings(ctx); } }, iconEl("settings"), "Configurações");
  $("appearanceBtn").before(btn);
}
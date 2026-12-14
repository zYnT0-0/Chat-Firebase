import {
  db, ref, set, push, update, remove, get, onValue, query, limitToLast,
  onDisconnect, serverTimestamp, loadSession, guardSession, logout, orderByKey, startAfter
} from "./firebase.js";
import {
  h, hue, hydrateIcons, iconEl, avatar, toast, confirmDialog, toggleTheme,
  timeHM, dayKey, dayLabel, renderMarkdown, resizeImage, applyThemeColors
} from "./ui.js";
import { initExtras } from "./extras.js";

const $ = (id) => document.getElementById(id);
hydrateIcons();

// convite por link: guarda o código (sobrevive ao login) e limpa a URL
try {
  const j = new URLSearchParams(location.search).get("join");
  if (/^[a-z0-9]{12}$/.test(j || "")) { localStorage.setItem("chat_join", j); history.replaceState(null, "", location.pathname); }
} catch (e) { /* ignora */ }

const { user, profile } = await loadSession();

const S = {
  uid: user.uid,
  name: profile.username,
  isAdmin: false,
  muted: !!profile.isBlocked || (Number(profile.mutedUntil) || 0) > Date.now(),
  blockedFlag: !!profile.isBlocked,
  mutedUntil: Number(profile.mutedUntil) || 0,
  restr: profile.restrictions || {},
  hidden: {},          // uid -> true (perfil escondido pelo admin)
  wordRe: null, wordReG: null,
  connected: false,
  byName: {},          // username -> uid
  names: {},           // uid -> username
  status: {},          // uid -> {state, last_changed}
  friends: {},         // uid -> true
  requests: {},        // fromUid -> {from, at}
  sent: new Set(),     // pedidos enviados nesta sessão
  reply: null,         // mensagem sendo respondida
  blocks: {},          // uid -> true (quem eu bloqueei)
  mutes: {},           // chave da conversa -> true (até reativar) ou timestamp de fim
  groups: {},          // groupId -> metadados dos grupos dos quais participo
  userGroupIds: {},     // groupId -> true
  groupUnsubs: {},     // listeners de metadados de grupos
  appearance: { dark: { primary: "#5865f2", secondary: "#4752c4" }, light: { primary: "#5865f2", secondary: "#4752c4" } },
  room: { type: "global", id: "global", title: "Chat global" },
  limit: 60,
  msgs: null,          // null = carregando
  error: false,
  editing: null,
  stick: true,         // rolar até o fim no próximo render
  anchor: false,       // manter posição (carregar mais antigas)
  lastId: null,
  unsubMsgs: null,
  unsubTyping: null,
  groupLast: null,     // meu último envio no grupo aberto (modo lento)
  offset: 0,           // diferença entre relógio local e servidor
  unsubLast: null,
};

S.mode = "online"; S.idle = false; S.lastActive = Date.now();
try { const m = localStorage.getItem("chat_mode_" + user.uid); if (["online", "away", "dnd", "invisible"].includes(m)) S.mode = m; } catch (e) { /* ignora */ }
S.ignored = {};
const isHidden = (u) => !!(S.blocks[u] || S.ignored[u]);
const MODES = {
  online: ["Online", "Todos veem que você está online"],
  away: ["Ausente", "Aparece com a bolinha amarela"],
  dnd: ["Não perturbe", "Sem avisos de mensagens novas"],
  invisible: ["Invisível", "Os outros veem você offline"],
};
const effMode = () => (S.mode === "online" && S.idle ? "away" : S.mode);
// "" = offline/invisível; "on" | "away" | "dnd" = bolinha
function dotOf(uid) {
  if (uid === S.uid) { if (!S.connected) return ""; const m = effMode(); return m === "invisible" ? "" : m === "online" ? "on" : m; }
  const st = S.status[uid];
  if (!st || st.state !== "online") return "";
  return st.mode === "invisible" ? "" : st.mode === "away" || st.mode === "dnd" ? st.mode : "on";
}
const isOnline = (uid) => dotOf(uid) !== "";
function presenceText(uid) {
  const d = dotOf(uid);
  if (d === "on") return "Online";
  if (d === "away") return "Ausente";
  if (d === "dnd") return "Não perturbe";
  return uid === S.uid && S.connected ? "Invisível" : "Offline";
}
const msgBase = () => S.room.type === "global" ? "messages" : S.room.type === "group" ? `groupMessages/${S.room.id}` : `privateMessages/${S.room.id}/messages`;
const typingBase = () => S.room.type === "global" ? "typing/global" : S.room.type === "group" ? `groupTyping/${S.room.id}` : `privateMessages/${S.room.id}/typing`;
const isGroupMember = (groupId, uid = S.uid) => !!(S.groups[groupId] && S.groups[groupId].members && S.groups[groupId].members[uid]);
const isGroupAdmin = (groupId, uid = S.uid) => !!(S.groups[groupId] && S.groups[groupId].admins && S.groups[groupId].admins[uid]);
const roomIdFor = (a, b) => [a, b].sort().join("_");

/* histórico de ações dos admins do grupo (gravado junto com a própria ação) */
function addLog(updates, groupId, action, extra = {}) {
  const id = push(ref(db, `groupLogs/${groupId}`)).key;
  updates[`groupLogs/${groupId}/${id}`] = { by: S.uid, byName: S.name, action, at: serverTimestamp(), ...extra };
}
const LOG_TEXT = {
  rename: (l) => `alterou o nome do grupo (${l.detail || ""})`,
  photo: () => "alterou a imagem do grupo",
  add_member: (l) => `adicionou ${l.targetName || "alguém"} ao grupo`,
  remove_member: (l) => `removeu ${l.targetName || "alguém"} do grupo`,
  promote: (l) => `promoveu ${l.targetName || "alguém"} a administrador`,
  demote: (l) => `removeu ${l.targetName || "alguém"} dos administradores`,
  slowmode: (l) => `alterou o modo lento: ${l.detail || ""}`,
  transfer: (l) => `passou a posse do grupo para ${l.targetName || "alguém"}`,
  invite: (l) => `criou um link de convite (${l.detail || ""})`,
  invite_off: () => "desativou o link de convite",
  delete_message: (l) => `apagou uma mensagem de ${l.targetName || "alguém"}: "${l.detail || ""}"`,
};
const SLOW_OPTIONS = [[0, "Desligado"], [5, "5 segundos"], [10, "10 segundos"], [30, "30 segundos"], [60, "1 minuto"], [300, "5 minutos"], [900, "15 minutos"], [3600, "1 hora"]];
const slowLabel = (sec) => (SLOW_OPTIONS.find(([v]) => v === sec) || [0, sec + "s"])[1].toLowerCase();

/* =====================  Não lidas (estilo Discord)  ===================== */
// Guarda só a última mensagem lida de cada conversa neste navegador (grátis, sem escrita no banco).
const UN = {}; // chave da conversa -> { room, count, last, off }
const roomKey = (r) => (r.type === "global" ? "global" : r.type === "group" ? "g:" + r.id : "d:" + r.id);
const roomPath = (r) => (r.type === "global" ? "messages" : r.type === "group" ? `groupMessages/${r.id}` : `privateMessages/${r.id}/messages`);
const readStoreKey = (k) => `chat_read_${S.uid}_${k}`;
function getRead(k) { try { return localStorage.getItem(readStoreKey(k)); } catch (e) { return null; } }
function setRead(k, id) { try { localStorage.setItem(readStoreKey(k), id); } catch (e) { /* ignora */ } }
const previewOf = (m) => `${m.username || "?"}: ${m.audioData ? "🎙️ Mensagem de voz" : m.poll ? "📊 " + String(m.text || "").slice(0, 60) : String(m.text || "").replace(/\s+/g, " ").trim().slice(0, 80)}`;

function startUnread(u) {
  if (u.off) { u.off(); u.off = null; }
  const k = roomKey(u.room), base = roomPath(u.room), lastRead = getRead(k);
  const q = lastRead
    ? query(ref(db, base), orderByKey(), startAfter(lastRead), limitToLast(100))
    : query(ref(db, base), limitToLast(1));
  u.off = onValue(q, (snap) => {
    const arr = [];
    snap.forEach((c) => { arr.push({ id: c.key, ...c.val() }); });
    if (!lastRead) { // primeira vez neste navegador: tudo que já existe conta como lido
      setRead(k, arr.length ? arr[arr.length - 1].id : "-");
      return startUnread(u);
    }
    const prevMax = u.maxId;
    if (arr.length) u.maxId = arr[arr.length - 1].id;
    if (prevMax !== undefined) {
      const fresh = arr.filter((m) => m.id > prevMax && m.userId !== S.uid && !isHidden(m.userId));
      if (fresh.length) notifyIncoming(k, u.room, fresh);
    }
    const before = u.count + "|" + u.last;
    if (roomKey(S.room) === k) { u.count = 0; u.last = null; }
    else {
      const inc = arr.filter((m) => m.userId !== S.uid && !isHidden(m.userId));
      u.count = inc.length;
      u.last = inc.length ? previewOf(inc[inc.length - 1]) : null;
    }
    if (before !== u.count + "|" + u.last) renderSide();
  }, () => { u.count = 0; u.last = null; });
}
function restartUnread(k) { const u = UN[k]; if (u) { u.count = 0; u.last = null; startUnread(u); } }
function syncUnread() {
  const want = new Map([["global", { type: "global", id: "global" }]]);
  for (const id of Object.keys(S.groups)) want.set("g:" + id, { type: "group", id });
  for (const uid of Object.keys(S.friends)) { const id = roomIdFor(S.uid, uid); want.set("d:" + id, { type: "dm", id }); }
  for (const [k, r] of want) if (!UN[k]) { UN[k] = { room: r, count: 0, last: null, off: null }; startUnread(UN[k]); }
  for (const k of Object.keys(UN)) if (!want.has(k)) { if (UN[k].off) UN[k].off(); delete UN[k]; }
}
function markRead() {
  if (document.visibilityState !== "visible" || !S.msgs || !S.msgs.length) return;
  const k = roomKey(S.room);
  setRead(k, S.msgs[S.msgs.length - 1].id);
  const u = UN[k];
  if (u && (u.count || u.last)) { u.count = 0; u.last = null; renderSide(); }
}
function unreadView(key, fallback) {
  const u = UN[key];
  if (u && u.count > 0) return { desc: u.last, badge: h("span", { class: "badge", "aria-label": u.count + " mensagens não lidas" }, u.count > 99 ? "99+" : String(u.count)) };
  return { desc: fallback, badge: null };
}

/* =====================  Silenciar e notificações  ===================== */
// Silenciar = a bolinha de não lidas continua, mas sem toast e sem aviso do sistema.
// Fica salvo na conta (settings/UID/mutes), então vale em todos os seus aparelhos.
const MUTE_OPTIONS = [["1 hora", 3600e3], ["8 horas", 8 * 3600e3], ["1 semana", 7 * 86400e3], ["Até eu reativar", true]];
const isMutedKey = (k) => { const v = S.mutes[k]; return v === true || (typeof v === "number" && v > Date.now()); };
const muteIcon = (k) => (isMutedKey(k) ? h("span", { class: "mute-ind", title: "Silenciada" }, iconEl("bellOff")) : null);
async function setMute(k, value) {
  const r = ref(db, `settings/${S.uid}/mutes/${k}`);
  try { if (value == null) await remove(r); else await set(r, value); return true; }
  catch (e) { console.error(e); toast("Não foi possível salvar. Publique as regras novas do banco.", "err"); return false; }
}
function roomFromKey(k) {
  if (k === "global") return { type: "global", id: "global", title: "Chat global" };
  if (k.startsWith("g:")) { const g = S.groups[k.slice(2)]; return g ? { type: "group", id: g.id, title: g.name, photo: g.photo } : null; }
  if (k.startsWith("d:")) {
    const id = k.slice(2), uid = id.split("_").find((x) => x !== S.uid);
    return uid ? { type: "dm", id, uid, title: S.names[uid] || "Conversa" } : null;
  }
  return null;
}
function roomTitleFor(room) {
  if (room.type === "global") return "Chat global";
  if (room.type === "group") return (S.groups[room.id] && S.groups[room.id].name) || "Grupo";
  const uid = String(room.id).split("_").find((x) => x !== S.uid);
  return S.names[uid] || "Conversa";
}
let pendingOpen = null;
function openByKey(k) {
  const room = roomFromKey(k);
  if (room && (room.type !== "group" || isGroupMember(room.id))) { pendingOpen = null; openRoom(room); return true; }
  return false;
}
function tryPendingOpen() { if (pendingOpen && openByKey(pendingOpen)) { pendingOpen = null; } }

async function systemNotify(title, body, key, icon) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const opts = {
    body, tag: key, renotify: true, icon: icon || "icons/icon-192.png", badge: "icons/badge-96.png",
    vibrate: [120, 60, 120], timestamp: Date.now(),
    data: { key, url: "/chat.html?open=" + encodeURIComponent(key) },
  };
  try {
    const reg = navigator.serviceWorker && (await navigator.serviceWorker.ready);
    if (reg) return await reg.showNotification(title, opts);
  } catch (e) { /* tenta o modo simples */ }
  try { const n = new Notification(title, opts); n.onclick = () => { window.focus(); openByKey(key); n.close(); }; } catch (e) { /* ignora */ }
}

function notifyIncoming(k, room, fresh) {
  if (isMutedKey(k) || S.mode === "dnd") return;
  if (document.visibilityState === "visible" && roomKey(S.room) === k) return;   // já está vendo
  const last = fresh[fresh.length - 1];
  const title = roomTitleFor(room);
  const what = last.audioData ? "🎙️ Mensagem de voz" : String(last.text || "").replace(/\s+/g, " ").trim().slice(0, 100);
  const who = room.type === "dm" ? "" : (last.username || "?") + ": ";
  const body = fresh.length > 1 ? `${fresh.length} novas mensagens · ${who}${what}` : who + what;
  if (document.visibilityState === "visible") toast(`${title} — ${body}`, "info", 5000, () => openByKey(k));
  else systemNotify(title, body, k, room.type === "dm" ? (P[last.userId] || {}).photo : (room.type === "group" ? (S.groups[room.id] || {}).photo : null));
}

function openMuteDialog() {
  const room = S.room, k = roomKey(room), title = roomTitleFor(room), v = S.mutes[k];
  const muted = isMutedKey(k);
  const until = v === true ? "até você reativar" : "até " + new Date(v).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
  const pick = async (value) => {
    close();
    if (await setMute(k, value)) toast(value == null ? "Avisos reativados." : "Conversa silenciada.", "ok");
  };
  const ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, (muted ? "Silenciada: " : "Silenciar ") + title),
      h("p", null, muted ? `Sem avisos ${until}. As mensagens e a bolinha de não lidas continuam aparecendo.`
                         : "Você continua vendo as mensagens e a bolinha de não lidas, mas sem toast e sem aviso do sistema."),
      h("div", { class: "mute-opts" },
        muted ? h("button", { class: "btn primary", type: "button", onclick: () => pick(null) }, "Reativar avisos") : null,
        ...MUTE_OPTIONS.map(([label, dur]) => h("button", { class: "btn", type: "button", onclick: () => pick(dur === true ? true : Date.now() + dur) }, label))),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Fechar"))));
  document.addEventListener("keydown", onKey);
  document.body.append(ov);
}
function drawMuteBtn() {
  const b = $("muteBtn"); if (!b) return;
  const m = isMutedKey(roomKey(S.room));
  b.replaceChildren(iconEl(m ? "bellOff" : "bell"));
  b.title = m ? "Conversa silenciada" : "Silenciar conversa";
  b.setAttribute("aria-label", b.title);
  b.classList.toggle("is-muted", m);
}

function openNotifyDialog() {
  const supported = "Notification" in window;
  const iosBrowser = /iPhone|iPad|iPod/.test(navigator.userAgent) && !window.matchMedia("(display-mode: standalone)").matches && !navigator.standalone;
  const body = h("div");
  let ov;
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
  const draw = () => {
    const perm = supported ? Notification.permission : "unsupported";
    const text = {
      granted: "Ativadas neste aparelho. Você recebe avisos das conversas não silenciadas quando o app estiver em segundo plano.",
      denied: "Bloqueadas. Libere as notificações deste site/app nas configurações do navegador ou do sistema e abra esta tela de novo.",
      default: "Ainda não ativadas neste aparelho. Ative para ser avisado de mensagens novas fora da conversa aberta.",
      unsupported: iosBrowser ? "No iPhone/iPad, instale o app (Compartilhar > Adicionar à Tela de Início) e abra por lá para poder ativar." : "Este navegador não oferece notificações.",
    }[perm];
    body.replaceChildren(
      h("p", null, text),
      perm === "default" ? h("button", { class: "btn primary", type: "button", onclick: async () => { try { await Notification.requestPermission(); } catch (e) { /* ignora */ } draw(); } }, "Ativar notificações") : null,
      perm === "granted" ? h("button", { class: "btn", type: "button", onclick: () => systemNotify("Chat", "As notificações estão funcionando.", "test") }, "Enviar teste") : null,
      h("p", { class: "hint", style: "margin-top:14px" }, "Os avisos chegam com o app aberto ou em segundo plano. Com o app totalmente fechado não dá para receber, pois isso exigiria um servidor de push. Para parar os avisos de uma conversa, use o sino no topo dela."));
  };
  draw();
  ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, "Notificações"), body,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Fechar"))));
  document.addEventListener("keydown", onKey);
  document.body.append(ov);
}

/* perfis (foto, bio, status) carregados sob demanda */
const P = {};
const watching = new Set();
let profTimer = null;
function watchProfile(uid) {
  if (!uid || watching.has(uid)) return;
  watching.add(uid);
  onValue(ref(db, `profiles/${uid}`), (s) => {
    P[uid] = s.val() || {};
    clearTimeout(profTimer);
    profTimer = setTimeout(() => { renderSide(); renderHeader(); renderMe(); if (!S.editing) renderMessages(); }, 60);
  }, () => {});
}
const av = (uid, name, opts = {}) => { watchProfile(uid); return avatar(name, { ...opts, photo: (P[uid] || {}).photo }); };

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
function bannerStyle(color, hh) {
  if (typeof color === "string" && COLOR_RE.test(color)) return `background:linear-gradient(135deg,${color},color-mix(in srgb,${color} 55%,#000))`;
  return `background:linear-gradient(135deg,hsl(${hh} 65% 45%),hsl(${(hh + 60) % 360} 65% 35%))`;
}

/* menções (@usuario) */
const MENTION_RE = /(^|[^a-z0-9_])@([a-z0-9_]{3,20})\b/gi;
const mentionsMe = (text) => new RegExp("(^|[^a-z0-9_])@" + S.name + "\\b", "i").test(String(text || ""));
function decorateMentions(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement && n.parentElement.closest("a,code,pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const text = n.nodeValue;
    MENTION_RE.lastIndex = 0;
    let last = 0, m, frag = null;
    while ((m = MENTION_RE.exec(text))) {
      const name = m[2].toLowerCase();
      if (!S.byName[name]) continue;
      if (!frag) frag = document.createDocumentFragment();
      const start = m.index + m[1].length;
      frag.append(text.slice(last, start));
      frag.append(h("span", { class: "mention" + (name === S.name ? " me" : "") }, "@" + m[2]));
      last = start + 1 + m[2].length;
    }
    if (frag) { frag.append(text.slice(last)); n.replaceWith(frag); }
  }
}

const errText = (e) => (e && /permission_denied/i.test(e.code + e.message) ? "Sem permissão para essa ação." : "Algo deu errado. Tente novamente.");

/* =====================  Cabeçalho / sidebar  ===================== */
function renderMe() {
  $("me").replaceChildren(
    av(S.uid, S.name, { online: S.connected }),
    h("div", { style: "min-width:0" },
      h("div", { class: "name" }, S.name),
      h("div", { class: "state" }, S.connected ? presenceText(S.uid) : "Conectando...")
    )
  );
}

function renderConn() {
  const c = $("conn");
  c.className = "conn " + (S.connected ? "on" : "off");
  c.lastChild.textContent = S.connected ? "Conectado" : "Sem conexão";
  renderMe();
}

function renderHeader() {
  const r = S.room;
  const settingsBtn = $("groupSettingsBtn");
  if (settingsBtn) settingsBtn.hidden = r.type !== "group" || !isGroupAdmin(r.id);
  if (r.type === "global") {
    const n = Object.keys(S.status).filter((u) => isOnline(u)).length;
    $("roomTitle").textContent = "Chat global";
    $("roomSub").textContent = `${n} online agora`;
    $("roomAvatar").replaceChildren(h("div", { class: "avatar", style: "background:var(--own)" }, iconEl("hash")));
    document.title = "Chat global";
  } else if (r.type === "group") {
    const g = S.groups[r.id] || r.group || {};
    const members = Object.keys(g.members || {}).length;
    const name = g.name || r.title || "Grupo";
    $("roomTitle").textContent = name;
    const slow = Number(g.settings && g.settings.slowMode) || 0;
    $("roomSub").textContent = `Grupo · ${members} ${members === 1 ? "membro" : "membros"}` + (slow ? ` · Modo lento: ${slowLabel(slow)}` : "");
    $("roomAvatar").replaceChildren(avatar(name, { photo: g.photo || r.photo }));
    document.title = name + " — Chat";
  } else {
    $("roomTitle").textContent = r.title;
    const st = (P[r.uid] || {}).status;
    $("roomSub").textContent = presenceText(r.uid) + (st ? " · " + st : "");
    $("roomAvatar").replaceChildren(av(r.uid, r.title, { online: dotOf(r.uid) }));
    document.title = r.title + " — Chat";
  }
  drawMuteBtn();
}

function secTitle(text, count) {
  return h("div", { class: "sec-title" }, h("span", null, text), count != null ? h("span", { class: "count" }, count) : null);
}

function normalizeSearch(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9_]/g, "");
}
function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = old;
    }
  }
  return row[b.length];
}
function userMatchScore(name, queryText) {
  const n = normalizeSearch(name), q = normalizeSearch(queryText);
  if (!q) return null;
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const at = n.indexOf(q);
  if (at >= 0) return 3 + at;
  if (q.length >= 3) {
    let best = Infinity;
    const min = Math.max(1, q.length - 1), max = q.length + 1;
    for (let len = min; len <= max; len++) {
      for (let i = 0; i <= n.length - len; i++) best = Math.min(best, editDistance(q, n.slice(i, i + len)));
    }
    const limit = q.length <= 4 ? 1 : 2;
    if (best <= limit) return 12 + best;
  }
  return null;
}
function searchUserResults(queryText) {
  return Object.entries(S.byName)
    .filter(([, uid]) => uid !== S.uid && (!S.hidden[uid] || S.isAdmin))
    .map(([name, uid]) => ({ name, uid, score: userMatchScore(name, queryText) }))
    .filter((x) => x.score !== null)
    .sort((a, b) => a.score - b.score || Number(isOnline(b.uid)) - Number(isOnline(a.uid)) || a.name.localeCompare(b.name))
    .slice(0, 15);
}
function renderSide() {
  syncUnread();
  const queryText = $("search").value.trim();
  const out = [];

  if (queryText.length) {
    const found = searchUserResults(queryText);
    out.push(secTitle("Usuários", found.length));
    if (!found.length) out.push(h("div", { class: "empty" }, "Nenhum usuário encontrado. Tente outra grafia."));
    else if (found.some((x) => x.score >= 12)) out.push(h("div", { class: "search-hint" }, "Incluímos sugestões com grafia parecida."));
    for (const { name, uid, score } of found) {
      let action;
      if (S.friends[uid]) action = h("button", { class: "btn sm", onclick: () => { $("search").value = ""; renderSide(); openRoom({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: name }); } }, "Conversar");
      else if (S.sent.has(uid)) action = h("span", { class: "pill ok" }, "Enviado");
      else action = h("button", { class: "btn sm primary", onclick: () => sendRequest(uid) }, "Adicionar");
      const a = av(uid, name, { size: "sm", online: dotOf(uid) });
      a.style.cursor = "pointer"; a.onclick = () => openProfile(uid);
      const meta = h("div", { class: "meta", style: "cursor:pointer", onclick: () => openProfile(uid) }, name);
      if (score >= 12) meta.append(h("div", { class: "desc" }, "Sugestão aproximada"));
      out.push(h("div", { class: "search-row" }, a, meta, action));
    }
  } else {
    out.push(secTitle("Canais"));
    const gv = unreadView("global", "Todos os usuários");
    out.push(h("button", { class: "item" + (S.room.type === "global" ? " active" : "") + (gv.badge ? " unread" : ""), onclick: () => openRoom({ type: "global", id: "global", title: "Chat global" }) },
      h("div", { class: "avatar", style: "background:var(--own)" }, iconEl("hash")),
      h("div", { class: "meta" }, h("div", { class: "title" }, "Chat global", muteIcon("global")), h("div", { class: "desc" }, gv.desc)), gv.badge));

    out.push(h("div", { class: "side-section-head" }, secTitle("Grupos", Object.keys(S.groups).length),
      h("button", { class: "btn icon sm ghost", type: "button", title: "Criar grupo", "aria-label": "Criar grupo", onclick: createGroupDialog }, iconEl("plus"))));
    const groups = Object.values(S.groups).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    if (!groups.length) out.push(h("div", { class: "empty" }, "Seus grupos aparecerão aqui."));
    for (const group of groups) {
      const active = S.room.type === "group" && S.room.id === group.id;
      const uv = unreadView("g:" + group.id, `${Object.keys(group.members || {}).length} membros`);
      out.push(h("button", { class: "item" + (active ? " active" : "") + (uv.badge ? " unread" : ""), onclick: () => openRoom({ type: "group", id: group.id, title: group.name, photo: group.photo }) },
        avatar(group.name || "G", { photo: group.photo }),
        h("div", { class: "meta" }, h("div", { class: "title" }, group.name || "Grupo", muteIcon("g:" + group.id)), h("div", { class: "desc" }, uv.desc)), uv.badge));
    }

    const reqs = Object.keys(S.requests);
    if (reqs.length) {
      out.push(secTitle("Solicitações", reqs.length));
      for (const uid of reqs) {
        const n = S.names[uid] || "usuário";
        out.push(h("div", { class: "req" },
          av(uid, n, { size: "sm" }),
          h("div", { class: "meta" }, n),
          h("div", { class: "btns" },
            h("button", { class: "btn sm ok icon", "aria-label": "Aceitar", onclick: () => acceptRequest(uid) }, iconEl("check")),
            h("button", { class: "btn sm danger icon", "aria-label": "Recusar", onclick: () => declineRequest(uid) }, iconEl("x")))));
      }
    }

    const fr = Object.keys(S.friends).sort((a, b) => (isOnline(b) - isOnline(a)) || (S.names[a] || "").localeCompare(S.names[b] || ""));
    out.push(secTitle("Amigos", fr.length));
    if (!fr.length) out.push(h("div", { class: "empty" }, "Busque um usuário acima para adicionar amigos."));
    for (const uid of fr) {
      const n = S.names[uid] || "usuário";
      const active = S.room.type === "dm" && S.room.uid === uid;
      const dv = unreadView("d:" + roomIdFor(S.uid, uid), (P[uid] || {}).status || presenceText(uid));
      out.push(h("button", { class: "item" + (active ? " active" : "") + (dv.badge ? " unread" : ""), onclick: () => openRoom({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: n }) },
        av(uid, n, { online: dotOf(uid) }),
        h("div", { class: "meta" }, h("div", { class: "title" }, n, muteIcon("d:" + roomIdFor(S.uid, uid))), h("div", { class: "desc" }, dv.desc)), dv.badge));
    }
  }
  $("sideScroll").replaceChildren(...out);
  drawProfile();
  tryPendingOpen();
}

/* =====================  Amizades  ===================== */
async function sendRequest(uid) {
  if (S.restr.friendRequests) return toast("Um administrador bloqueou seus pedidos de amizade.", "err");
  if (S.hidden[uid] && !S.isAdmin) return toast("Esse usuário não pode receber pedidos.", "err");
  try {
    await set(ref(db, `friendRequests/${uid}/${S.uid}`), { from: S.uid, at: serverTimestamp() });
    S.sent.add(uid);
    renderSide();
    toast("Solicitação enviada.", "ok");
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}
async function acceptRequest(from) {
  try {
    await update(ref(db), {
      [`users/${S.uid}/friends/${from}`]: true,
      [`users/${from}/friends/${S.uid}`]: true,
      [`friendRequests/${S.uid}/${from}`]: null,
    });
    toast(`Agora você e ${S.names[from] || "o usuário"} são amigos.`, "ok");
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}
async function declineRequest(from) {
  try { await remove(ref(db, `friendRequests/${S.uid}/${from}`)); }
  catch (e) { console.error(e); toast(errText(e), "err"); }
}

/* =====================  Grupos  ===================== */
function createGroupDialog() {
  if (S.restr.createGroups) return toast("Um administrador bloqueou você de criar grupos.", "err");
  let photo = null;
  const nameInput = h("input", { class: "input", maxlength: "32", placeholder: "Nome do grupo", autocomplete: "off" });
  const fileInput = h("input", { type: "file", accept: "image/*", hidden: true });
  const photoPreview = avatar("G");
  const message = h("div", { class: "form-msg", role: "alert" });
  const close = () => overlay.remove();
  const save = h("button", { class: "btn primary", type: "button" }, "Criar grupo");
  const overlay = h("div", { class: "overlay", onclick: (e) => { if (e.target === overlay) close(); } },
    h("div", { class: "modal group-modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, "Criar um grupo"),
      h("p", null, "Crie um espaço para conversar com seus amigos. Você será o criador e administrador."),
      h("div", { class: "group-photo-row" }, photoPreview, h("button", { class: "btn sm", type: "button", onclick: () => fileInput.click() }, "Escolher imagem"), fileInput),
      h("div", { class: "field" }, h("label", null, "Nome do grupo"), nameInput),
      message,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), save)));
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0]; fileInput.value = "";
    if (!file) return;
    try { photo = await resizeImage(file, 96); photoPreview.replaceChildren(h("img", { src: photo, alt: "Prévia da imagem do grupo" })); }
    catch (e) { message.textContent = e.message || "Não foi possível usar essa imagem."; }
  });
  save.addEventListener("click", async () => {
    const name = nameInput.value.trim();
    if (name.length < 2 || name.length > 32) { message.textContent = "O nome precisa ter entre 2 e 32 caracteres."; nameInput.focus(); return; }
    save.disabled = true; message.textContent = "Criando grupo...";
    const groupId = push(ref(db, "groups")).key;
    const group = { name, createdBy: S.uid, createdAt: serverTimestamp(), members: { [S.uid]: true }, admins: { [S.uid]: true } };
    if (photo) group.photo = photo;
    try {
      await set(ref(db, `groups/${groupId}`), group);
      await set(ref(db, `userGroups/${S.uid}/${groupId}`), true);
      S.groups[groupId] = { id: groupId, ...group, createdAt: Date.now() };
      S.userGroupIds[groupId] = true;
      close(); renderSide(); openRoom({ type: "group", id: groupId, title: name, photo });
      toast("Grupo criado. Você é o administrador.", "ok");
    } catch (e) {
      console.error("Falha ao criar grupo:", e);
      try { await remove(ref(db, `groups/${groupId}`)); } catch (_) {}
      message.textContent = "Não foi possível criar o grupo. Confira as regras atualizadas do Realtime Database.";
      save.disabled = false;
    }
  });
  document.body.append(overlay);
  nameInput.focus();
}

async function openGroupLog(groupId) {
  const list = h("div", { class: "group-log" }, h("div", { class: "empty" }, "Carregando..."));
  const close = () => ov.remove();
  const ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal group-modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, "Histórico de ações"),
      h("p", null, "Últimas 100 ações dos administradores deste grupo."),
      list,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Fechar"))));
  document.body.append(ov);
  try {
    const snap = await get(query(ref(db, `groupLogs/${groupId}`), limitToLast(100)));
    const rows = [];
    snap.forEach((c) => { rows.push(c.val()); });
    rows.reverse();
    list.replaceChildren(...(rows.length ? rows.map((l) => h("div", { class: "log-row" },
      h("div", null, h("b", null, l.byName || "?"), " " + ((LOG_TEXT[l.action] || (() => l.action))(l))),
      h("small", null, dayLabel(l.at) + " " + timeHM(l.at)))) : [h("div", { class: "empty" }, "Nenhuma ação registrada ainda.")]));
  } catch (e) {
    console.error(e);
    list.replaceChildren(h("div", { class: "empty" }, "Não foi possível carregar o histórico. Confira se as regras novas foram publicadas."));
  }
}

function openGroupSettings(groupId) {
  const group = S.groups[groupId];
  if (!group || !isGroupAdmin(groupId)) return toast("Somente administradores podem configurar este grupo.", "err");
  const canManageAdmins = group.createdBy === S.uid;
  let photo = group.photo || null;
  const adminDraft = { ...(group.admins || {}) };
  const nameInput = h("input", { class: "input", maxlength: "32", value: group.name || "", autocomplete: "off" });
  const fileInput = h("input", { type: "file", accept: "image/*", hidden: true });
  const photoPreview = avatar(group.name || "G", { photo });
  const membersBox = h("div", { class: "group-members" });
  const addSelect = h("select", { class: "input" });
  const slowSelect = h("select", { class: "input" }, ...SLOW_OPTIONS.map(([v, l]) => h("option", { value: String(v) }, l)));
  slowSelect.value = String(Number(group.settings && group.settings.slowMode) || 0);
  const message = h("div", { class: "form-msg", role: "alert" });
  const inviteBox = h("div", { class: "invite-box" });
  const close = () => overlay.remove();
  const save = h("button", { class: "btn primary", type: "button" }, "Salvar configurações");
  const overlay = h("div", { class: "overlay", onclick: (e) => { if (e.target === overlay) close(); } },
    h("div", { class: "modal group-modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, "Configurações do grupo"),
      h("div", { class: "group-photo-row" }, photoPreview, h("button", { class: "btn sm", type: "button", onclick: () => fileInput.click() }, "Alterar imagem"),
        h("button", { class: "btn sm ghost", type: "button", onclick: () => { photo = null; photoPreview.replaceChildren(h("span", null, (group.name || "G")[0])); photoPreview.style.background = "var(--own)"; } }, "Remover"), fileInput),
      h("div", { class: "field" }, h("label", null, "Nome do grupo"), nameInput),
      h("div", { class: "field" }, h("label", null, "Modo lento (tempo mínimo entre mensagens de cada membro)"), slowSelect,
        h("span", { class: "hint" }, "Administradores não são limitados.")),
      h("div", { class: "sec-title" }, "Link de convite"), inviteBox,
      h("div", { class: "sec-title" }, "Membros e administradores"), membersBox,
      h("div", { class: "field" }, h("label", null, "Adicionar um amigo"), h("div", { class: "group-add-row" }, addSelect,
        h("button", { class: "btn sm", type: "button", id: "addGroupMemberBtn" }, "Adicionar"))),
      message,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: () => openGroupLog(groupId) }, "Histórico de ações"),
        h("button", { class: "btn", type: "button", onclick: close }, "Fechar"), save)));

  function refreshAddSelect() {
    const currentMembers = group.members || {};
    const choices = Object.keys(S.friends).filter((uid) => !currentMembers[uid]);
    addSelect.replaceChildren(h("option", { value: "" }, choices.length ? "Selecione um amigo..." : "Nenhum amigo disponível"));
    for (const uid of choices) addSelect.append(h("option", { value: uid }, S.names[uid] || "Usuário"));
    addSelect.disabled = !choices.length;
  }
  function drawMembers() {
    const rows = [];
    const memberIds = Object.keys(group.members || {}).sort((a, b) => (a === group.createdBy ? -1 : b === group.createdBy ? 1 : (S.names[a] || "").localeCompare(S.names[b] || "")));
    for (const uid of memberIds) {
      const name = S.names[uid] || "Usuário";
      const creator = uid === group.createdBy;
      const isAdmin = !!adminDraft[uid];
      const row = h("div", { class: "group-member" },
        av(uid, name, { size: "sm", online: dotOf(uid) }),
        h("div", { class: "meta" }, h("div", { class: "name" }, name), h("div", { class: "role" }, creator ? "Criador" : isAdmin ? "Administrador" : "Membro")));
      if (canManageAdmins) {
        const check = h("input", { type: "checkbox" }); check.checked = isAdmin; check.disabled = creator;
        check.addEventListener("change", () => { adminDraft[uid] = check.checked ? true : false; row.querySelector(".role").textContent = creator ? "Criador" : check.checked ? "Administrador" : "Membro"; });
        row.append(h("label", { class: "admin-toggle" }, check, "Admin"));
      }
      if (uid !== group.createdBy && isGroupAdmin(groupId) && (!group.admins?.[uid] || canManageAdmins)) {
        row.append(h("button", { class: "btn icon sm ghost danger remove-member", type: "button", title: "Remover membro", "aria-label": "Remover " + name, onclick: async () => {
          if (!(await confirmDialog({ title: `Remover ${name}?`, text: "A pessoa perderá acesso a este grupo.", ok: "Remover", danger: true }))) return;
          const updates = { [`groups/${groupId}/members/${uid}`]: null, [`userGroups/${uid}/${groupId}`]: null };
          if (canManageAdmins && group.admins?.[uid]) updates[`groups/${groupId}/admins/${uid}`] = null;
          addLog(updates, groupId, "remove_member", { target: uid, targetName: name });
          try {
            await update(ref(db), updates);
            toast(`${name} foi removido do grupo.`, "ok");
          } catch (e) { console.error(e); toast(errText(e), "err"); }
        } }, iconEl("x")));
      }
      rows.push(row);
    }
    membersBox.replaceChildren(...rows);
  }
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0]; fileInput.value = ""; if (!file) return;
    try { photo = await resizeImage(file, 96); photoPreview.replaceChildren(h("img", { src: photo, alt: "Imagem do grupo" })); photoPreview.style.background = "transparent"; }
    catch (e) { message.textContent = e.message || "Não foi possível usar essa imagem."; }
  });
  overlay.querySelector("#addGroupMemberBtn").addEventListener("click", async () => {
    const uid = addSelect.value;
    if (!uid || !S.friends[uid] || (group.members || {})[uid]) return;
    try {
      const upd = { [`groups/${groupId}/members/${uid}`]: true, [`userGroups/${uid}/${groupId}`]: true };
      addLog(upd, groupId, "add_member", { target: uid, targetName: S.names[uid] || "Usuário" });
      await update(ref(db), upd);
      group.members = { ...(group.members || {}), [uid]: true };
      refreshAddSelect(); drawMembers();
      toast(`${S.names[uid] || "Usuário"} adicionado ao grupo.`, "ok");
    } catch (e) { console.error(e); message.textContent = "Não foi possível adicionar. Verifique as regras e tente novamente."; }
  });
  save.addEventListener("click", async () => {
    const name = nameInput.value.trim();
    if (name.length < 2 || name.length > 32) { message.textContent = "O nome precisa ter entre 2 e 32 caracteres."; return; }
    save.disabled = true; message.textContent = "Salvando...";
    const updates = { [`groups/${groupId}/name`]: name, [`groups/${groupId}/photo`]: photo || null };
    if (name !== (group.name || "")) addLog(updates, groupId, "rename", { detail: `${group.name || ""} → ${name}`.slice(0, 120) });
    if ((photo || null) !== (group.photo || null)) addLog(updates, groupId, "photo");
    const slow = Number(slowSelect.value) || 0, oldSlow = Number(group.settings && group.settings.slowMode) || 0;
    updates[`groups/${groupId}/settings/slowMode`] = slow > 0 ? slow : null;
    if (slow !== oldSlow) addLog(updates, groupId, "slowmode", { detail: slow > 0 ? slowLabel(slow) : "desligado" });
    if (canManageAdmins) {
      for (const uid of Object.keys(group.members || {})) {
        const was = !!(group.admins && group.admins[uid]);
        const will = uid === group.createdBy || !!adminDraft[uid];
        if (will) updates[`groups/${groupId}/admins/${uid}`] = true;
        else updates[`groups/${groupId}/admins/${uid}`] = null;
        if (uid !== group.createdBy && was !== will) addLog(updates, groupId, will ? "promote" : "demote", { target: uid, targetName: S.names[uid] || "Usuário" });
      }
    }
    try {
      await update(ref(db), updates);
      close(); toast("Configurações do grupo salvas.", "ok");
    } catch (e) {
      console.error(e); message.textContent = "Não foi possível salvar. Confira as regras do Realtime Database."; save.disabled = false;
    }
  });
  const linkFor = (code) => `${location.origin}/chat.html?join=${code}`;
  const expSelect = h("select", { class: "input" }, h("option", { value: "1" }, "Expira em 1 dia"), h("option", { value: "7" }, "Expira em 7 dias"), h("option", { value: "0" }, "Nunca expira"));
  expSelect.value = "7";
  async function changeInvite(make) {
    const upd = {};
    if (group.inviteCode) upd[`groupInvites/${group.inviteCode}`] = null;
    let code = null;
    if (make) {
      const days = Number(expSelect.value) || 0;
      const chars = "abcdefghjkmnpqrstuvwxyz23456789", rnd = crypto.getRandomValues(new Uint8Array(12));
      code = Array.from(rnd, (n) => chars[n % chars.length]).join("");
      const inv = { groupId, groupName: group.name || "Grupo", by: S.uid, byName: S.name, at: serverTimestamp() };
      if (days) inv.exp = Date.now() + S.offset + days * 86400000;
      upd[`groupInvites/${code}`] = inv;
      addLog(upd, groupId, "invite", { detail: days ? `${days} dia(s)` : "sem validade" });
    } else addLog(upd, groupId, "invite_off");
    upd[`groups/${groupId}/inviteCode`] = code;
    try { await update(ref(db), upd); group.inviteCode = code || undefined; drawInvite(); }
    catch (e) { console.error(e); message.textContent = "Não foi possível alterar o convite. Publique as regras novas."; }
  }
  function drawInvite() {
    const code = group.inviteCode;
    if (!code) { inviteBox.replaceChildren(h("div", { class: "hint" }, "Quem tiver o link entra no grupo."), expSelect,
      h("button", { class: "btn sm primary", type: "button", onclick: () => changeInvite(true) }, "Criar link de convite")); return; }
    const link = h("input", { class: "input", readonly: true, value: linkFor(code) });
    link.addEventListener("focus", () => link.select());
    inviteBox.replaceChildren(link, h("div", { class: "btns", style: "justify-content:flex-start;margin-top:8px" },
      h("button", { class: "btn sm primary", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(link.value); toast("Link copiado.", "ok"); } catch (e) { link.select(); } } }, "Copiar link"),
      h("button", { class: "btn sm", type: "button", onclick: () => changeInvite(true) }, "Gerar novo"),
      h("button", { class: "btn sm danger", type: "button", onclick: () => changeInvite(false) }, "Desativar")), expSelect);
  }
  drawInvite();
  refreshAddSelect(); drawMembers(); document.body.append(overlay); nameInput.focus();
}

function openGroupInfo(groupId) {
  const g = S.groups[groupId];
  if (!g) return;
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const isOwner = g.createdBy === S.uid;
  const ids = Object.keys(g.members || {});
  const others = ids.filter((u) => u !== S.uid);
  const rows = ids.sort((a, b) => (a === g.createdBy ? -1 : b === g.createdBy ? 1 : (S.names[a] || "").localeCompare(S.names[b] || ""))).map((uid) =>
    h("div", { class: "group-member" }, av(uid, S.names[uid] || "Usuário", { size: "sm", online: dotOf(uid) }),
      h("div", { class: "meta" }, h("div", { class: "name" }, S.names[uid] || "Usuário"),
        h("div", { class: "role" }, uid === g.createdBy ? "Dono" : g.admins && g.admins[uid] ? "Administrador" : "Membro"))));
  const sel = h("select", { class: "input" }, ...others.map((u) => h("option", { value: u }, S.names[u] || "Usuário")));
  const msg = h("div", { class: "form-msg", role: "alert" });
  const leave = async () => {
    if (isOwner) return (msg.textContent = others.length ? "Passe a posse para outro membro antes de sair." : "Você é o único membro, então não pode sair.");
    if (!(await confirmDialog({ title: `Sair de "${g.name}"?`, text: "Você perde o acesso às mensagens. Para voltar, precisa de um convite.", ok: "Sair", danger: true }))) return;
    const upd = { [`groups/${groupId}/members/${S.uid}`]: null, [`userGroups/${S.uid}/${groupId}`]: null };
    if (g.admins && g.admins[S.uid]) upd[`groups/${groupId}/admins/${S.uid}`] = null;
    try {
      await update(ref(db), upd);
      close(); openRoom({ type: "global", id: "global", title: "Chat global" }); toast("Você saiu do grupo.", "ok");
    } catch (e) { console.error(e); msg.textContent = "Não foi possível sair. Publique as regras novas."; }
  };
  const transfer = async () => {
    const to = sel.value;
    if (!to) return;
    if (!(await confirmDialog({ title: `Passar a posse para ${S.names[to] || "este membro"}?`, text: "Ele vira o dono do grupo e administrador. Você continua como administrador.", ok: "Passar posse" }))) return;
    const upd = { [`groups/${groupId}/createdBy`]: to, [`groups/${groupId}/admins/${to}`]: true };
    addLog(upd, groupId, "transfer", { target: to, targetName: S.names[to] || "Usuário" });
    try { await update(ref(db), upd); close(); toast("Posse transferida.", "ok"); }
    catch (e) { console.error(e); msg.textContent = "Não foi possível transferir. Publique as regras novas."; }
  };
  const ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal group-modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, g.name || "Grupo"),
      h("div", { class: "sec-title" }, `Membros (${ids.length})`), h("div", { class: "group-members" }, rows),
      isOwner && others.length ? h("div", { class: "field" }, h("label", null, "Passar a posse do grupo para"), h("div", { class: "group-add-row" }, sel, h("button", { class: "btn sm", type: "button", onclick: transfer }, "Passar posse"))) : null,
      msg,
      h("div", { class: "btns" },
        isGroupAdmin(groupId) ? h("button", { class: "btn", type: "button", onclick: () => { close(); openGroupSettings(groupId); } }, "Configurações") : null,
        h("button", { class: "btn danger", type: "button", onclick: leave }, "Sair do grupo"),
        h("button", { class: "btn", type: "button", onclick: close }, "Fechar"))));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
}

function watchUserGroups() {
  onValue(ref(db, `userGroups/${S.uid}`), (snap) => {
    const ids = snap.val() || {};
    S.userGroupIds = ids;
    for (const [id, off] of Object.entries(S.groupUnsubs)) {
      if (!ids[id]) { off(); delete S.groupUnsubs[id]; delete S.groups[id]; }
    }
    if (S.room.type === "group" && !ids[S.room.id]) openRoom({ type: "global", id: "global", title: "Chat global" });
    for (const id of Object.keys(ids)) {
      if (S.groupUnsubs[id]) continue;
      S.groupUnsubs[id] = onValue(ref(db, `groups/${id}`), (groupSnap) => {
        const value = groupSnap.val();
        if (!value || !(value.members || {})[S.uid]) {
          delete S.groups[id];
          if (S.room.type === "group" && S.room.id === id) openRoom({ type: "global", id: "global", title: "Chat global" });
        } else {
          S.groups[id] = { id, ...value };
          if (S.room.type === "group" && S.room.id === id) {
            S.room.title = value.name; S.room.photo = value.photo || null; renderHeader(); slowTick();
          }
        }
        renderSide();
      }, (err) => {
        console.error("Falha ao carregar grupo:", err);
        delete S.groups[id];
        if (S.room.type === "group" && S.room.id === id) openRoom({ type: "global", id: "global", title: "Chat global" });
        else renderSide();
      });
    }
    renderSide();
  }, (err) => { console.error("Falha ao carregar lista de grupos:", err); });
}

/* =====================  Salas / mensagens  ===================== */
function openRoom(room) {
  if (room.type === "group" && !isGroupMember(room.id)) return toast("Você não tem acesso a este grupo.", "err");
  cancelVoiceDraft();
  typingOff();
  vpResetAll();
  const oldKey = roomKey(S.room);
  S.room = room; S.limit = 60; S.msgs = null; S.error = false; S.editing = null;
  S.stick = true; S.lastId = null; S.reply = null; drawReplyBar(); hideMention();
  if (oldKey !== roomKey(room)) restartUnread(oldKey);
  if (UN[roomKey(room)]) { UN[roomKey(room)].count = 0; UN[roomKey(room)].last = null; }
  if (S.unsubLast) { S.unsubLast(); S.unsubLast = null; }
  S.groupLast = null;
  if (room.type === "group") S.unsubLast = onValue(ref(db, `groupLast/${room.id}/${S.uid}`), (snap) => { S.groupLast = snap.val(); slowTick(); }, () => {});
  closeDrawer(); hideEmoji();
  renderHeader(); renderSide(); renderComposer(); slowTick();
  subscribeMessages(); subscribeTyping();
  restoreDraft();
  $("input").focus({ preventScroll: true });
}

function subscribeMessages() {
  if (S.unsubMsgs) S.unsubMsgs();
  const room = S.room;
  subscribeRoomExtras();
  renderMessages();
  S.unsubMsgs = onValue(query(ref(db, msgBase()), limitToLast(S.limit)), (snap) => {
    if (S.room !== room) return;
    const arr = [];
    snap.forEach((c) => { arr.push({ id: c.key, ...c.val() }); });
    const lastPrev = S.msgs && S.msgs.length ? S.msgs[S.msgs.length - 1].id : null;
    S.msgs = arr; S.error = false;
    if (lastPrev) for (const m of arr) if (m.id > lastPrev && m.userId !== S.uid && !isHidden(m.userId) && mentionsMe(m.text) && !isMutedKey(roomKey(room))) toast(`${m.username} mencionou você`, "info");
    renderMessages();
    markRead(); markSeen();
  }, (err) => {
    console.error(err);
    if (S.room !== room) return;
    S.msgs = []; S.error = true; renderMessages();
  });
}

function subscribeTyping() {
  if (S.unsubTyping) S.unsubTyping();
  $("typing").replaceChildren();
  S.unsubTyping = onValue(ref(db, typingBase()), (snap) => {
    const v = snap.val() || {};
    const who = Object.keys(v).filter((k) => k !== S.uid && v[k]).map((k) => S.names[k] || "alguém");
    if (!who.length) return $("typing").replaceChildren();
    const txt = who.slice(0, 3).join(", ") + (who.length > 1 ? " estão digitando" : " está digitando");
    $("typing").replaceChildren(h("span", { class: "dots" }, h("i"), h("i"), h("i")), h("span", null, txt));
  }, () => {});
}

function setScroll(top, smooth) {
  const el = $("messages");
  el.classList.toggle("instant", !smooth);
  el.scrollTop = top;
}
const nearBottom = () => { const el = $("messages"); return el.scrollHeight - el.scrollTop - el.clientHeight < 90; };

function formatVoiceDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/* ---------- Player de voz personalizado ---------- */
const VP_ICONS = {
  play: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  vol: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  low: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 5 6M21 9l-5 6"/>',
};
function vpIcon(name) {
  const t = document.createElement("template");
  t.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${VP_ICONS[name]}</svg>`;
  return t.content.firstChild;
}
let vpVolume = 1;
try { const v = Number(localStorage.getItem("chat_voice_volume")); if (localStorage.getItem("chat_voice_volume") !== null && v >= 0 && v <= 1) vpVolume = v; } catch (e) { /* ignora */ }
const vpCache = new Map(); // id da mensagem -> { el, audio, syncVol }
let vpCurrent = null;

function makeSlider({ vertical = false, label, onInput, onCommit }) {
  const fill = h("i", { class: "sl-fill" }), thumb = h("i", { class: "sl-thumb" });
  const el = h("div", { class: "sl" + (vertical ? " v" : ""), role: "slider", tabindex: "0", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": "100" },
    h("span", { class: "sl-track" }, fill), thumb);
  let val = 0, drag = false;
  const set = (v) => {
    val = Math.min(1, Math.max(0, Number(v) || 0));
    const pct = (val * 100) + "%";
    if (vertical) { fill.style.height = pct; thumb.style.bottom = pct; } else { fill.style.width = pct; thumb.style.left = pct; }
    el.setAttribute("aria-valuenow", String(Math.round(val * 100)));
  };
  const fromEvent = (e) => { const r = el.getBoundingClientRect(); return vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width; };
  el.addEventListener("pointerdown", (e) => { drag = true; try { el.setPointerCapture(e.pointerId); } catch (x) { /* ignora */ } set(fromEvent(e)); if (onInput) onInput(val); e.preventDefault(); });
  el.addEventListener("pointermove", (e) => { if (!drag) return; set(fromEvent(e)); if (onInput) onInput(val); });
  const end = () => { if (!drag) return; drag = false; if (onCommit) onCommit(val); };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("keydown", (e) => {
    const step = (e.key === "ArrowRight" || e.key === "ArrowUp") ? 0.05 : (e.key === "ArrowLeft" || e.key === "ArrowDown") ? -0.05 : 0;
    if (!step) return;
    e.preventDefault(); set(val + step); if (onInput) onInput(val); if (onCommit) onCommit(val);
  });
  set(0);
  return { el, set, get: () => val, dragging: () => drag };
}

function vpSyncAll() { for (const p of vpCache.values()) p.syncVol(); }
function vpResetAll() {
  for (const p of vpCache.values()) { try { p.audio.pause(); } catch (e) { /* ignora */ } }
  vpCache.clear(); vpCurrent = null;
}
document.addEventListener("click", (e) => {
  document.querySelectorAll(".vp-vol.open").forEach((x) => { if (!x.contains(e.target)) x.classList.remove("open"); });
});

function voicePlayerFor(m) {
  const cached = vpCache.get(m.id);
  if (cached) return cached.el;
  if (typeof m.audioData !== "string" || !m.audioData.startsWith("data:audio/")) return h("span", { class: "voice-unavailable" }, "Áudio indisponível");

  const audio = new Audio();
  audio.preload = "metadata";
  audio.src = m.audioData;
  const fallback = Number(m.audioDuration) || 0;
  const dur = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : fallback);

  const playBtn = h("button", { class: "vp-play", type: "button", "aria-label": "Reproduzir" }, vpIcon("play"));
  const time = h("span", { class: "vp-time" }, "0:00 / " + formatVoiceDuration(fallback));
  const seek = makeSlider({ label: "Posição do áudio", onInput: (v) => { if (dur()) { try { audio.currentTime = v * dur(); } catch (e) { /* ignora */ } paint(); } } });
  function paint() {
    const d = dur();
    if (!seek.dragging()) seek.set(d ? audio.currentTime / d : 0);
    time.textContent = formatVoiceDuration(audio.currentTime) + " / " + formatVoiceDuration(d);
  }

  const volBtn = h("button", { class: "vp-volbtn", type: "button", "aria-label": "Volume" });
  const muteBtn = h("button", { class: "vp-mute", type: "button", "aria-label": "Silenciar" });
  let lastVol = vpVolume || 1;
  const volSlider = makeSlider({
    vertical: true, label: "Volume",
    onInput: (v) => { vpVolume = v; if (v > 0) lastVol = v; vpSyncAll(); },
    onCommit: () => { try { localStorage.setItem("chat_voice_volume", String(vpVolume)); } catch (e) { /* ignora */ } },
  });
  function syncVol() {
    audio.volume = vpVolume;
    volSlider.set(vpVolume);
    const icon = vpVolume === 0 ? "mute" : vpVolume < 0.5 ? "low" : "vol";
    volBtn.replaceChildren(vpIcon(icon));
    muteBtn.replaceChildren(vpIcon(vpVolume === 0 ? "vol" : "mute"));
  }
  muteBtn.addEventListener("click", () => {
    vpVolume = vpVolume === 0 ? (lastVol || 1) : 0;
    vpSyncAll();
    try { localStorage.setItem("chat_voice_volume", String(vpVolume)); } catch (e) { /* ignora */ }
  });

  const vol = h("div", { class: "vp-vol" }, volBtn, h("div", { class: "vp-pop" }, volSlider.el, muteBtn));
  volBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = !vol.classList.contains("open");
    document.querySelectorAll(".vp-vol.open").forEach((x) => x.classList.remove("open"));
    if (open) {
      const box = $("messages").getBoundingClientRect();
      vol.querySelector(".vp-pop").classList.toggle("down", volBtn.getBoundingClientRect().top - box.top < 150);
      vol.classList.add("open");
    }
  });

  playBtn.addEventListener("click", () => {
    if (audio.paused) {
      if (vpCurrent && vpCurrent !== audio) vpCurrent.pause();
      vpCurrent = audio;
      audio.play().catch((err) => { console.error(err); toast("Não foi possível reproduzir o áudio.", "err"); });
    } else audio.pause();
  });
  audio.addEventListener("play", () => playBtn.replaceChildren(vpIcon("pause")));
  audio.addEventListener("pause", () => playBtn.replaceChildren(vpIcon("play")));
  audio.addEventListener("ended", () => { audio.currentTime = 0; paint(); });
  audio.addEventListener("timeupdate", paint);
  audio.addEventListener("loadedmetadata", () => {
    // clipes gravados pelo navegador vêm sem duração: força o cálculo para a barra funcionar
    if (audio.duration === Infinity) {
      audio.currentTime = 1e101;
      audio.addEventListener("timeupdate", function fix() { audio.removeEventListener("timeupdate", fix); audio.currentTime = 0; paint(); });
    }
  });

  const el = h("div", { class: "vp" }, playBtn, h("div", { class: "vp-main" }, seek.el, time), vol);
  vpCache.set(m.id, { el, audio, syncVol });
  syncVol();
  return el;
}

function msgEl(m, grouped) {
  const own = m.userId === S.uid;
  const name = m.username || S.names[m.userId] || "?";
  const canDelete = own || (S.isAdmin && S.room.type === "global") || (S.room.type === "group" && isGroupAdmin(S.room.id));

  let body;
  if (S.editing === m.id) {
    const ta = h("textarea", { maxlength: "2000" });
    ta.value = m.text || "";
    const save = () => saveEdit(m, ta.value);
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); }
      if (e.key === "Escape") { S.editing = null; renderMessages(); }
    });
    body = h("div", { class: "edit-box" }, ta,
      h("div", { class: "btns" },
        h("button", { class: "btn sm", onclick: () => { S.editing = null; renderMessages(); } }, "Cancelar"),
        h("button", { class: "btn sm primary", onclick: save }, "Salvar")));
    setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 0);
  } else if (m.poll && typeof m.poll === "object") {
    const wrap = h("div", { class: "poll" });
    pollEls.set(m.id, { el: wrap, m });
    fillPoll(wrap, m);
    body = wrap;
  } else if (m.audioData) {
    body = h("div", { class: "voice-message" },
      h("div", { class: "voice-label" }, iconEl("mic"), h("span", null, `Mensagem de voz · ${formatVoiceDuration(m.audioDuration)}`)),
      voicePlayerFor(m));
  } else {
    const md = h("div", { class: "md" });
    md.innerHTML = renderMarkdown(maskWords(m.text));
    decorateMentions(md);
    body = h("div", null, md, m.editedAt ? h("span", { class: "edited" }, "(editado)") : null);
  }

  const tools = S.editing !== m.id ? h("div", { class: "tools" },
    !S.muted ? h("button", { class: "btn icon sm ghost", title: "Responder", "aria-label": "Responder", onclick: () => startReply(m) }, "↩") : null,
    own && !m.audioData && !m.poll ? h("button", { class: "btn icon sm ghost", title: "Editar", "aria-label": "Editar", onclick: () => { S.editing = m.id; renderMessages(); } }, iconEl("edit")) : null,
    canPin() ? h("button", { class: "btn icon sm ghost", title: S.pins && S.pins[m.id] ? "Desafixar" : "Fixar", "aria-label": "Fixar", onclick: () => (S.pins && S.pins[m.id] ? unpin(m.id) : pinMsg(m)) }, iconEl("pin")) : null,
    !own ? h("button", { class: "btn icon sm ghost", title: "Denunciar", "aria-label": "Denunciar", onclick: () => openReport(m) }, iconEl("flag")) : null,
    canDelete ? h("button", { class: "btn icon sm ghost danger", title: "Apagar", "aria-label": "Apagar", onclick: () => deleteMsg(m) }, iconEl("trash")) : null) : null;

  const quote = m.replyTo ? h("button", { class: "reply-quote", type: "button", onclick: () => jumpTo(m.replyTo.id) },
    h("b", null, m.replyTo.username), h("span", null, m.replyTo.text)) : null;
  const row = h("div", { class: "msg" + (own ? " own" : "") + (grouped ? " grouped" : " first") + (!own && mentionsMe(m.text) ? " mentioned" : ""), "data-id": m.id },
    av(m.userId, name, { size: "sm" }),
    h("div", { class: "col" },
      h("div", { class: "msg-head" }, h("span", { class: "who" }, name), h("span", { class: "when" }, timeHM(m.timestamp))),
      h("div", { class: "bubble" }, quote, body)),
    tools);
  // toque em telas sem hover mostra as ferramentas
  row.addEventListener("click", (e) => {
    if (e.target.closest("button,a,textarea,.vp")) return;
    if (e.target.closest(".avatar,.who")) { openProfile(m.userId); return; }
    const was = row.classList.contains("active");
    document.querySelectorAll(".msg.active").forEach((x) => x.classList.remove("active"));
    if (!was) row.classList.add("active");
  });
  return row;
}

const REPORT_REASONS = [["spam", "Spam ou flood"], ["abuse", "Assédio ou ofensa"], ["inappropriate", "Conteúdo impróprio"], ["other", "Outro motivo"]];
function openReport(m) {
  if (document.querySelector(".report-dlg")) return;
  let reason = "spam";
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const opts = REPORT_REASONS.map(([k, label]) => {
    const r = h("input", { type: "radio", name: "rp", value: k });
    if (k === reason) r.checked = true;
    r.addEventListener("change", () => { reason = k; });
    return h("label", { class: "mode-row" }, r, h("span", { class: "mode-text" }, h("b", null, label)));
  });
  const send = h("button", { class: "btn danger solid", type: "button" }, "Denunciar");
  send.addEventListener("click", async () => {
    send.disabled = true;
    try {
      await set(ref(db, `reports/${S.uid}_${m.id}`), {
        by: S.uid, byName: S.name, userId: m.userId, username: m.username || S.names[m.userId] || "?",
        text: m.audioData ? "🎙️ Mensagem de voz" : String(m.text || "").slice(0, 200),
        kind: S.room.type, room: roomKey(S.room), msgId: m.id, reason, at: serverTimestamp(),
      });
      toast("Denúncia enviada aos administradores.", "ok");
    } catch (e) {
      toast(/permission_denied/i.test(e.code + e.message) ? "Você já denunciou essa mensagem." : errText(e), "err");
    }
    close();
  });
  const ov = h("div", { class: "overlay report-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, "Denunciar mensagem"),
      h("p", null, `De ${m.username || "?"}: ${m.audioData ? "mensagem de voz" : String(m.text || "").slice(0, 80)}`),
      h("div", { class: "mode-list" }, opts),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), send)));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
}

function renderMessages() {
  const el = $("messages");
  const wasNear = nearBottom();
  const prevH = el.scrollHeight, prevTop = el.scrollTop;
  const nodes = [];
  const list = (S.msgs || []).filter((m) => !S.blocks[m.userId] && !(S.ignored[m.userId] && S.room.type !== "dm"));

  if (S.msgs === null) {
    [55, 35, 70, 45].forEach((w, i) => nodes.push(h("div", { class: "skeleton sk" + (i % 2 ? " own" : ""), style: `width:${w}%` })));
  } else if (S.error) {
    nodes.push(h("div", { class: "placeholder" }, h("div", { class: "big" }, iconEl("shield")), h("h3", null, "Não foi possível carregar"), h("div", null, "Sem permissão ou sem conexão. Verifique as regras do banco e recarregue.")));
  } else if (!list.length) {
    nodes.push(h("div", { class: "placeholder" }, h("div", { class: "big" }, iconEl("chat")), h("h3", null, "Nenhuma mensagem ainda"), h("div", null, "Seja o primeiro a escrever.")));
  } else {
    if (S.msgs.length >= S.limit) nodes.push(h("button", { class: "btn sm load-more", onclick: loadMore }, "Carregar mensagens anteriores"));
    let prev = null;
    for (const m of list) {
      const newDay = !prev || dayKey(prev.timestamp) !== dayKey(m.timestamp);
      if (newDay) nodes.push(h("div", { class: "day" }, dayLabel(m.timestamp)));
      const grouped = !newDay && prev.userId === m.userId && typeof m.timestamp === "number" && typeof prev.timestamp === "number" && m.timestamp - prev.timestamp < 5 * 60 * 1000;
      nodes.push(msgEl(m, grouped));
      prev = m;
    }
  }
  el.replaceChildren(...nodes);
  drawSeen();

  if (S.msgs === null) return;
  const last = list[list.length - 1];
  const lastId = last ? last.id : null;
  const incomingFromOther = last && S.lastId && lastId !== S.lastId && last.userId !== S.uid;
  S.lastId = lastId;

  if (S.stick) { setScroll(el.scrollHeight, false); S.stick = false; $("newPill").hidden = true; }
  else if (S.anchor) { setScroll(el.scrollHeight - prevH + prevTop, false); S.anchor = false; }
  else if (wasNear) { setScroll(el.scrollHeight, true); $("newPill").hidden = true; }
  else {
    setScroll(prevTop, false);
    if (incomingFromOther) $("newPill").hidden = false;
  }
}

function loadMore() {
  S.limit += 50; S.anchor = true;
  subscribeMessages();
}

async function saveEdit(m, text) {
  text = text.trim();
  if (!text) return toast("A mensagem não pode ficar vazia.", "err");
  if (text === m.text) { S.editing = null; return renderMessages(); }
  try {
    await update(ref(db, `${msgBase()}/${m.id}`), { text, editedAt: serverTimestamp() });
    S.editing = null; renderMessages();
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}

async function deleteMsg(m) {
  const ok = await confirmDialog({ title: "Apagar mensagem?", text: "Essa ação não pode ser desfeita.", ok: "Apagar", danger: true });
  if (!ok) return;
  try {
    if (S.room.type === "group" && m.userId !== S.uid) {
      const upd = { [`${msgBase()}/${m.id}`]: null };
      addLog(upd, S.room.id, "delete_message", { target: m.userId, targetName: m.username || S.names[m.userId] || "?", detail: snippet(m.text).slice(0, 60) });
      await update(ref(db), upd);
    } else await remove(ref(db, `${msgBase()}/${m.id}`));
    if (S.pins && S.pins[m.id] && canPin()) unpin(m.id, true);
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}

/* =====================  Regras do admin: links, palavras, aviso  ===================== */
const LINK_RE = /(https?:\/\/|www\.|[a-z0-9-]\.(com|net|org|br|io|gg|me|co|xyz|app|ly|tv|link|info|dev|site|online)(?![a-z0-9]))/i;
const escRe = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (w) => w.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function buildWords(list) {
  const ws = list.map(plain).filter((w) => w.length >= 2);
  if (!ws.length) { S.wordRe = S.wordReG = null; return; }
  const body = ws.map((w) => [...w].map(escRe).join("[\\u0300-\\u036f]*") + "[\\u0300-\\u036f]*").join("|");
  const src = `(?<![a-z0-9])(?:${body})(?![a-z0-9])`;
  S.wordRe = new RegExp(src, "i"); S.wordReG = new RegExp(src, "gi");
}
const hasBanned = (t) => !!(S.wordRe && S.wordRe.test(String(t || "").normalize("NFD")));
const maskWords = (t) => (S.wordReG ? String(t || "").normalize("NFD").replace(S.wordReG, (m) => "•".repeat(plain(m).length)) : t);
function blockedText(t) {
  if (S.restr.links && LINK_RE.test(t)) return "Um administrador não permite que você envie links.";
  if (!S.isAdmin && hasBanned(t)) return "Sua mensagem tem palavras não permitidas.";
  return "";
}
onValue(ref(db, "config/words"), (s) => { buildWords(Object.values(s.val() || {})); renderMessages(); }, () => {});
onValue(ref(db, "users"), (s) => {
  const v = s.val() || {}; S.hidden = {};
  for (const [u, x] of Object.entries(v)) if (x && x.hidden === true) S.hidden[u] = true;
  renderSide(); renderComposer();
}, () => {});
onValue(ref(db, "config/banner"), (s) => {
  const v = s.val(), bar = $("gBanner");
  let dismissed = null; try { dismissed = localStorage.getItem("chat_banner_dismissed"); } catch (e) { /* ignora */ }
  if (!v || !v.text || String(v.at) === dismissed) { bar.hidden = true; bar.replaceChildren(); return; }
  const warn = v.level === "warn";
  bar.className = "g-banner " + (warn ? "warn" : "info");
  bar.replaceChildren(
    h("span", { class: "notice-ic" }, iconEl(warn ? "alert" : "info")),
    h("div", { class: "notice-body" }, h("div", { class: "notice-title" }, warn ? "Atenção" : "Aviso da administração"), h("div", { class: "notice-text" }, v.text)),
    h("button", { class: "btn icon sm ghost", type: "button", "aria-label": "Dispensar aviso", onclick: () => { try { localStorage.setItem("chat_banner_dismissed", String(v.at)); } catch (e) { /* ignora */ } bar.hidden = true; } }, iconEl("x")));
  bar.hidden = false;
}, () => {});

/* =====================  Silenciar pessoa só para mim  ===================== */
async function toggleIgnore(uid, name) {
  try {
    const r = ref(db, `settings/${S.uid}/ignored/${uid}`);
    if (S.ignored[uid]) { await remove(r); toast(`${name} reativado.`, "ok"); }
    else { await set(r, true); toast(`${name} silenciado só para você. As mensagens dele somem dos grupos e do chat global.`, "ok", 6000); }
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}
onValue(ref(db, `settings/${S.uid}/ignored`), (s) => { S.ignored = s.val() || {}; renderSide(); renderMessages(); drawProfile(); }, () => {});

/* =====================  Rascunho por conversa  ===================== */
const draftKey = (k) => `chat_draft_${S.uid}_${k}`;
function saveDraft(text, k = roomKey(S.room)) {
  try { if (text && text.trim()) localStorage.setItem(draftKey(k), text); else localStorage.removeItem(draftKey(k)); } catch (e) { /* ignora */ }
}
function restoreDraft() {
  let t = "";
  try { t = localStorage.getItem(draftKey(roomKey(S.room))) || ""; } catch (e) { /* ignora */ }
  $("input").value = t; autosize();
}

/* =====================  Fundo, balões e fonte  ===================== */
const BACKGROUNDS = [
  ["none", "Padrão"], ["dots", "Pontos"], ["grid", "Grade"], ["aurora", "Aurora"], ["ocean", "Oceano"], ["forest", "Floresta"],
  ["sunset", "Pôr do sol"], ["rose", "Rosa"], ["violet", "Roxo"], ["graphite", "Grafite"], ["night", "Noite"], ["amoled", "Preto"], ["custom", "Cor"],
];
const CS_DEFAULT = { bg: "none", bgColor: "#2b2d31", density: "comfortable", font: "md" };
let CS = { ...CS_DEFAULT };
try { CS = { ...CS_DEFAULT, ...JSON.parse(localStorage.getItem("chat_style_" + S.uid) || "{}") }; } catch (e) { /* ignora */ }
function applyChatStyle(c = CS) {
  const root = document.documentElement;
  root.dataset.bg = c.bg; root.dataset.density = c.density; root.dataset.font = c.font;
  root.style.setProperty("--custom-bg", /^#[0-9a-fA-F]{6}$/.test(c.bgColor) ? c.bgColor : CS_DEFAULT.bgColor);
}
function copyCS(v) {
  const o = { ...CS_DEFAULT };
  if (v && BACKGROUNDS.some(([k]) => k === v.bg)) o.bg = v.bg;
  if (v && /^#[0-9a-fA-F]{6}$/.test(v.bgColor)) o.bgColor = v.bgColor;
  if (v && (v.density === "compact" || v.density === "comfortable")) o.density = v.density;
  if (v && ["sm", "md", "lg"].includes(v.font)) o.font = v.font;
  return o;
}
applyChatStyle();
onValue(ref(db, `settings/${S.uid}/chatStyle`), (s) => {
  CS = copyCS(s.val() || CS_DEFAULT); applyChatStyle();
  try { localStorage.setItem("chat_style_" + S.uid, JSON.stringify(CS)); } catch (e) { /* ignora */ }
}, () => {});
function openChatStyleDialog(host) {
  if (!host && document.querySelector(".cs-dlg")) return;
  const draft = { ...CS };
  const close = () => { applyChatStyle(CS); ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const bgBox = h("div", { class: "bg-grid" });
  const colorIn = h("input", { type: "color", value: draft.bgColor });
  const seg = (items, key) => {
    const box = h("div", { class: "seg" });
    const draw = () => box.replaceChildren(...items.map(([v, l]) => h("button", { type: "button", class: draft[key] === v ? "on" : "", onclick: () => { draft[key] = v; applyChatStyle(draft); draw(); } }, l)));
    draw(); return box;
  };
  const drawBg = () => bgBox.replaceChildren(...BACKGROUNDS.map(([k, l]) => h("button", { type: "button", class: "bg-opt" + (draft.bg === k ? " on" : ""), "data-bg": k, onclick: () => { draft.bg = k; applyChatStyle(draft); drawBg(); } },
    h("span", { class: "bg-sw", "data-bg": k, style: k === "custom" ? `--custom-bg:${draft.bgColor}` : "" }), l)));
  colorIn.addEventListener("input", () => { draft.bgColor = colorIn.value; draft.bg = "custom"; applyChatStyle(draft); drawBg(); });
  drawBg();
  const msg = h("div", { class: "form-msg", role: "status" });
  const save = h("button", { class: "btn primary", type: "button" }, "Salvar");
  save.addEventListener("click", async () => {
    save.disabled = true;
    try { await set(ref(db, `settings/${S.uid}/chatStyle`), draft); CS = { ...draft }; document.removeEventListener("keydown", onKey, true); ov.remove(); toast("Aparência salva.", "ok"); }
    catch (e) { console.error(e); msg.textContent = "Não foi possível salvar. Publique as regras novas."; save.disabled = false; }
  });
  let ov = h("div", { class: "overlay cs-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal appearance-modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, "Fundo e balões"),
      h("div", { class: "preset-title" }, "Fundo do chat"), bgBox,
      h("label", { class: "color-field" }, h("span", null, "Cor própria do fundo"), colorIn),
      h("div", { class: "preset-title" }, "Balões"), seg([["comfortable", "Confortável"], ["compact", "Compacto"]], "density"),
      h("div", { class: "preset-title" }, "Tamanho da letra"), seg([["sm", "Pequena"], ["md", "Normal"], ["lg", "Grande"]], "font"),
      msg, h("div", { class: "btns", style: "margin-top:14px" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), save)));
  if (host) { host.replaceChildren(...ov.firstChild.childNodes); ov = host; }
  else { document.addEventListener("keydown", onKey, true); document.body.append(ov); }
}

// uma única janela "Aparência": cores/temas prontos + fundo e balões (+ tema claro/escuro)
function openAppearanceHub(tab = "cores") {
  if (document.querySelector(".hub-dlg")) return;
  const panel = h("div"), tabs = h("div", { class: "tabs" });
  const hubClose = () => { applyThemeColors(S.appearance); applyChatStyle(CS); ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); hubClose(); } };
  panel.remove = hubClose;
  const draw = () => {
    tabs.replaceChildren(
      h("button", { class: tab === "cores" ? "on" : "", type: "button", onclick: () => { tab = "cores"; draw(); } }, "Cores e temas"),
      h("button", { class: tab === "fundo" ? "on" : "", type: "button", onclick: () => { tab = "fundo"; draw(); } }, "Fundo e balões"));
    applyThemeColors(S.appearance); applyChatStyle(CS);
    if (tab === "cores") openAppearanceDialog(panel); else openChatStyleDialog(panel);
  };
  const ov = h("div", { class: "overlay hub-dlg", onclick: (e) => { if (e.target === ov) hubClose(); } },
    h("div", { class: "modal appearance-modal", role: "dialog", "aria-modal": "true" },
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px" },
        h("h3", { style: "margin:0" }, "Aparência"),
        h("button", { class: "btn sm", type: "button", onclick: () => { toggleTheme(); draw(); } }, "Claro / escuro")),
      tabs, panel));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
  draw();
}
$("chatStyleBtn").addEventListener("click", () => { menuPop.hidden = true; openAppearanceHub("fundo"); });

/* =====================  Visto (só em conversas privadas)  ===================== */
S.peerSeen = 0; S.seenSent = {};
function markSeen() {
  if (S.room.type !== "dm" || document.visibilityState !== "visible" || !S.msgs || !S.msgs.length) return;
  const last = [...S.msgs].reverse().find((m) => m.userId !== S.uid);
  if (!last || S.seenSent[S.room.id] === last.id) return;
  S.seenSent[S.room.id] = last.id;
  set(ref(db, `privateMessages/${S.room.id}/seen/${S.uid}`), serverTimestamp()).catch(() => { delete S.seenSent[S.room.id]; });
}
function drawSeen() {
  document.querySelectorAll(".seen-mark").forEach((n) => n.remove());
  if (S.room.type !== "dm" || !S.msgs || !S.msgs.length) return;
  const last = S.msgs[S.msgs.length - 1];
  if (last.userId !== S.uid) return;
  const col = $("messages").querySelector(`[data-id="${CSS.escape(last.id)}"] .col`);
  if (!col) return;
  const seen = typeof last.timestamp === "number" && S.peerSeen >= last.timestamp;
  col.append(h("div", { class: "seen-mark" + (seen ? " on" : "") }, seen ? "Visto às " + timeHM(S.peerSeen) : "Enviado"));
}

/* =====================  Mensagens fixadas e enquetes  ===================== */
S.pins = {}; S.votes = {};
const pollEls = new Map();
let exKey = null, exUnsubs = [];
const pinPath = () => (S.room.type === "global" ? "globalPins" : `groupPins/${S.room.id}`);
const votePath = () => (S.room.type === "global" ? "pollVotes/global" : `pollVotes/group/${S.room.id}`);
const canPin = () => (S.room.type === "global" ? S.isAdmin : S.room.type === "group" && isGroupAdmin(S.room.id));
function subscribeRoomExtras() {
  const r = S.room, k = roomKey(r);
  if (k === exKey) return;
  exKey = k; exUnsubs.forEach((f) => f()); exUnsubs = [];
  S.pins = {}; S.votes = {}; S.peerSeen = 0; pollEls.clear(); drawPins();
  if (r.type === "dm") {
    exUnsubs.push(onValue(ref(db, `privateMessages/${r.id}/seen/${r.uid}`), (s) => { if (roomKey(S.room) !== k) return; S.peerSeen = Number(s.val()) || 0; drawSeen(); }, () => {}));
    return;
  }
  exUnsubs.push(onValue(ref(db, pinPath()), (s) => { if (roomKey(S.room) !== k) return; S.pins = s.val() || {}; drawPins(); renderMessages(); }, () => {}));
  exUnsubs.push(onValue(ref(db, votePath()), (s) => { if (roomKey(S.room) !== k) return; S.votes = s.val() || {}; refreshPolls(); }, () => {}));
}
async function pinMsg(m) {
  if (Object.keys(S.pins || {}).length >= 10) return toast("Limite de 10 mensagens fixadas. Desafixe alguma antes.", "err");
  try {
    await set(ref(db, `${pinPath()}/${m.id}`), { userId: m.userId, username: m.username || S.names[m.userId] || "?",
      text: m.audioData ? "🎙️ Mensagem de voz" : m.poll ? "📊 " + String(m.text || "").slice(0, 100) : String(m.text || "").replace(/\s+/g, " ").trim().slice(0, 120),
      at: serverTimestamp(), by: S.uid });
    toast("Mensagem fixada.", "ok");
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}
async function unpin(id, quiet) {
  try { await remove(ref(db, `${pinPath()}/${id}`)); if (!quiet) toast("Mensagem desafixada.", "ok"); }
  catch (e) { console.error(e); toast(errText(e), "err"); }
}
const pinList = () => Object.entries(S.pins || {}).map(([id, p]) => ({ id, ...p })).sort((a, b) => (b.at || 0) - (a.at || 0));
function drawPins() {
  const bar = $("pinBar"), list = pinList();
  bar.hidden = !list.length;
  if (!list.length) return bar.replaceChildren();
  const top = list[0];
  bar.replaceChildren(...[iconEl("pin"),
    h("button", { class: "pin-main", type: "button", onclick: () => jumpTo(top.id) }, h("b", null, "Fixada · " + top.username), h("span", null, top.text)),
    list.length > 1 ? h("button", { class: "btn sm ghost", type: "button", onclick: openPinList }, "Ver todas (" + list.length + ")") : null,
    canPin() ? h("button", { class: "btn icon sm ghost", type: "button", title: "Desafixar", "aria-label": "Desafixar", onclick: () => unpin(top.id) }, iconEl("x")) : null].filter(Boolean));
}
function openPinList() {
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const rows = pinList().map((p) => h("div", { class: "log-row pin-row" },
    h("button", { class: "pin-main", type: "button", onclick: () => { close(); jumpTo(p.id); } }, h("b", null, p.username), h("span", null, p.text)),
    canPin() ? h("button", { class: "btn icon sm ghost danger", type: "button", "aria-label": "Desafixar", onclick: () => { unpin(p.id); close(); } }, iconEl("x")) : null));
  const ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, "Mensagens fixadas"), h("div", { class: "group-log" }, rows),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Fechar"))));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
}

// enquetes
function pollOptions(m) { const o = m.poll && m.poll.options; return Array.isArray(o) ? o.filter((x) => x != null) : Object.values(o || {}); }
function fillPoll(el, m) {
  const opts = pollOptions(m), votes = S.votes[m.id] || {};
  const counts = opts.map(() => 0);
  let total = 0;
  for (const v of Object.values(votes)) { const i = Number(v); if (counts[i] !== undefined) { counts[i]++; total++; } }
  const mine = votes[S.uid] !== undefined ? Number(votes[S.uid]) : -1;
  const closed = m.poll.closed === true;
  const canClose = m.userId === S.uid || canPin();
  el.replaceChildren(
    h("div", { class: "poll-q" }, "📊 " + (m.text || "")),
    ...opts.map((t, i) => {
      const pct = total ? Math.round((counts[i] / total) * 100) : 0;
      return h("button", { class: "poll-opt" + (mine === i ? " mine" : ""), type: "button", disabled: closed || S.muted || null, onclick: () => votePoll(m, i, mine) },
        h("span", { class: "poll-fill", style: `width:${pct}%` }),
        h("span", { class: "poll-t" }, (mine === i ? "✓ " : "") + t),
        h("span", { class: "poll-n" }, `${counts[i]} · ${pct}%`));
    }),
    h("div", { class: "poll-foot" }, h("span", null, `${total} ${total === 1 ? "voto" : "votos"}${closed ? " · Encerrada" : ""}`),
      canClose && !closed ? h("button", { class: "btn sm ghost", type: "button", onclick: () => closePoll(m) }, "Encerrar") : null));
}
function refreshPolls() {
  for (const [id, e] of pollEls) { if (!e.el.isConnected) pollEls.delete(id); else fillPoll(e.el, e.m); }
}
async function votePoll(m, i, mine) {
  try {
    const r = ref(db, `${votePath()}/${m.id}/${S.uid}`);
    if (mine === i) await remove(r); else await set(r, String(i));
  } catch (e) { console.error(e); toast("Não foi possível votar. Essa enquete pode ter sido encerrada.", "err"); }
}
async function closePoll(m) {
  if (!(await confirmDialog({ title: "Encerrar enquete?", text: "Ninguém mais poderá votar.", ok: "Encerrar" }))) return;
  try { await set(ref(db, `${msgBase()}/${m.id}/poll/closed`), true); } catch (e) { console.error(e); toast(errText(e), "err"); }
}
async function sendPoll(q, options) {
  const why = blockedText([q, ...options].join(" "));
  if (why) { toast(why, "err"); return false; }
  if (slowBlocked()) return false;
  const base = msgBase(), data = { userId: S.uid, username: S.name, text: q, timestamp: serverTimestamp(), poll: { options } };
  try {
    const id = push(ref(db, base)).key;
    if (S.room.type === "group") await update(ref(db), { [`${base}/${id}`]: data, [`groupLast/${S.room.id}/${S.uid}`]: serverTimestamp() });
    else await update(ref(db), { [`${base}/${id}`]: data, [`globalLast/${S.uid}`]: serverTimestamp() });
    S.stick = true; return true;
  } catch (e) { console.error(e); toast(S.muted ? "Você está silenciado." : errText(e), "err"); return false; }
}
function openPollDialog() {
  if (document.querySelector(".poll-dlg")) return;
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const q = h("input", { class: "input", maxlength: "120", placeholder: "Pergunta da enquete", autocomplete: "off" });
  const box = h("div", { class: "poll-inputs" });
  const add = h("button", { class: "btn sm", type: "button" }, "Adicionar opção");
  const addOpt = () => { box.append(h("input", { class: "input", maxlength: "50", placeholder: "Opção " + (box.children.length + 1), autocomplete: "off" })); add.hidden = box.children.length >= 6; };
  add.addEventListener("click", addOpt); addOpt(); addOpt();
  const msg = h("div", { class: "form-msg", role: "alert" });
  const go = h("button", { class: "btn primary", type: "button" }, "Criar enquete");
  go.addEventListener("click", async () => {
    const question = q.value.trim(), options = [...box.children].map((i) => i.value.trim()).filter(Boolean);
    if (!question) return (msg.textContent = "Escreva a pergunta.");
    if (options.length < 2) return (msg.textContent = "Coloque pelo menos 2 opções.");
    go.disabled = true;
    if (await sendPoll(question, options)) close(); else go.disabled = false;
  });
  const ov = h("div", { class: "overlay poll-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, "Nova enquete"),
      h("div", { class: "field" }, q), box, h("div", { style: "margin:8px 0" }, add), msg,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), go)));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov); q.focus();
}
$("pollBtn").addEventListener("click", openPollDialog);

/* =====================  Perfil (modal) e relações  ===================== */
let pm = null;
function openProfile(uid) {
  if (S.hidden[uid] && uid !== S.uid && !S.isAdmin) return toast("Esse perfil não está disponível.", "info");
  closeProfile(); watchProfile(uid);
  const ov = h("div", { class: "overlay", onclick: (e) => { if (e.target === ov) closeProfile(); } });
  pm = { uid, ov };
  document.body.append(ov);
  drawProfile();
}
function closeProfile() { if (pm) { pm.ov.remove(); pm = null; } }

function drawProfile() {
  if (!pm) return;
  const uid = pm.uid, me = uid === S.uid, p = P[uid] || {};
  const name = me ? S.name : (S.names[uid] || "usuário");
  const b = (label, fn, cls = "") => h("button", { class: "btn " + cls, onclick: fn }, label);
  const bioEl = h("div", { class: "pc-bio", style: p.bio ? "" : "color:var(--muted)" });
  if (p.bio) bioEl.innerHTML = renderMarkdown(p.bio); else bioEl.textContent = "Sem bio.";
  const btns = [];
  if (me) btns.push(h("a", { class: "btn primary", href: "profile.html" }, "Editar perfil"));
  else if (S.blocks[uid]) btns.push(b("Desbloquear", () => unblockUser(uid), "primary"));
  else {
    if (S.friends[uid]) {
      btns.push(b("Conversar", () => { closeProfile(); openRoom({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: name }); }, "primary"));
      btns.push(b("Desfazer amizade", () => unfriend(uid, name), "danger"));
    } else if (S.sent.has(uid)) btns.push(h("button", { class: "btn", disabled: true }, "Solicitação enviada"));
    else btns.push(b("Adicionar amigo", () => sendRequest(uid), "primary"));
    btns.push(b(S.ignored[uid] ? "Reativar" : "Silenciar para mim", () => toggleIgnore(uid, name)));
    btns.push(b("Bloquear", () => blockUser(uid, name), "danger"));
  }
  btns.push(b("Fechar", closeProfile));
  const hh = hue(name);
  pm.ov.replaceChildren(h("div", { class: "modal pc" },
    h("div", { class: "pc-banner", style: bannerStyle(p.color, hh) }),
    h("div", { class: "pc-body" },
      h("div", { class: "pc-top" },
        av(uid, name, { size: "lg", online: dotOf(uid) }),
        p.status ? h("div", { class: "pc-status" }, p.status) : null),
      h("div", { class: "pc-name" }, name),
      h("div", { class: "pc-sub" }, presenceText(uid)),
      h("div", { class: "pc-box" }, h("div", { class: "pc-h" }, "Sobre mim"), bioEl)),
    h("div", { class: "btns pc-btns" }, btns)));
}

const leaveIfDm = (uid) => { if (S.room.type === "dm" && S.room.uid === uid) openRoom({ type: "global", id: "global", title: "Chat global" }); };

async function unfriend(uid, name) {
  if (!(await confirmDialog({ title: `Desfazer amizade com ${name}?`, text: "Vocês poderão se adicionar de novo depois.", ok: "Desfazer", danger: true }))) return;
  try {
    await update(ref(db), { [`users/${S.uid}/friends/${uid}`]: null, [`users/${uid}/friends/${S.uid}`]: null });
    S.sent.delete(uid); leaveIfDm(uid);
    toast("Amizade desfeita.", "ok");
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}
async function blockUser(uid, name) {
  if (!(await confirmDialog({ title: `Bloquear ${name}?`, text: "Vocês deixam de ser amigos. As mensagens dele somem para você e ele não poderá te enviar solicitações nem DMs.", ok: "Bloquear", danger: true }))) return;
  try {
    await update(ref(db), {
      [`blocks/${S.uid}/${uid}`]: true,
      [`users/${S.uid}/friends/${uid}`]: null,
      [`users/${uid}/friends/${S.uid}`]: null,
      [`friendRequests/${S.uid}/${uid}`]: null,
    });
    S.sent.delete(uid); leaveIfDm(uid);
    toast(`${name} foi bloqueado.`, "ok");
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}
async function unblockUser(uid) {
  try { await remove(ref(db, `blocks/${S.uid}/${uid}`)); toast("Usuário desbloqueado.", "ok"); }
  catch (e) { console.error(e); toast(errText(e), "err"); }
}

/* =====================  Composer  ===================== */
let sending = false;
let sendingVoice = false;
let voiceRecorder = null;
let voiceStream = null;
let voiceChunks = [];
let voiceStartedAt = 0;
let voiceTimer = null;
let voicePendingBlob = null;
let voicePendingDuration = 0;
let voiceRequestPending = false;
let voiceCancelled = false;
let voiceRoomBase = null;
const MAX_VOICE_SECONDS = 30;
// Clipes curtos para manter o Realtime Database leve no plano Spark.
const MAX_VOICE_BYTES = 160 * 1024;

function updateVoicePanel(text, showSend = false) {
  const panel = $("voicePanel");
  panel.hidden = !text;
  $("voicePanelText").textContent = text || "";
  $("voiceSend").hidden = !showSend;
}

function stopVoiceTimer() {
  if (voiceTimer) clearInterval(voiceTimer);
  voiceTimer = null;
}

function resetVoiceDraft() {
  stopVoiceTimer();
  if (voiceStream) voiceStream.getTracks().forEach((track) => track.stop());
  voiceStream = null;
  voiceRecorder = null;
  voiceChunks = [];
  voicePendingBlob = null;
  voicePendingDuration = 0;
  voiceRoomBase = null;
  voiceCancelled = false;
  updateVoicePanel("");
  const btn = $("voiceBtn");
  btn.classList.remove("recording");
  btn.replaceChildren(iconEl("mic"));
  btn.setAttribute("aria-label", "Gravar mensagem de voz");
  btn.title = "Gravar mensagem de voz";
  renderComposer();
}

function cancelVoiceDraft() {
  if (voiceRecorder && voiceRecorder.state !== "inactive") {
    voiceCancelled = true;
    stopVoiceTimer();
    try { voiceRecorder.stop(); } catch (e) { resetVoiceDraft(); }
    return;
  }
  resetVoiceDraft();
}

function stopVoiceRecording() {
  if (!voiceRecorder || voiceRecorder.state !== "recording") return;
  stopVoiceTimer();
  try { voiceRecorder.stop(); } catch (e) { console.error(e); cancelVoiceDraft(); }
}

/* modo lento */
const DEFAULT_PLACEHOLDER = $("input").placeholder;
let slowTimer = null, lastSlowWait = false;
function slowRemaining() {
  if (S.room.type === "global") {
    const gs = (S.cfg && S.cfg.slowMode) || 0;
    if (S.isAdmin || !gs || typeof S.globalLast !== "number") return 0;
    return Math.max(0, gs * 1000 - (Date.now() + S.offset - S.globalLast));
  }
  if (S.room.type !== "group" || isGroupAdmin(S.room.id)) return 0;
  const slow = Number(S.groups[S.room.id] && S.groups[S.room.id].settings && S.groups[S.room.id].settings.slowMode) || 0;
  if (!slow || typeof S.groupLast !== "number") return 0;
  return Math.max(0, slow * 1000 - (Date.now() + S.offset - S.groupLast));
}
function slowTick() {
  const rem = slowRemaining();
  const ph = rem > 0 ? `Modo lento: aguarde ${Math.ceil(rem / 1000)}s para enviar` : DEFAULT_PLACEHOLDER;
  if ($("input").placeholder !== ph) $("input").placeholder = ph;
  if (rem > 0 && !slowTimer) slowTimer = setInterval(slowTick, 500);
  if (rem <= 0 && slowTimer) { clearInterval(slowTimer); slowTimer = null; }
  if ((rem > 0) !== lastSlowWait) { lastSlowWait = rem > 0; renderComposer(); }
}
const slowBlocked = () => {
  const rem = slowRemaining();
  if (rem > 0) { toast(`Modo lento ativo: aguarde ${Math.ceil(rem / 1000)}s.`, "info"); return true; }
  return false;
};

function renderComposer() {
  const dmLost = S.room.type === "dm" && !S.friends[S.room.uid];
  const groupLost = S.room.type === "group" && !isGroupMember(S.room.id);
  const globalLocked = S.room.type === "global" && !S.isAdmin && !!(S.cfg && S.cfg.locked);
  const dmBlocked = S.room.type === "dm" && (!!S.restr.dms || (!!S.hidden[S.room.uid] && !S.isAdmin));
  const groupBlocked = S.room.type === "group" && !!S.restr.groups;
  const off = S.muted || dmLost || groupLost || globalLocked || dmBlocked || groupBlocked;
  const recording = !!voiceRecorder && voiceRecorder.state === "recording";
  const voiceLocked = voiceRequestPending || recording || !!voicePendingBlob || sendingVoice;
  $("input").disabled = off || voiceLocked;
  const slowWait = slowRemaining() > 0;
  $("sendBtn").disabled = off || voiceLocked || slowWait;
  $("emojiBtn").disabled = off || voiceLocked;
  $("pollBtn").hidden = S.room.type === "dm";
  $("pollBtn").disabled = off || voiceLocked;
  $("voiceBtn").disabled = off || !!S.restr.voice || sendingVoice || voiceRequestPending || (!!voicePendingBlob && !recording);
  $("voiceCancel").disabled = sendingVoice;
  $("voiceSend").disabled = off || sendingVoice || !voicePendingBlob || slowWait;
  $("voiceBtn").classList.toggle("recording", recording);
  const b = $("banner");
  b.hidden = !off;
  const bannerText = S.muted ? (S.mutedUntil > Date.now() + S.offset && !S.blockedFlag ? `Você está silenciado até ${timeHM(S.mutedUntil)}${dayKey(S.mutedUntil) !== dayKey(Date.now()) ? " de " + dayLabel(S.mutedUntil).toLowerCase() : ""}.` : "Você foi silenciado por um administrador e não pode enviar mensagens.") : S.room.type === "dm" && S.restr.dms ? "Um administrador bloqueou você de enviar mensagens privadas." : S.room.type === "group" && S.restr.groups ? "Um administrador bloqueou você de escrever em grupos." : dmBlocked ? "Esse usuário não pode receber mensagens." : dmLost ? "Vocês não são mais amigos. Não é possível enviar mensagens." : groupLost ? "Você não participa mais deste grupo." : globalLocked ? "O chat global está fechado para mensagens no momento." : "";
  b.className = "banner " + (/silenciado|bloqueou/.test(bannerText) ? "danger" : "warn");
  b.replaceChildren(h("span", { class: "notice-ic" }, iconEl(/silenciado|bloqueou/.test(bannerText) ? "alert" : "info")), h("div", { class: "notice-body" }, h("div", { class: "notice-title" }, /silenciado|bloqueou/.test(bannerText) ? "Envio bloqueado" : "Conversa indisponível"), h("div", { class: "notice-text" }, bannerText)));
  if (off && recording) cancelVoiceDraft();
}

async function startVoiceRecording() {
  if (voiceRequestPending || sendingVoice || voicePendingBlob || sending) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast("Este navegador não oferece suporte à gravação de áudio.", "err");
    return;
  }
  voiceRequestPending = true;
  const roomBase = msgBase();
  renderComposer();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, sampleRate: 48000, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (roomBase !== msgBase()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    voiceStream = stream;
    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]
      .find((type) => MediaRecorder.isTypeSupported(type));
    const recorderOptions = { audioBitsPerSecond: 32000 }; // Opus 32 kbps: voz clara, 30 s ≈ 120 KB (cabe no limite de 160 KB)
    if (mimeType) recorderOptions.mimeType = mimeType;
    voiceRecorder = new MediaRecorder(stream, recorderOptions);
    voiceChunks = [];
    voiceCancelled = false;
    voiceRoomBase = roomBase;
    voiceStartedAt = Date.now();
    const recorder = voiceRecorder;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size) voiceChunks.push(event.data);
    });
    recorder.addEventListener("stop", () => {
      stopVoiceTimer();
      if (voiceStream) voiceStream.getTracks().forEach((track) => track.stop());
      voiceStream = null;
      voiceRecorder = null;
      const cancelled = voiceCancelled;
      voiceCancelled = false;
      if (cancelled) {
        voiceChunks = [];
        voicePendingBlob = null;
        voicePendingDuration = 0;
        voiceRoomBase = null;
        updateVoicePanel("");
        $("voiceBtn").replaceChildren(iconEl("mic"));
        $("voiceBtn").setAttribute("aria-label", "Gravar mensagem de voz");
        $("voiceBtn").title = "Gravar mensagem de voz";
        renderComposer();
        return;
      }
      const blob = new Blob(voiceChunks, { type: recorder.mimeType || "audio/webm" });
      voiceChunks = [];
      const duration = Math.min(MAX_VOICE_SECONDS, Math.max(1, Math.round((Date.now() - voiceStartedAt) / 1000)));
      if (!blob.size || blob.size > MAX_VOICE_BYTES) {
        voiceRoomBase = null;
        updateVoicePanel("");
        toast(blob.size > MAX_VOICE_BYTES ? "O áudio ultrapassou o limite de 160 KB. Grave uma mensagem mais curta.": "A gravação ficou vazia. Tente novamente.", "err");
      } else if (voiceRoomBase !== msgBase()) {
        voiceRoomBase = null;
        updateVoicePanel("");
      } else {
        voicePendingBlob = blob;
        voicePendingDuration = duration;
        updateVoicePanel(`Áudio pronto · ${formatVoiceDuration(duration)}`, true);
      }
      $("voiceBtn").replaceChildren(iconEl("mic"));
      $("voiceBtn").setAttribute("aria-label", "Gravar mensagem de voz");
      $("voiceBtn").title = "Gravar mensagem de voz";
      renderComposer();
    });
    recorder.start(250);
    $("voiceBtn").replaceChildren(iconEl("stop"));
    $("voiceBtn").setAttribute("aria-label", "Parar gravação");
    $("voiceBtn").title = "Parar gravação";
    updateVoicePanel("Gravando · 0:00");
    voiceTimer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - voiceStartedAt) / 1000);
      updateVoicePanel(`Gravando · ${formatVoiceDuration(elapsed)}`);
      if (elapsed >= MAX_VOICE_SECONDS) stopVoiceRecording();
    }, 500);
  } catch (err) {
    console.error("Falha ao iniciar gravação:", err);
    toast(err?.name === "NotAllowedError" ? "Permita o acesso ao microfone para gravar." : "Não foi possível iniciar a gravação de áudio.", "err");
    resetVoiceDraft();
  } finally {
    voiceRequestPending = false;
    renderComposer();
  }
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("Não foi possível preparar o áudio."));
    reader.onerror = () => reject(reader.error || new Error("Falha ao ler o áudio."));
    reader.readAsDataURL(blob);
  });
}

async function sendVoice() {
  if (!voicePendingBlob || sendingVoice || !voiceRoomBase || voiceRoomBase !== msgBase()) return;
  if (slowBlocked()) return;
  const dmLost = S.room.type === "dm" && !S.friends[S.room.uid];
  const groupLost = S.room.type === "group" && !isGroupMember(S.room.id);
  if (S.muted || dmLost || groupLost) return toast(S.muted ? "Você está silenciado." : dmLost ? "Vocês não são mais amigos." : "Você não participa mais deste grupo.", "err");

  sendingVoice = true;
  const blob = voicePendingBlob;
  const duration = voicePendingDuration;
  const base = voiceRoomBase;
  const sentReply = S.reply ? { ...S.reply } : null;
  const messageRef = push(ref(db, base));
  renderComposer();
  try {
    const audioData = await blobToDataURL(blob);
    const data = {
      userId: S.uid,
      username: S.name,
      text: "🎙️ Mensagem de voz",
      timestamp: serverTimestamp(),
      audioData,
      audioDuration: duration,
    };
    if (sentReply) data.replyTo = sentReply;
    if (S.room.type === "group" && base === msgBase()) {
      await update(ref(db), { [`${base}/${messageRef.key}`]: data, [`groupLast/${S.room.id}/${S.uid}`]: serverTimestamp() });
    } else if (base === "messages") {
      await update(ref(db), { [`${base}/${messageRef.key}`]: data, [`globalLast/${S.uid}`]: serverTimestamp() });
    } else await set(messageRef, data);
    if (base === msgBase()) S.stick = true;
    if (sentReply && S.reply && S.reply.id === sentReply.id) { S.reply = null; drawReplyBar(); }
    resetVoiceDraft();
  } catch (err) {
    console.error("Falha ao enviar áudio:", err);
    toast(S.muted ? "Você está silenciado." : "Falha ao enviar. Verifique a conexão e as regras do Realtime Database.", "err");
  } finally {
    sendingVoice = false;
    renderComposer();
  }
}

$("voiceBtn").addEventListener("click", () => {
  if (voiceRecorder && voiceRecorder.state === "recording") stopVoiceRecording();
  else startVoiceRecording();
});
$("voiceCancel").addEventListener("click", cancelVoiceDraft);
$("voiceSend").addEventListener("click", sendVoice);

function autosize() {
  const t = $("input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 160) + "px";
  const n = t.value.length, c = $("count");
  c.textContent = n > 1500 ? `${n}/2000` : "";
  c.classList.toggle("warn", n > 1900);
}

async function send() {
  const input = $("input");
  const text = input.value.trim();
  if (!text || sending || input.disabled) return;
  const why = blockedText(text);
  if (why) return toast(why, "err");
  if (slowBlocked()) return;
  sending = true;
  const base = msgBase(), isGroup = S.room.type === "group", gid = S.room.id;
  input.value = ""; autosize(); saveDraft(""); typingOff(); S.stick = true;
  const data = { userId: S.uid, username: S.name, text, timestamp: serverTimestamp() };
  const sentReply = S.reply;
  if (sentReply) data.replyTo = { ...sentReply };
  S.reply = null; drawReplyBar(); hideMention();
  try {
    if (isGroup) {
      const id = push(ref(db, base)).key;
      await update(ref(db), { [`${base}/${id}`]: data, [`groupLast/${gid}/${S.uid}`]: serverTimestamp() });
    } else if (base === "messages") {
      const id = push(ref(db, base)).key;
      await update(ref(db), { [`${base}/${id}`]: data, [`globalLast/${S.uid}`]: serverTimestamp() });
    } else await push(ref(db, base), data);
  } catch (e) {
    console.error(e);
    input.value = text; autosize(); saveDraft(text); S.reply = sentReply; drawReplyBar();
    toast(S.muted ? "Você está silenciado." : errText(e), "err");
  } finally {
    sending = false; input.focus();
  }
}

/* responder */
const snippet = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 100);
const replyBar = h("div", { class: "reply-bar", hidden: true });
document.querySelector(".voice-panel").before(replyBar);
function startReply(m) {
  S.reply = { id: m.id, userId: m.userId, username: m.username || S.names[m.userId] || "?", text: snippet(m.text) || "(mensagem)" };
  drawReplyBar(); $("input").focus();
}
function drawReplyBar() {
  if (!S.reply) { replyBar.hidden = true; replyBar.replaceChildren(); return; }
  replyBar.hidden = false;
  replyBar.replaceChildren(
    h("div", { class: "rb-text" }, h("b", null, "Respondendo a " + S.reply.username), h("span", null, S.reply.text)),
    h("button", { class: "btn icon sm ghost", type: "button", "aria-label": "Cancelar resposta", onclick: () => { S.reply = null; drawReplyBar(); } }, iconEl("x")));
}
function jumpTo(id) {
  const n = $("messages").querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!n) return toast("Essa mensagem está fora do histórico carregado.", "info");
  n.scrollIntoView({ block: "center", behavior: "smooth" });
  n.classList.add("flash");
  setTimeout(() => n.classList.remove("flash"), 1500);
}

/* sugestões de @menção */
const mentionPop = h("div", { class: "mention-pop", hidden: true });
document.querySelector(".composer").prepend(mentionPop);
let mItems = [], mIndex = 0, mStart = -1;
function hideMention() { mentionPop.hidden = true; mItems = []; }
function updateMention() {
  const t = $("input");
  const before = t.value.slice(0, t.selectionStart);
  const m = /(^|\s)@([a-z0-9_]{0,20})$/i.exec(before);
  if (!m) return hideMention();
  mStart = t.selectionStart - m[2].length - 1;
  const q = m[2].toLowerCase();
  const pool = S.room.type === "dm" ? [S.names[S.room.uid]].filter(Boolean)
    : S.room.type === "group" ? Object.keys((S.groups[S.room.id] || {}).members || {}).map((uid) => S.names[uid]).filter(Boolean)
    : Object.keys(S.byName);
  mItems = pool.filter((n) => n !== S.name && n.startsWith(q))
    .sort((a, b) => (isOnline(S.byName[b]) - isOnline(S.byName[a])) || a.localeCompare(b)).slice(0, 6);
  if (!mItems.length) return hideMention();
  mIndex = 0; drawMention();
}
function drawMention() {
  mentionPop.replaceChildren(...mItems.map((n, i) => h("button", {
    type: "button", class: "mention-item" + (i === mIndex ? " on" : ""),
    onmousedown: (e) => { e.preventDefault(); pickMention(i); },
  }, av(S.byName[n], n, { size: "sm", online: dotOf(S.byName[n]) }), h("span", null, n))));
  mentionPop.hidden = false;
}
function pickMention(i) {
  const t = $("input"), n = mItems[i];
  if (!n) return;
  const pos = t.selectionStart;
  t.value = t.value.slice(0, mStart) + "@" + n + " " + t.value.slice(pos);
  const c = mStart + n.length + 2;
  t.setSelectionRange(c, c);
  hideMention(); autosize(); t.focus();
}

$("sendBtn").addEventListener("click", send);
$("input").addEventListener("keydown", (e) => {
  if (!mentionPop.hidden) {
    if (e.key === "ArrowDown") { e.preventDefault(); mIndex = (mIndex + 1) % mItems.length; drawMention(); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); mIndex = (mIndex - 1 + mItems.length) % mItems.length; drawMention(); return; }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mIndex); return; }
    if (e.key === "Escape") { e.preventDefault(); hideMention(); return; }
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
$("input").addEventListener("input", () => { autosize(); saveDraft($("input").value); $("input").value.trim() ? typingOn() : typingOff(); updateMention(); });
$("input").addEventListener("click", updateMention);

/* digitando... */
let typingRef = null, typingTimer = null, typingAt = 0;
function typingOn() {
  const r = ref(db, `${typingBase()}/${S.uid}`);
  const now = Date.now();
  const changed = !typingRef || typingRef.toString() !== r.toString();
  if (changed || now - typingAt > 2500) {
    if (changed && typingRef) remove(typingRef).catch(() => {});
    if (changed) onDisconnect(r).remove().catch(() => {});
    typingRef = r; typingAt = now;
    set(r, true).catch(() => {});
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(typingOff, 3500);
}
function typingOff() {
  clearTimeout(typingTimer);
  if (typingRef) { remove(typingRef).catch(() => {}); typingRef = null; }
}
window.addEventListener("blur", typingOff);
window.addEventListener("pagehide", typingOff);

/* emojis */
const EMOJIS = "😀 😂 🤣 😊 😍 😘 😎 🤔 😅 😢 😭 😡 👍 👎 👏 🙏 💪 🔥 ✨ 🎉 ❤️ 💔 💀 👀 🤝 🙌 😴 🤯 😬 🥳 😇 🤗".split(" ");
const pop = $("emojiPop");
pop.replaceChildren(...EMOJIS.map((e) => h("button", { type: "button", onclick: () => {
  const t = $("input"), s = t.selectionStart ?? t.value.length, en = t.selectionEnd ?? s;
  t.value = t.value.slice(0, s) + e + t.value.slice(en);
  t.focus(); t.setSelectionRange(s + e.length, s + e.length); autosize(); typingOn();
} }, e)));
const hideEmoji = () => { pop.hidden = true; };
$("emojiBtn").addEventListener("click", (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; });

/* =====================  Aparência personalizável  ===================== */
const DEFAULT_APPEARANCE = {
  dark: { primary: "#5865f2", secondary: "#4752c4" },
  light: { primary: "#5865f2", secondary: "#4752c4" },
};
function copyAppearance(value) {
  const out = { dark: {}, light: {} };
  for (const theme of ["dark", "light"]) for (const key of ["primary", "secondary"]) {
    const candidate = value?.[theme]?.[key];
    out[theme][key] = typeof candidate === "string" && /^#[0-9a-fA-F]{6}$/.test(candidate) ? candidate : DEFAULT_APPEARANCE[theme][key];
  }
  return out;
}
const PRESETS = [
  ["Padrão", "#5865f2", "#4752c4"], ["Oceano", "#0ea5e9", "#0369a1"], ["Floresta", "#22a06b", "#15704a"],
  ["Rosa", "#ec4899", "#be185d"], ["Pôr do sol", "#f97316", "#c2410c"], ["Roxo", "#8b5cf6", "#6d28d9"],
  ["Vermelho", "#ef4444", "#b91c1c"], ["Grafite", "#64748b", "#334155"],
];
function openAppearanceDialog(host) {
  const draft = copyAppearance(S.appearance);
  const save = h("button", { class: "btn primary", type: "button" }, "Salvar");
  const feedback = h("div", { class: "form-msg", role: "status" });
  const close = () => { applyThemeColors(S.appearance); overlay.remove(); };
  const preview = h("div", { class: "appearance-preview" },
    h("span", { class: "swatch", id: "appearancePrimarySwatch" }),
    h("span", { class: "swatch", id: "appearanceSecondarySwatch" }),
    h("span", null, "Prévia das cores principais e secundárias"));
  const colorInput = (theme, key, label) => {
    const field = h("label", { class: "color-field" }, h("span", null, label), h("input", { type: "color", value: draft[theme][key], "data-theme": theme, "data-color": key }));
    return field;
  };
  const themeCard = (theme, title) => h("section", { class: "appearance-theme" },
    h("h4", null, title), colorInput(theme, "primary", "Cor principal"), colorInput(theme, "secondary", "Cor secundária"));
  let overlay = h("div", { class: "overlay", onclick: (e) => { if (e.target === overlay) close(); } },
    h("div", { class: "modal appearance-modal", role: "dialog", "aria-modal": "true" },
      h("h3", null, "Cores e temas prontos"),
      h("p", null, "Escolha as cores principais do chat. Cada tema salva sua própria combinação, vinculada à sua conta."),
      h("div", { class: "preset-title" }, "Temas prontos"),
      h("div", { class: "preset-grid" }, PRESETS.map(([name, p1, p2]) => h("button", { class: "preset", type: "button", onclick: () => {
        for (const t of ["dark", "light"]) { draft[t].primary = p1; draft[t].secondary = p2; }
        overlay.querySelectorAll("input[type=color]").forEach((el) => { el.value = draft[el.dataset.theme][el.dataset.color]; });
        updatePreview(); applyThemeColors(draft);
      } }, h("span", { class: "preset-sw", style: `background:linear-gradient(135deg,${p1},${p2})` }), name))),
      h("div", { class: "preset-title" }, "Ou escolha as cores à mão"),
      h("div", { class: "appearance-grid" }, themeCard("dark", "Modo escuro"), themeCard("light", "Modo claro")),
      preview,
      h("div", { class: "btns", style: "justify-content:space-between" },
        h("button", { class: "btn ghost", type: "button", onclick: () => {
          Object.assign(draft.dark, DEFAULT_APPEARANCE.dark); Object.assign(draft.light, DEFAULT_APPEARANCE.light);
          overlay.querySelectorAll("input[type=color]").forEach((el) => { el.value = draft[el.dataset.theme][el.dataset.color]; });
          updatePreview(); applyThemeColors(draft);
        } }, "Restaurar padrão"),
        h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), save)), feedback));
  function updatePreview() {
    const root = overlay.querySelector(".appearance-preview");
    root.querySelectorAll(".swatch")[0].style.background = draft[document.documentElement.dataset.theme === "light" ? "light" : "dark"].primary;
    root.querySelectorAll(".swatch")[1].style.background = draft[document.documentElement.dataset.theme === "light" ? "light" : "dark"].secondary;
  }
  overlay.querySelectorAll("input[type=color]").forEach((el) => el.addEventListener("input", () => {
    draft[el.dataset.theme][el.dataset.color] = el.value;
    applyThemeColors(draft); updatePreview();
  }));
  save.addEventListener("click", async () => {
    save.disabled = true; feedback.textContent = "Salvando suas preferências...";
    try {
      await set(ref(db, `settings/${S.uid}/appearance`), draft);
      S.appearance = copyAppearance(draft); applyThemeColors(S.appearance);
      feedback.textContent = "Cores salvas na sua conta."; feedback.classList.add("ok");
      setTimeout(() => overlay.remove(), 650);
    } catch (e) {
      console.error("Falha ao salvar aparência:", e);
      feedback.textContent = "Não foi possível salvar. Verifique as regras de settings no Realtime Database.";
      save.disabled = false;
    }
  });
  if (host) { host.replaceChildren(...overlay.firstChild.childNodes); overlay = host; } else document.body.append(overlay);
  updatePreview();
}

/* =====================  Menu, gaveta, tema  ===================== */
const menuPop = $("menuPop");
$("menuBtn").addEventListener("click", (e) => { e.stopPropagation(); menuPop.hidden = !menuPop.hidden; });
document.addEventListener("click", (e) => {
  if (!menuPop.hidden && !menuPop.contains(e.target)) menuPop.hidden = true;
  if (!pop.hidden && !pop.contains(e.target)) hideEmoji();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { menuPop.hidden = true; hideEmoji(); closeDrawer(); closeProfile(); if (!e.defaultPrevented && S.reply) { S.reply = null; drawReplyBar(); } } });
$("themeBtn").addEventListener("click", toggleTheme);
$("appearanceBtn").addEventListener("click", () => { menuPop.hidden = true; openAppearanceHub("cores"); });
$("statusBtn").addEventListener("click", () => { menuPop.hidden = true; openStatusDialog(); });
updateStatusLabel();
const setAppH = () => document.documentElement.style.setProperty("--app-h", (window.visualViewport ? window.visualViewport.height : window.innerHeight) + "px");
setAppH();
window.addEventListener("resize", setAppH);
window.addEventListener("orientationchange", setAppH);
if (window.visualViewport) window.visualViewport.addEventListener("resize", () => { setAppH(); window.scrollTo(0, 0); });
$("logoutBtn").addEventListener("click", () => { typingOff(); logout(); });

const closeDrawer = () => $("app").classList.remove("drawer");
$("drawerBtn").addEventListener("click", () => $("app").classList.add("drawer"));
$("scrim").addEventListener("click", closeDrawer);

/* Redimensionar a barra lateral com mouse, toque ou teclado. */
const sidebarResizer = $("sidebarResizer");
function setSidebarWidth(width, persist = true) {
  const bounded = Math.max(240, Math.min(520, Math.round(width)));
  document.documentElement.style.setProperty("--sidebar-width", `${bounded}px`);
  sidebarResizer.setAttribute("aria-valuenow", String(bounded));
  if (persist) { try { localStorage.setItem("chat_sidebar_width", String(bounded)); } catch (_) {} }
}
const savedSidebarWidth = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"), 10) || 330;
setSidebarWidth(savedSidebarWidth, false);
let resizingSidebar = false;
sidebarResizer.addEventListener("pointerdown", (e) => {
  if (window.matchMedia("(max-width: 860px)").matches) return;
  resizingSidebar = true; document.body.classList.add("resizing-sidebar");
  sidebarResizer.setPointerCapture(e.pointerId); e.preventDefault();
});
sidebarResizer.addEventListener("pointermove", (e) => { if (resizingSidebar) setSidebarWidth(e.clientX); });
function finishSidebarResize() { resizingSidebar = false; document.body.classList.remove("resizing-sidebar"); }
sidebarResizer.addEventListener("pointerup", finishSidebarResize);
sidebarResizer.addEventListener("pointercancel", finishSidebarResize);
sidebarResizer.addEventListener("keydown", (e) => {
  const current = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"), 10) || 330;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setSidebarWidth(current + (e.key === "ArrowRight" ? 16 : -16)); }
  if (e.key === "Home") { e.preventDefault(); setSidebarWidth(240); }
  if (e.key === "End") { e.preventDefault(); setSidebarWidth(520); }
});

$("search").addEventListener("input", renderSide);
$("search").addEventListener("keydown", (e) => { if (e.key === "Escape") { $("search").value = ""; renderSide(); } });
$("newPill").addEventListener("click", () => { setScroll($("messages").scrollHeight, true); $("newPill").hidden = true; });
$("messages").addEventListener("scroll", () => { if (nearBottom()) $("newPill").hidden = true; }, { passive: true });

/* =====================  Listeners do banco  ===================== */
onValue(ref(db, "usernames"), (snap) => {
  S.byName = snap.val() || {};
  S.names = {};
  for (const [n, uid] of Object.entries(S.byName)) S.names[uid] = n;
  renderSide(); renderHeader(); if (!S.editing) renderMessages();
});

onValue(ref(db, "status"), (snap) => {
  S.status = snap.val() || {};
  renderSide(); renderHeader();
});

onValue(ref(db, `users/${S.uid}/friends`), (snap) => {
  S.friends = snap.val() || {};
  renderSide(); renderComposer();
});

let firstReq = true;
onValue(ref(db, `friendRequests/${S.uid}`), (snap) => {
  const prev = Object.keys(S.requests);
  S.requests = snap.val() || {};
  if (!firstReq) {
    const fresh = Object.keys(S.requests).filter((k) => !prev.includes(k));
    if (fresh.length) toast(`${S.names[fresh[0]] || "Alguém"} quer ser seu amigo.`, "info");
  }
  firstReq = false;
  renderSide();
});

function presenceData() {
  const d = { state: "online", last_changed: serverTimestamp() };
  const m = effMode();
  if (m !== "online") d.mode = m;
  return d;
}
function publishMode() {
  if (S.connected) set(ref(db, `status/${S.uid}`), presenceData()).catch(() => {});
  renderMe(); renderSide(); renderHeader(); updateStatusLabel();
}
function updateStatusLabel() { const el = $("statusLabel"); if (el) el.textContent = MODES[S.mode][0]; }
function setMode(k) {
  S.mode = k;
  try { localStorage.setItem("chat_mode_" + S.uid, k); } catch (e) { /* ignora */ }
  publishMode();
}
function openStatusDialog() {
  if (document.querySelector(".status-dlg")) return;
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const rows = Object.entries(MODES).map(([k, [label, desc]]) =>
    h("button", { class: "mode-row" + (S.mode === k ? " on" : ""), type: "button", onclick: () => { setMode(k); close(); } },
      h("span", { class: "mode-dot " + (k === "online" ? "on" : k) }),
      h("span", { class: "mode-text" }, h("b", null, label), h("small", null, desc))));
  const ov = h("div", { class: "overlay status-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, "Seu status"),
      h("div", { class: "mode-list" }, rows),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Fechar"))));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
}
// ausente automático após 5 min sem usar o app
const touchActive = () => { S.lastActive = Date.now(); if (S.idle) { S.idle = false; publishMode(); } };
["mousemove", "keydown", "pointerdown", "touchstart", "scroll"].forEach((ev) => document.addEventListener(ev, touchActive, { passive: true, capture: true }));
setInterval(() => {
  const idle = Date.now() - S.lastActive > 5 * 60 * 1000;
  if (idle !== S.idle) { S.idle = idle; if (S.mode === "online") publishMode(); else S.idle = idle; }
}, 30000);

// presença (onDisconnect é registrado ANTES de marcar online)
onValue(ref(db, ".info/connected"), (snap) => {
  S.connected = snap.val() === true;
  renderConn();
  if (S.connected) {
    const r = ref(db, `status/${S.uid}`);
    onDisconnect(r).set({ state: "offline", last_changed: serverTimestamp() })
      .then(() => set(r, presenceData()))
      .catch((e) => console.error("presença", e));
  }
});

// ban / logout forçado / silenciado
function recalcMuted(announce) {
  const was = S.muted;
  S.muted = S.blockedFlag || S.mutedUntil > Date.now() + S.offset;
  if (was !== S.muted) { renderComposer(); if (announce) toast(S.muted ? "Você foi silenciado." : "Você pode voltar a escrever.", S.muted ? "err" : "ok"); }
}
guardSession(S.uid, profile, (p) => {
  S.blockedFlag = !!p.isBlocked; S.mutedUntil = Number(p.mutedUntil) || 0;
  const rs = JSON.stringify(S.restr), nr = JSON.stringify(p.restrictions || {});
  S.restr = p.restrictions || {};
  recalcMuted(true);
  if (rs !== nr) { renderComposer(); toast("Suas permissões foram alteradas por um administrador.", "info"); }
});
setInterval(() => recalcMuted(true), 15000);

get(ref(db, `admins/${S.uid}`)).then((s) => {
  S.isAdmin = s.val() === true;
  $("adminLink").hidden = !S.isAdmin;
  renderMessages();
}).catch(() => {});

onValue(ref(db, `blocks/${S.uid}`), (snap) => { S.blocks = snap.val() || {}; renderSide(); renderMessages(); });
onValue(ref(db, `settings/${S.uid}/appearance`), (snap) => {
  S.appearance = copyAppearance(snap.val() || DEFAULT_APPEARANCE);
  applyThemeColors(S.appearance);
});
onValue(ref(db, ".info/serverTimeOffset"), (snap) => { S.offset = Number(snap.val()) || 0; });
document.addEventListener("visibilitychange", () => { markRead(); markSeen(); });
window.addEventListener("focus", markRead);
watchUserGroups();
watchProfile(S.uid);
const openPeer = () => { if (S.room.type === "dm") openProfile(S.room.uid); else if (S.room.type === "group") openGroupInfo(S.room.id); };
$("roomAvatar").addEventListener("click", openPeer);
$("roomTitle").addEventListener("click", openPeer);
$("groupSettingsBtn").addEventListener("click", () => { if (S.room.type === "group") openGroupSettings(S.room.id); });
$("me").addEventListener("click", () => openProfile(S.uid));

/* início */
renderMe(); renderHeader(); renderSide(); renderComposer(); restoreDraft();
subscribeMessages(); subscribeTyping();

/* =====================  Silenciar / notificações: ligações  ===================== */
$("muteBtn").addEventListener("click", openMuteDialog);
$("notifyBtn").addEventListener("click", () => { menuPop.hidden = true; openNotifyDialog(); });
onValue(ref(db, `settings/${S.uid}/mutes`), (snap) => { S.mutes = snap.val() || {}; renderSide(); drawMuteBtn(); }, () => {});
// silêncio por tempo vence sozinho: atualiza os ícones a cada minuto, se houver algum
setInterval(() => { if (Object.values(S.mutes).some((v) => typeof v === "number")) { renderSide(); drawMuteBtn(); } }, 60000);

// clique numa notificação do sistema: abre a conversa certa
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (ev) => {
    if (ev.data && ev.data.type === "open-room" && typeof ev.data.key === "string") { pendingOpen = ev.data.key; tryPendingOpen(); }
  });
}
{
  const q = new URLSearchParams(location.search).get("open");
  if (q) { pendingOpen = q; history.replaceState(null, "", location.pathname); setTimeout(() => { pendingOpen = null; }, 10000); }
}
// pede permissão uma única vez, com um toque do usuário (exigência dos navegadores)
setTimeout(() => {
  try {
    if ("Notification" in window && Notification.permission === "default" && !localStorage.getItem("chat_notify_asked")) {
      localStorage.setItem("chat_notify_asked", "1");
      toast("Quer ser avisado de mensagens novas? Toque aqui para ativar as notificações.", "info", 10000, () => { Notification.requestPermission().catch(() => {}); });
    }
  } catch (e) { /* ignora */ }
}, 5000);

async function handleJoin() {
  let code = null;
  try { code = localStorage.getItem("chat_join"); if (code) localStorage.removeItem("chat_join"); } catch (e) { /* ignora */ }
  if (!code) return;
  try {
    const inv = (await get(ref(db, `groupInvites/${code}`))).val();
    if (!inv || (inv.exp && inv.exp < Date.now() + S.offset)) return toast("Convite inválido ou expirado.", "err");
    const gid = inv.groupId, key = "g:" + gid;
    const already = (await get(ref(db, `userGroups/${S.uid}/${gid}`))).val() === true;
    if (!already) {
      if (!(await confirmDialog({ title: `Entrar no grupo "${inv.groupName}"?`, text: `Convite de ${inv.byName || "um administrador"}.`, ok: "Entrar" }))) return;
      await update(ref(db), { [`groups/${gid}/members/${S.uid}`]: true, [`joinCodes/${S.uid}/${gid}`]: code });
      await set(ref(db, `userGroups/${S.uid}/${gid}`), true);
      remove(ref(db, `joinCodes/${S.uid}/${gid}`)).catch(() => {});
      toast(`Você entrou em "${inv.groupName}".`, "ok");
    }
    let tries = 0;
    const t = setInterval(() => { if (openByKey(key) || ++tries > 20) clearInterval(t); }, 300);
  } catch (e) { console.error(e); toast("Não foi possível entrar no grupo.", "err"); }
}
handleJoin();
initExtras({ S, openRoom, jumpTo, loadMore, slowTick, renderComposer, openNotifyDialog, openMuteDialog, openAppearanceDialog: () => openAppearanceHub("cores"), openChatStyleDialog: () => openAppearanceHub("fundo") });
import {
  db, ref, set, push, update, remove, get, onValue, query, limitToLast,
  onDisconnect, serverTimestamp, loadSession, guardSession, logout, orderByKey, startAfter
} from "./firebase.js";
import {
  h, hue, hydrateIcons, iconEl, avatar, toast, confirmDialog, toggleTheme,
  timeHM, dayKey, dayLabel, renderMarkdown, resizeImage, applyThemeColors, installBackNavigation
} from "./ui.js";
import { initExtras } from "./extras.js";

const $ = (id) => document.getElementById(id);
hydrateIcons();
installBackNavigation();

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
  expandedGroups: {}, // grupos expandidos na barra lateral
  sideTab: "geral",    // aba da lateral: geral | conversas | grupos
  groupPeek: null,     // grupo aberto dentro da aba Grupos
  collapsedCategories: {}, // categorias recolhidas na visão de grupo
  uploadsCfg: { enabled: true, maxBytes: 5 * 1024 * 1024, allowExecutables: false },
  channelSeedAttempted: {},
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
  reactions: {},       // messageId -> uid -> emoji
  attachmentBusy: false,
  offset: 0,           // diferença entre relógio local e servidor
  unsubLast: null,
};

S.mode = "online"; S.idle = false; S.lastActive = Date.now();
try { const m = localStorage.getItem("chat_mode_" + user.uid); if (["online", "away", "dnd", "invisible"].includes(m)) S.mode = m; } catch (e) { /* ignora */ }
try { const st = localStorage.getItem("chat_side_tab_" + user.uid); if (["geral", "conversas", "grupos"].includes(st)) S.sideTab = st; } catch (e) { /* ignora */ }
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
const channelIdOf = (room) => room && room.type === "group" ? (room.channelId || "general") : "";
const msgBase = (room = S.room) => room.type === "global" ? "messages" : room.type === "group"
  ? (channelIdOf(room) === "general" ? `groupMessages/${room.id}` : `groupChannelMessages/${room.id}/${channelIdOf(room)}`)
  : `privateMessages/${room.id}/messages`;
const typingBase = (room = S.room) => room.type === "global" ? "typing/global" : room.type === "group" ? `groupTyping/${room.id}` : `privateMessages/${room.id}/typing`;
function groupChannels(group) {
  const source = group && group.channels && typeof group.channels === "object" ? group.channels : null;
  if (!source || !Object.keys(source).length) return [{ id: "general", name: "geral", categoryId: "basics", type: "text", position: 0, readOnly: false, legacy: true }];
  return Object.entries(source).map(([id, value]) => ({ id, ...value })).sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || String(a.name || "").localeCompare(String(b.name || "")));
}
function groupCategories(group) {
  const source = group && group.channelCategories && typeof group.channelCategories === "object" ? group.channelCategories : {};
  return Object.entries(source).map(([id, value]) => ({ id, ...value })).sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
}
function groupChannel(groupId, channelId) {
  const group = S.groups[groupId] || {};
  return groupChannels(group).find((channel) => channel.id === (channelId || "general")) || groupChannels(group)[0];
}
function makeDefaultChannels(uid) {
  const createdAt = Date.now();
  return {
    channelCategories: {
      basics: { name: "INFORMAÇÕES", position: 0, createdBy: uid, createdAt },
      study: { name: "ESTUDO E MÍDIA", position: 1, createdBy: uid, createdAt },
    },
    channels: {
      general: { name: "geral", categoryId: "basics", type: "text", position: 0, readOnly: false, createdBy: uid, createdAt },
      conversations: { name: "conversas", categoryId: "basics", type: "text", position: 1, readOnly: false, createdBy: uid, createdAt },
      media: { name: "mídia", categoryId: "study", type: "media", position: 0, readOnly: false, createdBy: uid, createdAt },
    },
  };
}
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
  uploads: (l) => `alterou o envio de arquivos (${l.detail || ""})`,
};
const SLOW_OPTIONS = [[0, "Desligado"], [5, "5 segundos"], [10, "10 segundos"], [30, "30 segundos"], [60, "1 minuto"], [300, "5 minutos"], [900, "15 minutos"], [3600, "1 hora"]];
const slowLabel = (sec) => (SLOW_OPTIONS.find(([v]) => v === sec) || [0, sec + "s"])[1].toLowerCase();

/* =====================  Uploads: limites e segurança  ===================== */
const UPLOAD_TIERS = [
  { key: "small", label: "Pequeno", bytes: 2 * 1024 * 1024 },
  { key: "medium", label: "Médio", bytes: 5 * 1024 * 1024 },
  { key: "large", label: "Grande", bytes: 7 * 1024 * 1024 },
];
const uploadTierLabel = (bytes) => (UPLOAD_TIERS.find((t) => t.bytes === Number(bytes)) || UPLOAD_TIERS[1]).label;
const MAX_UPLOAD_DATA = 9900000; // base64: margem segura para a string de 10 MB do Realtime Database
const DANGEROUS_EXT = new Set(["exe", "msi", "bat", "cmd", "com", "scr", "pif", "ps1", "vbs", "vbe", "wsf", "wsh", "jar", "apk", "dmg", "app", "deb", "rpm", "sh", "bash", "lnk", "reg"]);
const MIME_BY_EXT = {
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
  xml: "application/xml", html: "text/html", css: "text/css", js: "text/javascript",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
  zip: "application/zip", rar: "application/vnd.rar", "7z": "application/x-7z-compressed", gz: "application/gzip", tar: "application/x-tar",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  epub: "application/epub+zip", apk: "application/vnd.android.package-archive",
};
function extensionOf(name) {
  return (String(name || "").split(".").pop() || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
}
function normalizeUploadMime(file, ext) {
  const raw = String((file && file.type) || "").split(";")[0].trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(raw)) return raw;
  return MIME_BY_EXT[ext] || "application/octet-stream";
}
function uploadPolicy(groupId) {
  const cfg = S.uploadsCfg || {};
  if (cfg.enabled === false) return { allowed: false, reason: "O envio de arquivos está desativado pelo administrador do app." };
  if (S.restr.uploads) return { allowed: false, reason: "Um administrador bloqueou você de enviar arquivos." };
  const group = S.groups[groupId] || {};
  const g = (group.settings && group.settings.uploads) || {};
  if (g.enabled === false) return { allowed: false, reason: "Os administradores deste grupo desativaram o envio de arquivos." };
  if (g.adminOnly === true && !isGroupAdmin(groupId)) return { allowed: false, reason: "Somente administradores deste grupo podem enviar arquivos." };
  const globalBytes = Number(cfg.maxBytes) || UPLOAD_TIERS[1].bytes;
  const groupBytes = Number(g.maxBytes) || globalBytes;
  return { allowed: true, maxBytes: Math.min(globalBytes, groupBytes), allowExecutables: cfg.allowExecutables === true };
}
function fileKindLabel(ext, mime) {
  if (ext) return ext.toUpperCase().slice(0, 4);
  if (/^image\//.test(mime)) return "IMG";
  if (/^audio\//.test(mime)) return "AUD";
  if (/^video\//.test(mime)) return "VID";
  return "FILE";
}

/* =====================  Não lidas (estilo Discord)  ===================== */
// Guarda só a última mensagem lida de cada conversa neste navegador (grátis, sem escrita no banco).
const UN = {}; // chave da conversa -> { room, count, last, mentionCount, lastMentioner, off }
const roomKey = (r) => (r.type === "global" ? "global" : r.type === "group" ? `g:${r.id}:${channelIdOf(r)}` : "d:" + r.id);
const roomPath = (r) => msgBase(r);
const readStoreKey = (k) => `chat_read_${S.uid}_${k}`;
function getRead(k) {
  try {
    const current = localStorage.getItem(readStoreKey(k));
    if (current) return current;
    // Migra silenciosamente a posição lida dos grupos antes da divisão por canais.
    const match = /^g:(.+):general$/.exec(k);
    return match ? localStorage.getItem(readStoreKey(`g:${match[1]}`)) : null;
  } catch (e) { return null; }
}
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
    const before = [u.count, u.last, u.mentionCount, u.lastMentioner].join("|");
    if (roomKey(S.room) === k) {
      u.count = 0; u.last = null; u.mentionCount = 0; u.lastMentioner = null;
    } else {
      const inc = arr.filter((m) => m.userId !== S.uid && !isHidden(m.userId));
      const tagged = inc.filter((m) => mentionsMe(m.text));
      u.count = inc.length;
      u.last = inc.length ? previewOf(inc[inc.length - 1]) : null;
      u.mentionCount = tagged.length;
      u.lastMentioner = tagged.length ? (tagged[tagged.length - 1].username || S.names[tagged[tagged.length - 1].userId] || "Usuário") : null;
    }
    if (before !== [u.count, u.last, u.mentionCount, u.lastMentioner].join("|")) renderSide();
  }, () => { u.count = 0; u.last = null; u.mentionCount = 0; u.lastMentioner = null; });
}
function restartUnread(k) { const u = UN[k]; if (u) { u.count = 0; u.last = null; u.mentionCount = 0; u.lastMentioner = null; startUnread(u); } }
function syncUnread() {
  const want = new Map([["global", { type: "global", id: "global" }]]);
  for (const [id, group] of Object.entries(S.groups)) {
    for (const channel of groupChannels(group)) {
      const room = { type: "group", id, channelId: channel.id, channelName: channel.name, channelType: channel.type, title: group.name, photo: group.photo };
      want.set(roomKey(room), room);
    }
  }
  for (const uid of Object.keys(S.friends)) { const id = roomIdFor(S.uid, uid); want.set("d:" + id, { type: "dm", id }); }
  for (const [k, r] of want) if (!UN[k]) { UN[k] = { room: r, count: 0, last: null, mentionCount: 0, lastMentioner: null, off: null }; startUnread(UN[k]); }
  for (const k of Object.keys(UN)) if (!want.has(k)) { if (UN[k].off) UN[k].off(); delete UN[k]; }
}
function markRead() {
  if (document.visibilityState !== "visible" || !S.msgs || !S.msgs.length) return;
  const k = roomKey(S.room), latest = S.msgs[S.msgs.length - 1].id;
  const changed = getRead(k) !== latest;
  if (changed) setRead(k, latest);
  const u = UN[k];
  if (u && (changed || u.count || u.last || u.mentionCount)) {
    u.count = 0; u.last = null; u.mentionCount = 0; u.lastMentioner = null;
    // Reancora a consulta no último item lido para não reaparecerem menções antigas.
    startUnread(u);
    renderSide();
  }
}
function unreadView(key, fallback) {
  const u = UN[key];
  if (u && u.count > 0) return { desc: u.last, badge: h("span", { class: "badge", "aria-label": u.count + " mensagens não lidas" }, u.count > 99 ? "99+" : String(u.count)), mention: u.mentionCount > 0 };
  return { desc: fallback, badge: null, mention: !!(u && u.mentionCount > 0) };
}
function mentionIndicator(enabled) {
  return enabled ? h("span", { class: "badge mention-badge", title: "Você foi mencionado", "aria-label": "Você foi mencionado" }, "@") : null;
}

/* =====================  Silenciar e notificações  ===================== */
// Silenciar = a bolinha de não lidas continua, mas sem toast e sem aviso do sistema.
// Fica salvo na conta (settings/UID/mutes), então vale em todos os seus aparelhos.
const MUTE_OPTIONS = [["1 hora", 3600e3], ["8 horas", 8 * 3600e3], ["1 semana", 7 * 86400e3], ["Até eu reativar", true]];
const isMutedKey = (k) => {
  let v = S.mutes[k];
  if (v === undefined && /^g:.+:general$/.test(k)) v = S.mutes[k.replace(/:general$/, "")];
  return v === true || (typeof v === "number" && v > Date.now());
};
const muteIcon = (k) => (isMutedKey(k) ? h("span", { class: "mute-ind", title: "Silenciada" }, iconEl("bellOff")) : null);
async function setMute(k, value) {
  const r = ref(db, `settings/${S.uid}/mutes/${k}`);
  try { if (value == null) await remove(r); else await set(r, value); return true; }
  catch (e) { console.error(e); toast("Não foi possível salvar. Publique as regras novas do banco.", "err"); return false; }
}
function roomFromKey(k) {
  if (k === "global") return { type: "global", id: "global", title: "Chat global" };
  if (k.startsWith("g:")) {
    const [, gid, cid = "general"] = k.split(":");
    const g = S.groups[gid];
    if (!g) return null;
    const channel = groupChannel(gid, cid);
    return { type: "group", id: gid, channelId: channel.id, channelName: channel.name, channelType: channel.type, title: g.name, photo: g.photo };
  }
  if (k.startsWith("d:")) {
    const id = k.slice(2), uid = id.split("_").find((x) => x !== S.uid);
    return uid ? { type: "dm", id, uid, title: S.names[uid] || "Conversa" } : null;
  }
  return null;
}
function roomTitleFor(room) {
  if (room.type === "global") return "Chat global";
  if (room.type === "group") {
    const group = S.groups[room.id] || {};
    const channel = groupChannel(room.id, channelIdOf(room));
    return `${group.name || "Grupo"} · #${channel.name || "geral"}`;
  }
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
  const tagged = [...fresh].reverse().find((m) => m.userId !== S.uid && mentionsMe(m.text));
  const last = tagged || fresh[fresh.length - 1];
  const title = roomTitleFor(room);
  const what = last.audioData ? "🎙️ Mensagem de voz" : String(last.text || "").replace(/\s+/g, " ").trim().slice(0, 100);
  const who = room.type === "dm" ? "" : (last.username || "?") + ": ";
  const photo = room.type === "dm" ? (P[last.userId] || {}).photo : (room.type === "group" ? (S.groups[room.id] || {}).photo : null);
  if (tagged) {
    const body = `${title} · ${last.username || "Alguém"} mencionou você: ${what}`;
    if (document.visibilityState === "visible") toast(`Você foi mencionado em ${title} por ${last.username || "alguém"}.`, "mention", 6500, () => openByKey(k));
    else systemNotify("Você foi mencionado", body, k, photo);
    return;
  }
  const body = fresh.length > 1 ? `${fresh.length} novas mensagens · ${who}${what}` : who + what;
  if (document.visibilityState === "visible") toast(`${title} — ${body}`, "info", 5000, () => openByKey(k));
  else systemNotify(title, body, k, photo);
}

function openMuteDialog() {
  const room = S.room, k = roomKey(room), title = roomTitleFor(room);
  // Compatibilidade com o silenciamento antigo do grupo inteiro, migrado para o canal geral.
  const legacyGroupMute = room.type === "group" && channelIdOf(room) === "general" ? S.mutes[`g:${room.id}`] : undefined;
  const v = S.mutes[k] !== undefined ? S.mutes[k] : legacyGroupMute;
  const muted = isMutedKey(k);
  const until = v === true || typeof v !== "number" ? "até você reativar" : "até " + new Date(v).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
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
    const channel = groupChannel(r.id, channelIdOf(r));
    r.channelId = channel.id; r.channelName = channel.name; r.channelType = channel.type;
    $("roomTitle").textContent = `${name} · #${channel.name || "geral"}`;
    const slow = Number(g.settings && g.settings.slowMode) || 0;
    const kind = channel.type === "media" ? "Arquivos, links e materiais" : channel.readOnly ? "Somente leitura" : "Canal de texto";
    $("roomSub").textContent = `${kind} · ${members} ${members === 1 ? "membro" : "membros"}` + (slow ? ` · Modo lento: ${slowLabel(slow)}` : "");
    $("roomAvatar").replaceChildren(avatar(name, { photo: g.photo || r.photo }));
    document.title = `${name} · #${channel.name} — Chat`;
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
function unreadTabTotals() {
  const totals = { geral: 0, conversas: 0, grupos: 0, mentions: { geral: 0, conversas: 0, grupos: 0 } };
  for (const [key, u] of Object.entries(UN)) {
    if (!u || !u.count) continue;
    const bucket = key === "global" ? "geral" : key.startsWith("d:") ? "conversas" : key.startsWith("g:") ? "grupos" : null;
    if (!bucket) continue;
    totals[bucket] += u.count;
    if (u.mentionCount) totals.mentions[bucket] += u.mentionCount;
  }
  return totals;
}
function updateSideTabs() {
  const totals = unreadTabTotals();
  document.querySelectorAll("#sideTabs [data-side-tab]").forEach((btn) => {
    const tab = btn.dataset.sideTab;
    const on = S.sideTab === tab;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-selected", String(on));
    const badge = btn.querySelector(".side-tab-badge");
    if (!badge) return;
    const n = totals[tab] || 0;
    badge.hidden = !n;
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.classList.toggle("mention", !!(totals.mentions && totals.mentions[tab]));
  });
}
function setSideTab(tab) {
  if (!["geral", "conversas", "grupos"].includes(tab)) tab = "geral";
  S.sideTab = tab;
  if (tab === "grupos" && S.room.type === "group" && S.groups[S.room.id]) S.groupPeek = S.room.id;
  try { localStorage.setItem("chat_side_tab_" + S.uid, tab); } catch (e) { /* ignora */ }
  renderSide();
}
function groupUnreadSummary(groupId) {
  let count = 0, mention = false;
  for (const [key, u] of Object.entries(UN)) {
    if (!key.startsWith(`g:${groupId}:`) || !u || !u.count) continue;
    count += u.count;
    if (u.mentionCount) mention = true;
  }
  return { count, mention };
}
function badgeFor(count, label) {
  return count ? h("span", { class: "badge", "aria-label": `${count} ${label || "mensagens não lidas"}` }, count > 99 ? "99+" : String(count)) : null;
}
function renderSideSearch(queryText, out) {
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
}
function renderSideGeral(out) {
  out.push(secTitle("Chat geral"));
  const gv = unreadView("global", "Todos os usuários");
  out.push(h("button", { class: "item side-global" + (S.room.type === "global" ? " active" : "") + (gv.badge ? " unread" : "") + (gv.mention ? " mention-unread" : ""), onclick: () => openRoom({ type: "global", id: "global", title: "Chat global" }) },
    h("div", { class: "avatar", style: "background:var(--own)" }, iconEl("hash")),
    h("div", { class: "meta" }, h("div", { class: "title" }, "Chat global", muteIcon("global")), h("div", { class: "desc" }, gv.desc)), gv.badge));
  out.push(h("div", { class: "side-note" }, "Um espaço aberto para todos os usuários do app."));
}
function renderSideConversas(out) {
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
  out.push(secTitle("Conversas", fr.length));
  if (!fr.length) out.push(h("div", { class: "empty" }, "Busque um usuário acima para adicionar amigos."));
  for (const uid of fr) {
    const n = S.names[uid] || "usuário";
    const active = S.room.type === "dm" && S.room.uid === uid;
    const dv = unreadView("d:" + roomIdFor(S.uid, uid), (P[uid] || {}).status || presenceText(uid));
    out.push(h("button", { class: "item" + (active ? " active" : "") + (dv.badge ? " unread" : "") + (dv.mention ? " mention-unread" : ""), onclick: () => openRoom({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: n }) },
      av(uid, n, { online: dotOf(uid) }),
      h("div", { class: "meta" }, h("div", { class: "title" }, n, muteIcon("d:" + roomIdFor(S.uid, uid))), h("div", { class: "desc" }, dv.desc)), dv.badge));
  }
}
function renderSideGroupsList(out) {
  out.push(h("div", { class: "side-section-head" }, secTitle("Grupos", Object.keys(S.groups).length),
    h("button", { class: "btn icon sm ghost", type: "button", title: "Criar grupo", "aria-label": "Criar grupo", onclick: createGroupDialog }, iconEl("plus"))));
  const groups = Object.values(S.groups).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  if (!groups.length) out.push(h("div", { class: "empty" }, "Seus grupos aparecerão aqui. Crie um para começar."));
  for (const group of groups) {
    const active = S.room.type === "group" && S.room.id === group.id;
    const members = Object.keys(group.members || {}).length;
    const channels = groupChannels(group).length;
    const sum = groupUnreadSummary(group.id);
    const general = groupChannel(group.id, "general");
    out.push(h("button", { class: "group-card" + (active ? " active" : "") + (sum.count ? " unread" : ""), type: "button", onclick: () => { S.groupPeek = group.id; openRoom({ type: "group", id: group.id, channelId: "general", channelName: general.name, channelType: general.type, title: group.name, photo: group.photo }); } },
      avatar(group.name || "G", { photo: group.photo, size: "sm" }),
      h("div", { class: "meta" },
        h("div", { class: "title" }, group.name || "Grupo", muteIcon(`g:${group.id}:general`)),
        h("div", { class: "desc" }, `${members} ${members === 1 ? "membro" : "membros"} · ${channels} ${channels === 1 ? "canal" : "canais"}`)),
      mentionIndicator(sum.mention), badgeFor(sum.count, "mensagens não lidas no grupo")));
  }
}
function renderSideGroupDetail(out, group) {
  const members = Object.keys(group.members || {}).length;
  const channels = groupChannels(group);
  const categories = groupCategories(group);
  const admin = isGroupAdmin(group.id);
  const activeGroup = S.room.type === "group" && S.room.id === group.id;
  out.push(h("button", { class: "group-back", type: "button", onclick: () => { S.groupPeek = null; renderSide(); } },
    iconEl("back"), h("span", null, "Todos os grupos")));
  out.push(h("div", { class: "group-space" },
    h("div", { class: "group-space-main" },
      avatar(group.name || "G", { photo: group.photo, size: "sm" }),
      h("div", { class: "meta" },
        h("div", { class: "title" }, group.name || "Grupo", muteIcon(`g:${group.id}:general`)),
        h("div", { class: "desc" }, `${members} ${members === 1 ? "membro" : "membros"} · ${channels.length} ${channels.length === 1 ? "canal" : "canais"}`))),
    h("div", { class: "group-space-actions" },
      h("button", { class: "btn sm", type: "button", onclick: () => openGroupInfo(group.id) }, "Sobre"),
      admin ? h("button", { class: "btn icon sm ghost", type: "button", title: "Configurações do grupo", "aria-label": "Configurações do grupo", onclick: () => openGroupSettings(group.id) }, iconEl("settings")) : null)));
  out.push(h("div", { class: "side-section-head group-channels-head" },
    secTitle("Canais do grupo", channels.length),
    admin ? h("button", { class: "btn sm", type: "button", onclick: () => openChannelManager(group.id) }, iconEl("hash"), " Gerenciar") : null));
  const categoryIds = [...new Set(channels.map((c) => c.categoryId || "uncategorized"))];
  const ordered = categories.length ? categories.map((c) => c.id).filter((id) => categoryIds.includes(id)) : categoryIds;
  if (!channels.length) out.push(h("div", { class: "empty" }, "Nenhum canal criado ainda."));
  for (const categoryId of [...ordered, ...categoryIds.filter((id) => !ordered.includes(id))]) {
    const category = categories.find((c) => c.id === categoryId);
    const categoryName = category ? category.name : "CANAIS";
    const inCategory = channels.filter((c) => (c.categoryId || "uncategorized") === categoryId);
    const collapseKey = `${group.id}:${categoryId}`;
    const collapsed = !!S.collapsedCategories[collapseKey];
    out.push(h("button", { class: "channel-category-btn" + (collapsed ? " collapsed" : ""), type: "button", "aria-expanded": String(!collapsed), onclick: () => { S.collapsedCategories[collapseKey] = !collapsed; renderSide(); } },
      iconEl(categoryIcon(categoryName)), h("span", null, categoryName || "CANAIS"), collapsed ? h("small", { class: "cat-count" }, String(inCategory.length)) : null));
    if (collapsed) continue;
    for (const channel of inCategory) {
      const key = `g:${group.id}:${channel.id}`;
      const cv = unreadView(key, channel.type === "media" ? "Arquivos e links" : "Canal de texto");
      const isActive = activeGroup && channelIdOf(S.room) === channel.id;
      out.push(h("button", { class: "channel-item" + (isActive ? " active" : "") + (cv.badge ? " unread" : "") + (cv.mention ? " mention-unread" : ""), type: "button", onclick: () => openRoom({ type: "group", id: group.id, channelId: channel.id, channelName: channel.name, channelType: channel.type, title: group.name, photo: group.photo }) },
        h("span", { class: "channel-hash" }, channel.type === "media" ? iconEl("folder") : "#"),
        h("span", { class: "channel-name" }, channel.name), muteIcon(key), mentionIndicator(cv.mention), cv.badge));
    }
  }
}
function renderSide() {
  syncUnread();
  updateSideTabs();
  const queryText = $("search").value.trim();
  const out = [];
  if (queryText.length) renderSideSearch(queryText, out);
  else if (S.sideTab === "conversas") renderSideConversas(out);
  else if (S.sideTab === "grupos") {
    const group = S.groupPeek && S.groups[S.groupPeek];
    if (group) renderSideGroupDetail(out, group); else renderSideGroupsList(out);
  } else renderSideGeral(out);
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
    const group = { name, createdBy: S.uid, createdAt: serverTimestamp(), members: { [S.uid]: true }, admins: { [S.uid]: true }, ...makeDefaultChannels(S.uid) };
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

async function ensureGroupChannelDefaults(groupId) {
  const group = S.groups[groupId];
  if (!group || !isGroupAdmin(groupId)) throw new Error("Somente administradores podem preparar os canais.");
  const defaults = makeDefaultChannels(S.uid);
  const categories = { ...(group.channelCategories || {}) };
  const channels = { ...(group.channels || {}) };
  const updates = {};
  for (const [id, value] of Object.entries(defaults.channelCategories)) {
    if (!categories[id]) { categories[id] = value; updates[`groups/${groupId}/channelCategories/${id}`] = value; }
  }
  for (const [id, value] of Object.entries(defaults.channels)) {
    if (!channels[id]) { channels[id] = value; updates[`groups/${groupId}/channels/${id}`] = value; }
  }
  if (Object.keys(updates).length) {
    await update(ref(db), updates);
    S.groups[groupId] = { ...group, channelCategories: categories, channels };
    renderSide();
  }
  return S.groups[groupId];
}

const channelKeyFromName = (name) => String(name || "canal").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 22) || "canal";

function categoryIcon(name) {
  const n = String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/info|aviso|regra|sobre|novidade/.test(n)) return "info";
  if (/estud|curso|aula|escola|livro|leitura/.test(n)) return "book";
  if (/midia|arquivo|foto|imag|video|anexo|link/.test(n)) return "image";
  if (/bate|papo|conversa|chat|geral|social/.test(n)) return "chat";
  if (/jog|game|diversao|fun/.test(n)) return "bolt";
  const pool = ["star", "folder", "bolt", "pin", "hash"];
  let sum = 0; for (const ch of n) sum += ch.charCodeAt(0);
  return pool[sum % pool.length];
}
function openChannelManager(groupId) {
  const initialGroup = S.groups[groupId];
  if (!initialGroup || !isGroupAdmin(groupId)) return toast("Somente administradores podem gerenciar canais.", "err");
  const status = h("div", { class: "form-msg", role: "status" });
  const categoryList = h("div", { class: "channel-manager-list" });
  const channelList = h("div", { class: "channel-manager-list" });
  const close = () => ov.remove();
  const ov = h("div", { class: "overlay channel-manager-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal channel-manager-modal", role: "dialog", "aria-modal": "true" },
      h("div", { class: "channel-manager-head" }, h("div", null, h("h3", null, "Canais do grupo"), h("p", null, "Organize os espaços de conversa e estudo.")),
        h("button", { class: "btn icon sm ghost", type: "button", "aria-label": "Fechar", onclick: close }, iconEl("x"))),
      h("section", { class: "channel-manager-section" },
        h("div", { class: "channel-manager-section-head" }, h("b", null, "Categorias"), h("button", { class: "btn sm", type: "button", onclick: () => editChannelCategory(groupId, null, draw) }, iconEl("plus"), " Categoria")),
        categoryList),
      h("section", { class: "channel-manager-section" },
        h("div", { class: "channel-manager-section-head" }, h("b", null, "Canais"), h("button", { class: "btn sm primary", type: "button", onclick: () => editGroupChannel(groupId, null, draw) }, iconEl("plus"), " Canal")),
        channelList),
      status,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Concluir"))));

  function draw() {
    const group = S.groups[groupId] || {};
    const categories = groupCategories(group);
    const channels = groupChannels(group);
    categoryList.replaceChildren(...(categories.length ? categories.map((category) => h("div", { class: "channel-manager-row" },
      h("span", { class: "channel-category-chip" }, category.name || "Categoria"),
      h("button", { class: "btn icon sm ghost", type: "button", title: "Renomear categoria", "aria-label": "Renomear categoria", onclick: () => editChannelCategory(groupId, category, draw) }, iconEl("edit")))) : [h("div", { class: "empty" }, "Nenhuma categoria criada.")]));
    channelList.replaceChildren(...(channels.length ? channels.map((channel) => {
      const category = categories.find((item) => item.id === channel.categoryId);
      return h("div", { class: "channel-manager-row" },
        h("span", { class: "channel-kind" }, channel.type === "media" ? "▧" : "#"),
        h("div", { class: "channel-manager-meta" }, h("b", null, channel.name), h("small", null, `${category ? category.name : "Sem categoria"}${channel.readOnly ? " · Somente admins" : ""}`)),
        h("button", { class: "btn icon sm ghost", type: "button", title: "Editar canal", "aria-label": "Editar canal " + channel.name, onclick: () => editGroupChannel(groupId, channel, draw) }, iconEl("edit")));
    }) : [h("div", { class: "empty" }, "Nenhum canal criado.")]));
  }

  document.body.append(ov);
  status.textContent = "";
  ensureGroupChannelDefaults(groupId).then(draw).catch((error) => {
    console.error("Falha ao preparar canais:", error);
    status.textContent = "Não foi possível preparar os canais. Confira as regras atualizadas do Realtime Database.";
    draw();
  });
}

function editChannelCategory(groupId, category, onSaved) {
  const group = S.groups[groupId] || {};
  const input = h("input", { class: "input", maxlength: "28", value: category ? category.name : "", placeholder: "Ex.: INFORMAÇÕES", autocomplete: "off" });
  const message = h("div", { class: "form-msg", role: "alert" });
  const close = () => ov.remove();
  const save = h("button", { class: "btn primary", type: "button" }, category ? "Salvar" : "Criar categoria");
  const ov = h("div", { class: "overlay channel-editor-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, category ? "Renomear categoria" : "Nova categoria"),
      h("div", { class: "field" }, h("label", null, "Nome"), input), message,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), save)));
  save.addEventListener("click", async () => {
    const name = input.value.trim();
    if (name.length < 2 || name.length > 28) { message.textContent = "Use entre 2 e 28 caracteres."; return; }
    save.disabled = true; message.textContent = "Salvando...";
    try {
      if (category) await update(ref(db, `groups/${groupId}/channelCategories/${category.id}`), { name });
      else {
        const categories = groupCategories(group);
        const id = channelKeyFromName(name) + "-" + Math.random().toString(36).slice(2, 6);
        await set(ref(db, `groups/${groupId}/channelCategories/${id}`), { name, position: categories.length, createdBy: S.uid, createdAt: Date.now() });
      }
      close();
      const latest = (await get(ref(db, `groups/${groupId}`))).val(); if (latest) S.groups[groupId] = { id: groupId, ...latest };
      onSaved();
    } catch (e) { console.error(e); message.textContent = errText(e); save.disabled = false; }
  });
  document.body.append(ov); input.focus();
}

function editGroupChannel(groupId, channel, onSaved) {
  const group = S.groups[groupId] || {};
  const categories = groupCategories(group);
  const nameInput = h("input", { class: "input", maxlength: "24", value: channel ? channel.name : "", placeholder: "Ex.: livros-e-pdfs", autocomplete: "off" });
  const categorySelect = h("select", { class: "input" }, ...categories.map((category) => h("option", { value: category.id }, category.name)));
  if (channel) categorySelect.value = channel.categoryId || categories[0]?.id || "";
  const typeSelect = h("select", { class: "input" }, h("option", { value: "text" }, "Texto"), h("option", { value: "media" }, "Mídia e arquivos"));
  typeSelect.value = channel ? (channel.type || "text") : "text";
  const readOnly = h("input", { type: "checkbox" }); readOnly.checked = !!(channel && channel.readOnly);
  const message = h("div", { class: "form-msg", role: "alert" });
  const close = () => ov.remove();
  const save = h("button", { class: "btn primary", type: "button" }, channel ? "Salvar alterações" : "Criar canal");
  const ov = h("div", { class: "overlay channel-editor-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", null, channel ? "Editar canal" : "Novo canal"),
      h("div", { class: "field" }, h("label", null, "Nome do canal"), nameInput),
      h("div", { class: "field" }, h("label", null, "Categoria"), categorySelect),
      h("div", { class: "field" }, h("label", null, "Tipo"), typeSelect, h("span", { class: "hint" }, "Canais de mídia aceitam links, Markdown e PDF de até 1 MB por arquivo. Para documentos maiores, use um link externo.")),
      h("label", { class: "channel-readonly-option" }, readOnly, "Somente administradores podem enviar mensagens"),
      message, h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"), save)));
  save.addEventListener("click", async () => {
    const name = nameInput.value.trim();
    if (name.length < 2 || name.length > 24) { message.textContent = "Use entre 2 e 24 caracteres."; return; }
    if (!categorySelect.value || !categories.some((item) => item.id === categorySelect.value)) { message.textContent = "Crie uma categoria primeiro."; return; }
    save.disabled = true; message.textContent = "Salvando...";
    try {
      if (channel) {
        await update(ref(db, `groups/${groupId}/channels/${channel.id}`), { name, categoryId: categorySelect.value, type: typeSelect.value, readOnly: readOnly.checked });
      } else {
        const all = groupChannels(group);
        let id = channelKeyFromName(name);
        if (group.channels && group.channels[id]) id += "-" + Math.random().toString(36).slice(2, 6);
        await set(ref(db, `groups/${groupId}/channels/${id}`), { name, categoryId: categorySelect.value, type: typeSelect.value, position: all.length, readOnly: readOnly.checked, createdBy: S.uid, createdAt: Date.now() });
      }
      close();
      const latest = (await get(ref(db, `groups/${groupId}`))).val(); if (latest) S.groups[groupId] = { id: groupId, ...latest };
      renderSide(); onSaved();
    } catch (e) { console.error(e); message.textContent = errText(e); save.disabled = false; }
  });
  document.body.append(ov); nameInput.focus();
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
  const channelSummary = h("div", { class: "group-row" });
  const cfgMax = Number(S.uploadsCfg && S.uploadsCfg.maxBytes) || UPLOAD_TIERS[1].bytes;
  const up = (group.settings && group.settings.uploads) || {};
  let upMaxBytes = Math.min(Number(up.maxBytes) || cfgMax, cfgMax);
  const upEnabled = h("input", { type: "checkbox" }); upEnabled.checked = up.enabled !== false;
  const upAdminOnly = h("input", { type: "checkbox" }); upAdminOnly.checked = up.adminOnly === true;
  const upMax = h("select", { class: "input" }, ...UPLOAD_TIERS.map((t) => h("option", {
    value: String(t.bytes),
    disabled: t.bytes > cfgMax ? true : null,
  }, `${t.label} (${formatBytes(t.bytes)})${t.bytes > cfgMax ? " — acima do limite do app" : ""}`)));
  upMax.value = String(upMaxBytes);
  if (![...upMax.options].some((o) => o.value === upMax.value && !o.disabled)) upMax.value = String(cfgMax);
  const close = () => overlay.remove();
  const save = h("button", { class: "btn primary", type: "button" }, "Salvar configurações");
  const tabBar = h("div", { class: "tabs modal-tabs", role: "tablist", "aria-label": "Seções das configurações do grupo" });
  const body = h("div", { class: "group-modal-body" });
  const panels = {};
  const tabDefs = [["geral", "Geral"], ["membros", "Membros"], ["arquivos", "Arquivos"]];
  function showTab(key) {
    [...tabBar.querySelectorAll("button")].forEach((b) => {
      const on = b.dataset.groupTab === key;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    for (const [k, panel] of Object.entries(panels)) panel.hidden = k !== key;
    if (key === "geral") drawChannelSummary();
  }
  for (const [key, label] of tabDefs) {
    tabBar.append(h("button", { type: "button", role: "tab", "data-group-tab": key, class: key === "geral" ? "on" : "", "aria-selected": String(key === "geral"), onclick: () => showTab(key) }, label));
  }

  panels.geral = h("div", { class: "group-panel", "data-group-panel": "geral" },
    h("div", { class: "group-photo-row" }, photoPreview,
      h("button", { class: "btn sm", type: "button", onclick: () => fileInput.click() }, "Alterar imagem"),
      h("button", { class: "btn sm ghost", type: "button", onclick: () => { photo = null; photoPreview.replaceChildren(h("span", null, (group.name || "G")[0])); photoPreview.style.background = "var(--own)"; } }, "Remover"), fileInput),
    h("div", { class: "field" }, h("label", null, "Nome do grupo"), nameInput),
    h("div", { class: "field" }, h("label", null, "Modo lento"), slowSelect,
      h("span", { class: "hint" }, "Tempo mínimo entre mensagens de cada membro. Administradores não são limitados.")),
    h("div", { class: "field" }, h("label", null, "Canais"), channelSummary),
    h("div", { class: "field" }, h("label", null, "Link de convite"), inviteBox));
  panels.membros = h("div", { class: "group-panel", "data-group-panel": "membros", hidden: true },
    h("div", { class: "sec-title" }, "Membros e administradores"), membersBox,
    h("div", { class: "field" }, h("label", null, "Adicionar um amigo"), h("div", { class: "group-add-row" }, addSelect,
      h("button", { class: "btn sm", type: "button", id: "addGroupMemberBtn" }, "Adicionar"))));
  panels.arquivos = h("div", { class: "group-panel", "data-group-panel": "arquivos", hidden: true },
    h("p", { class: "hint" }, "Controle quem pode enviar arquivos nos canais de mídia. O limite do grupo nunca passa do teto definido pelo administrador do app."),
    h("label", { class: "group-upload-toggle" }, upEnabled, h("span", null, "Permitir envio de arquivos neste grupo")),
    h("div", { class: "field" }, h("label", null, "Tamanho máximo por arquivo"), upMax,
      h("span", { class: "hint" }, `Limite global do app: ${formatBytes(cfgMax)}.`)),
    h("label", { class: "group-upload-toggle" }, upAdminOnly, h("span", null, "Somente administradores podem enviar arquivos")),
    h("div", { class: "group-upload-warning" }, iconEl("alert"), h("span", null, "Executáveis e instaladores são bloqueados pelo app por padrão. O Firebase não verifica vírus: baixe apenas arquivos de pessoas que você conhece.")));
  body.append(panels.geral, panels.membros, panels.arquivos);

  const overlay = h("div", { class: "overlay", onclick: (e) => { if (e.target === overlay) close(); } },
    h("div", { class: "modal group-modal group-settings", role: "dialog", "aria-modal": "true", "aria-label": "Configurações do grupo" },
      h("div", { class: "group-modal-head" },
        h("div", null, h("h3", null, "Configurações do grupo"), h("p", null, group.name || "Grupo")),
        h("div", { class: "group-head-actions" },
          h("button", { class: "btn sm ghost", type: "button", onclick: () => openGroupLog(groupId) }, "Histórico"),
          h("button", { class: "btn icon sm ghost", type: "button", "aria-label": "Fechar", onclick: close }, iconEl("x")))),
      tabBar,
      body,
      h("div", { class: "group-modal-foot" }, message,
        h("div", { class: "btns" }, save))));

  function drawChannelSummary() {
    const channels = groupChannels(group);
    const categories = groupCategories(group);
    channelSummary.replaceChildren(
      h("span", { class: "grow" }, `${channels.length} ${channels.length === 1 ? "canal" : "canais"} · ${categories.length} ${categories.length === 1 ? "categoria" : "categorias"}`),
      h("button", { class: "btn sm", type: "button", onclick: () => openChannelManager(groupId) }, iconEl("hash"), " Gerenciar"));
  }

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
    if (name.length < 2 || name.length > 32) { message.textContent = "O nome precisa ter entre 2 e 32 caracteres."; showTab("geral"); return; }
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
    const chosenMax = Math.min(Number(upMax.value) || cfgMax, cfgMax);
    const oldUp = (group.settings && group.settings.uploads) || {};
    updates[`groups/${groupId}/settings/uploads/enabled`] = upEnabled.checked;
    updates[`groups/${groupId}/settings/uploads/maxBytes`] = chosenMax;
    updates[`groups/${groupId}/settings/uploads/adminOnly`] = upAdminOnly.checked;
    if (upEnabled.checked !== (oldUp.enabled !== false) || chosenMax !== Number(oldUp.maxBytes) || upAdminOnly.checked !== !!oldUp.adminOnly) {
      addLog(updates, groupId, "uploads", { detail: `${upEnabled.checked ? "ligado" : "desligado"}, ${formatBytes(chosenMax)}${upAdminOnly.checked ? ", só admins" : ""}` });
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
    if (!code) { inviteBox.replaceChildren(h("div", { class: "group-row" }, expSelect,
      h("button", { class: "btn sm primary", type: "button", onclick: () => changeInvite(true) }, "Criar link"))); return; }
    const link = h("input", { class: "input", readonly: true, value: linkFor(code) });
    link.addEventListener("focus", () => link.select());
    inviteBox.replaceChildren(link, h("div", { class: "group-row" }, expSelect,
      h("button", { class: "btn sm primary", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(link.value); toast("Link copiado.", "ok"); } catch (e) { link.select(); } } }, "Copiar"),
      h("button", { class: "btn sm", type: "button", onclick: () => changeInvite(true) }, "Novo"),
      h("button", { class: "btn sm danger", type: "button", onclick: () => changeInvite(false) }, "Desativar")));
  }
  drawInvite();
  refreshAddSelect(); drawMembers(); drawChannelSummary(); showTab("geral"); document.body.append(overlay);
  if (window.innerWidth > 860) nameInput.focus();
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
      h("div", { class: "btns group-info-btns" },
        isGroupAdmin(groupId) ? h("button", { class: "btn sm", type: "button", onclick: () => { close(); openGroupSettings(groupId); } }, "Configurações") : null,
        h("button", { class: "btn sm danger", type: "button", onclick: leave }, "Sair"),
        h("button", { class: "btn sm", type: "button", onclick: close }, "Fechar"))));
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
            S.room.title = value.name; S.room.photo = value.photo || null; renderHeader(); slowTick(); renderComposer();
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
  if (room.type === "group") {
    const channel = groupChannel(room.id, room.channelId || "general");
    room = { ...room, channelId: channel.id, channelName: channel.name, channelType: channel.type, title: (S.groups[room.id] || {}).name || room.title, photo: (S.groups[room.id] || {}).photo || room.photo };
    S.expandedGroups[room.id] = true;
  }
  S.sideTab = room.type === "global" ? "geral" : room.type === "dm" ? "conversas" : "grupos";
  if (room.type === "group") S.groupPeek = room.id;
  try { localStorage.setItem("chat_side_tab_" + S.uid, S.sideTab); } catch (e) { /* ignora */ }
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
    if (lastPrev && !isMutedKey(roomKey(room))) {
      const tagged = arr.filter((m) => m.id > lastPrev && m.userId !== S.uid && !isHidden(m.userId) && mentionsMe(m.text));
      if (tagged.length) {
        const lastMention = tagged[tagged.length - 1];
        toast(`${lastMention.username || "Alguém"} mencionou você em ${roomTitleFor(room)}.`, "mention", 6500);
      }
    }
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

const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
function reactionPath() {
  if (S.room.type === "global") return "globalReactions";
  if (S.room.type === "group") return `groupReactions/${S.room.id}/${channelIdOf(S.room)}`;
  return `privateReactions/${S.room.id}`;
}
function toggleReactionPicker(message, anchor) {
  document.querySelectorAll(".reaction-picker").forEach((node) => node.remove());
  const picker = h("div", { class: "reaction-picker", role: "group", "aria-label": "Escolher reação" },
    ...REACTION_EMOJIS.map((emoji) => h("button", { type: "button", title: emoji, "aria-label": "Reagir com " + emoji, onclick: async () => {
      const current = (S.reactions[message.id] || {})[S.uid];
      try {
        const target = ref(db, `${reactionPath()}/${message.id}/${S.uid}`);
        if (current === emoji) await remove(target); else await set(target, emoji);
      } catch (e) { console.error(e); toast("Não foi possível registrar a reação. Confira as regras do banco.", "err"); }
      picker.remove();
    } }, emoji)));
  anchor.parentElement.append(picker);
  const dismiss = (event) => { if (!picker.contains(event.target) && event.target !== anchor) { picker.remove(); document.removeEventListener("pointerdown", dismiss, true); } };
  document.addEventListener("pointerdown", dismiss, true);
}
function reactionStrip(message) {
  const items = S.reactions[message.id] || {};
  const counts = new Map();
  for (const [uid, emoji] of Object.entries(items)) {
    if (!REACTION_EMOJIS.includes(emoji)) continue;
    const item = counts.get(emoji) || { count: 0, mine: false };
    item.count += 1; if (uid === S.uid) item.mine = true;
    counts.set(emoji, item);
  }
  if (!counts.size) return null;
  const chips = [...counts.entries()].map(([emoji, info]) => h("button", {
    class: "reaction-chip" + (info.mine ? " mine" : ""), type: "button", title: `${info.count} reação(ões) · ${emoji}`,
    "aria-label": `${emoji}, ${info.count} reações`, onclick: async () => {
      try {
        const target = ref(db, `${reactionPath()}/${message.id}/${S.uid}`);
        const current = items[S.uid];
        if (current === emoji) await remove(target); else await set(target, emoji);
      } catch (e) { console.error(e); toast("Não foi possível alterar sua reação.", "err"); }
    }
  }, emoji, h("span", null, String(info.count))));
  return h("div", { class: "reaction-row" }, ...chips);
}

function findYouTubeVideo(text) {
  const urls = String(text || "").match(/https?:\/\/[^\s<>]+/gi) || [];
  for (const raw of urls) {
    try {
      const clean = raw.replace(/[),.!?]+$/, "");
      const url = new URL(clean);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      let id = "";
      if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] || "";
      else if (["youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"].includes(host)) {
        id = url.searchParams.get("v") || "";
        if (!id) id = (url.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/) || [])[1] || "";
      }
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return { id, url: `https://www.youtube.com/watch?v=${id}`, raw: clean };
    } catch (e) { /* URL inválida: ignora */ }
  }
  return null;
}
const ytTitles = new Map();
function youtubeCard(text, video = findYouTubeVideo(text)) {
  if (!video) return null;
  const titleEl = h("b", null, ytTitles.get(video.id) || "Vídeo do YouTube");
  if (!ytTitles.has(video.id)) {
    ytTitles.set(video.id, "");
    fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(video.url)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { const t = String((d && d.title) || "").trim(); if (t) { ytTitles.set(video.id, t); document.querySelectorAll(`[data-yt="${video.id}"] b`).forEach((el) => { el.textContent = t; }); } })
      .catch(() => { ytTitles.delete(video.id); });
  }
  const image = h("img", { src: `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`, alt: "Miniatura do vídeo do YouTube", loading: "lazy", decoding: "async", width: "320", height: "180", referrerpolicy: "no-referrer" });
  const thumb = h("div", { class: "youtube-thumb" },
    h("span", { class: "youtube-skeleton", "aria-hidden": "true" }),
    image,
    h("span", { class: "youtube-play" }, iconEl("play")));
  let attempts = 0;
  image.addEventListener("load", () => thumb.classList.add("loaded"));
  image.addEventListener("error", () => {
    if (attempts++ === 0) { image.src = `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`; return; }
    thumb.classList.add("no-thumb");
    image.remove();
  });
  return h("a", { class: "youtube-card", "data-yt": video.id, href: video.url, target: "_blank", rel: "noopener noreferrer nofollow", "aria-label": "Abrir vídeo no YouTube" },
    thumb,
    h("div", { class: "youtube-card-meta" },
      h("span", { class: "youtube-brand" }, "YouTube"),
      titleEl,
      h("span", { class: "youtube-cta" }, "Assistir", iconEl("external"))));
}
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  const num = (v, d) => v.toFixed(d).replace(".", ",");
  return n < 1024 ? `${num(n, 0)} B` : n < 1024 * 1024 ? `${num(n / 1024, 0)} KB` : `${num(n / 1024 / 1024, 1)} MB`;
}
async function fetchAttachmentFile(message, room = S.room) {
  const meta = message.attachment;
  const path = room.type === "dm" ? `privateMessages/${room.id}/attachments/${meta.id}` : `groupAttachments/${room.id}/${channelIdOf(room)}/${meta.id}`;
  const snap = await get(ref(db, path));
  const file = snap.val();
  if (!file || typeof file.data !== "string") throw new Error("Arquivo não encontrado ou sem permissão de acesso.");
  return file;
}
async function downloadGroupAttachment(message) {
  if (!["group", "dm"].includes(S.room.type) || !message.attachment || !message.attachment.id) return;
  const meta = message.attachment;
  try {
    const file = await fetchAttachmentFile(message);
    const [header, payload] = file.data.split(",", 2);
    const mime = (header.match(/^data:([^;]+)/) || [])[1] || meta.mime || "application/octet-stream";
    const binary = atob(payload || "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const link = document.createElement("a"); link.href = blobUrl; link.download = meta.name || "arquivo"; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  } catch (e) { console.error("Falha ao baixar anexo:", e); toast(e.message || "Não foi possível baixar o arquivo.", "err"); }
}

// Prévia de imagens: só aparece depois que o usuário aceita (por mensagem ou "sempre" para aquele remetente)
const IMG_PREVIEW_RE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;
const IMG_PREVIEW_MAX = 3 * 1024 * 1024;
const IMG_TRUST_KEY = "chat_img_trusted";
const imgCache = new Map();
function trustedImgSenders() { try { return JSON.parse(localStorage.getItem(IMG_TRUST_KEY) || "{}") || {}; } catch (e) { return {}; } }
function setImgTrust(uid, on) {
  try { const o = trustedImgSenders(); if (on) o[uid] = true; else delete o[uid]; localStorage.setItem(IMG_TRUST_KEY, JSON.stringify(o)); } catch (e) { /* ignora */ }
}
function attachmentPreview(message) {
  const meta = message.attachment;
  if (!meta || !IMG_PREVIEW_RE.test(meta.mime || "") || (Number(meta.size) || 0) > IMG_PREVIEW_MAX) return null;
  const sender = meta.uploadedBy || message.userId;
  const box = h("div", { class: "attachment-preview" });
  const show = async (remember) => {
    box.replaceChildren(h("span", { class: "attachment-preview-note" }, "Carregando imagem..."));
    try {
      let url = imgCache.get(meta.id);
      if (!url) {
        const file = await fetchAttachmentFile(message);
        if (!/^data:image\/(png|jpe?g|gif|webp|avif|bmp);/i.test(file.data)) throw new Error("Formato de imagem não suportado.");
        url = file.data; imgCache.set(meta.id, url);
      }
      if (remember) setImgTrust(sender, true);
      const img = h("img", { src: url, alt: meta.name || "Imagem enviada", loading: "lazy", decoding: "async" });
      box.replaceChildren(img);
      img.addEventListener("click", () => { const w = window.open(); if (w) { w.opener = null; w.document.write(`<title>${(meta.name || "Imagem").replace(/[<>&]/g, "")}</title><body style="margin:0;background:#111;display:grid;place-items:center;min-height:100vh"><img src="${url}" style="max-width:100%;max-height:100vh">`); w.document.close(); } });
    } catch (e) { box.replaceChildren(h("span", { class: "attachment-preview-note" }, e.message || "Não foi possível mostrar a imagem.")); }
  };
  if (sender === S.uid || trustedImgSenders()[sender]) { show(false); return box; }
  const who = S.names[sender] || message.username || "este usuário";
  box.append(h("button", { class: "btn sm", type: "button", onclick: () => show(false) }, iconEl("eye"), " Ver imagem"),
    h("button", { class: "btn sm ghost", type: "button", onclick: () => show(true) }, `Sempre ver de @${who}`));
  return box;
}
function attachmentCard(message) {
  const meta = message.attachment;
  if (!meta) return null;
  const ext = meta.ext || extensionOf(meta.name);
  const kind = fileKindLabel(ext, meta.mime);
  const typeLabel = ext ? ext.toUpperCase() : "Arquivo";
  return h("div", { class: "attachment-wrap" },
    h("div", { class: "attachment-card" },
      h("div", { class: "attachment-icon" }, kind),
      h("div", { class: "attachment-meta" }, h("b", null, meta.name || "Arquivo"), h("small", null, `${typeLabel} · ${formatBytes(meta.size)}`)),
      h("button", { class: "btn sm", type: "button", onclick: () => downloadGroupAttachment(message) }, iconEl("download"), " Baixar")),
    attachmentPreview(message));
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
    const yt = findYouTubeVideo(m.text);
    const ytOnly = !!(yt && !String(m.text || "").replace(yt.raw, "").trim());
    const md = h("div", { class: "md" });
    md.innerHTML = renderMarkdown(maskWords(ytOnly || m.attachment ? "" : m.text));
    decorateMentions(md);
    body = h("div", null, ytOnly || m.attachment ? null : md, youtubeCard(m.text, yt), attachmentCard(m), m.editedAt ? h("span", { class: "edited" }, "(editado)") : null);
  }

  const tools = S.editing !== m.id ? h("div", { class: "tools" },
    !S.muted ? h("button", { class: "btn icon sm ghost", title: "Reagir", "aria-label": "Adicionar reação", onclick: (e) => { e.stopPropagation(); toggleReactionPicker(m, e.currentTarget); } }, iconEl("smile")) : null,
    !S.muted ? h("button", { class: "btn icon sm ghost", title: "Responder", "aria-label": "Responder", onclick: () => startReply(m) }, "↩") : null,
    !S.muted ? h("button", { class: "btn icon sm ghost", title: "Encaminhar", "aria-label": "Encaminhar mensagem", onclick: () => openForwardDialog(m) }, iconEl("forward")) : null,
    own && !m.audioData && !m.poll ? h("button", { class: "btn icon sm ghost", title: "Editar", "aria-label": "Editar", onclick: () => { S.editing = m.id; renderMessages(); } }, iconEl("edit")) : null,
    canPin() ? h("button", { class: "btn icon sm ghost", title: S.pins && S.pins[m.id] ? "Desafixar" : "Fixar", "aria-label": "Fixar", onclick: () => (S.pins && S.pins[m.id] ? unpin(m.id) : pinMsg(m)) }, iconEl("pin")) : null,
    !own ? h("button", { class: "btn icon sm ghost", title: "Denunciar", "aria-label": "Denunciar", onclick: () => openReport(m) }, iconEl("flag")) : null,
    canDelete ? h("button", { class: "btn icon sm ghost danger", title: "Apagar", "aria-label": "Apagar", onclick: () => deleteMsg(m) }, iconEl("trash")) : null) : null;

  const isForwarded = !!(m.replyTo && m.replyTo.id === "__forwarded__");
  const quote = isForwarded
    ? h("div", { class: "forwarded-label" }, iconEl("forward"), h("span", null, "Encaminhada de "), h("b", null, "@" + m.replyTo.username))
    : m.replyTo ? h("button", { class: "reply-quote", type: "button", onclick: () => jumpTo(m.replyTo.id) },
      h("b", null, m.replyTo.username), h("span", null, m.replyTo.text)) : null;
  const taggedMe = !own && mentionsMe(m.text);
  const row = h("div", { class: "msg" + (own ? " own" : "") + (grouped ? " grouped" : " first") + (taggedMe ? " mentioned" : ""), "data-id": m.id },
    av(m.userId, name, { size: "sm" }),
    h("div", { class: "col" },
      h("div", { class: "msg-head" }, h("span", { class: "who" }, name), h("span", { class: "when" }, timeHM(m.timestamp)), taggedMe ? h("span", { class: "mention-mark", title: "Você foi mencionado" }, iconEl("atSign"), "Você") : null),
      h("div", { class: "bubble" }, quote, body), reactionStrip(m)),
    tools);
  // toque em telas sem hover mostra as ferramentas; toque longo abre as reações
  let pressTimer = null, pressFired = false, pressX = 0, pressY = 0;
  const clearPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
  row.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || e.target.closest("button,a,textarea,.vp")) return;
    clearPress();
    pressX = e.clientX; pressY = e.clientY;
    pressTimer = setTimeout(() => {
      pressTimer = null; pressFired = true;
      document.querySelectorAll(".msg.active").forEach((x) => x.classList.remove("active"));
      row.classList.add("active");
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_) { /* ignora */ } }
      const reactBtn = row.querySelector('.tools button[title="Reagir"]');
      if (reactBtn && !S.muted) toggleReactionPicker(m, reactBtn);
    }, 450);
  });
  row.addEventListener("pointerup", clearPress);
  row.addEventListener("pointercancel", clearPress);
  row.addEventListener("pointermove", (e) => { if (pressTimer && Math.abs(e.clientX - pressX) + Math.abs(e.clientY - pressY) > 10) clearPress(); });
  row.addEventListener("click", (e) => {
    if (pressFired) { pressFired = false; return; }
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
    if (S.room.type === "group") {
      const upd = { [`${msgBase()}/${m.id}`]: null };
      if (m.attachment && m.attachment.id) {
        upd[`groupAttachments/${S.room.id}/${channelIdOf(S.room)}/${m.attachment.id}`] = null;
      }
      if (m.userId !== S.uid) {
        addLog(upd, S.room.id, "delete_message", { target: m.userId, targetName: m.username || S.names[m.userId] || "?", detail: snippet(m.text).slice(0, 60) });
      }
      await update(ref(db), upd);
    } else if (S.room.type === "dm" && m.attachment && m.attachment.id) {
      await update(ref(db), { [`${msgBase()}/${m.id}`]: null, [`privateMessages/${S.room.id}/attachments/${m.attachment.id}`]: null });
    } else await remove(ref(db, `${msgBase()}/${m.id}`));
    if (S.pins && S.pins[m.id] && canPin()) unpin(m.id, true);
  } catch (e) { console.error(e); toast(errText(e), "err"); }
}


/* =====================  Encaminhar mensagens  ===================== */
function forwardedTextFor(m) {
  if (m.audioData) return "🎙️ Mensagem de voz";
  if (m.poll) {
    const opts = pollOptions(m);
    const lines = opts.map((option, i) => `${i + 1}. ${String(option)}`);
    return [`📊 Enquete: ${String(m.text || "").trim()}`, ...lines, m.poll.closed ? "Enquete encerrada." : ""].filter(Boolean).join("\n").slice(0, 2000);
  }
  return String(m.text || "").trim().slice(0, 2000);
}

function forwardTargets() {
  const targets = [{ type: "global", id: "global", title: "Chat global", subtitle: "Todos os usuários" }];
  for (const group of Object.values(S.groups || {}).sort((a, b) => (a.name || "").localeCompare(b.name || ""))) {
    for (const channel of groupChannels(group)) targets.push({ type: "group", id: group.id, channelId: channel.id, channelName: channel.name, channelType: channel.type, title: group.name || "Grupo", subtitle: `#${channel.name} · ${Object.keys(group.members || {}).length} membros`, photo: group.photo });
  }
  for (const uid of Object.keys(S.friends || {}).sort((a, b) => (S.names[a] || "").localeCompare(S.names[b] || ""))) {
    targets.push({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: S.names[uid] || "Usuário", subtitle: "Conversa privada" });
  }
  return targets.filter((target) => roomKey(target) !== roomKey(S.room));
}

async function forwardMessageTo(message, target) {
  if (S.muted) throw new Error("Você está silenciado e não pode encaminhar mensagens.");
  if (target.type === "dm") {
    if (!S.friends[target.uid]) throw new Error("Essa conversa não está mais disponível.");
    if (S.restr.dms || isHidden(target.uid) || (S.hidden[target.uid] && !S.isAdmin)) throw new Error("Você não pode enviar mensagens para esse usuário.");
  }
  if (target.type === "group") {
    if (!isGroupMember(target.id)) throw new Error("Você não participa mais desse grupo.");
    if (S.restr.groups) throw new Error("Um administrador bloqueou seu envio em grupos.");
    const channel = groupChannel(target.id, target.channelId || "general");
    if (channel.readOnly && !isGroupAdmin(target.id)) throw new Error("Esse canal permite mensagens somente de administradores.");
    if (message.attachment) {
      if (channel.type !== "media") throw new Error("Em grupos, arquivos só podem ser encaminhados para canais de mídia.");
      const policy = uploadPolicy(target.id);
      if (!policy.allowed) throw new Error(policy.reason);
      if ((Number(message.attachment.size) || 0) > policy.maxBytes) throw new Error(`O limite do canal de destino é ${formatBytes(policy.maxBytes)} por arquivo.`);
      if (!policy.allowExecutables && DANGEROUS_EXT.has(String(message.attachment.ext || "").toLowerCase())) throw new Error("Arquivos executáveis estão bloqueados no destino.");
    }
  } else if (message.attachment && target.type === "global") {
    throw new Error("Arquivos não podem ser encaminhados para o chat global.");
  } else if (message.attachment) {
    const policy = uploadPolicy("");
    if (!policy.allowed) throw new Error(policy.reason);
    if ((Number(message.attachment.size) || 0) > policy.maxBytes) throw new Error(`O limite de envio é ${formatBytes(policy.maxBytes)} por arquivo.`);
    if (!policy.allowExecutables && DANGEROUS_EXT.has(String(message.attachment.ext || "").toLowerCase())) throw new Error("Arquivos executáveis estão bloqueados.");
  }
  if (target.type === "global" && !S.isAdmin) {
    const cfgSnap = await get(ref(db, "config/global"));
    const cfg = cfgSnap.val() || {};
    if (cfg.locked) throw new Error("O chat global está fechado para mensagens.");
  }

  const text = message.attachment ? `📎 ${String(message.attachment.name || "arquivo").slice(0, 100)}` : forwardedTextFor(message);
  if (!text) throw new Error("Esta mensagem não possui conteúdo para encaminhar.");
  const blocked = blockedText(text);
  if (blocked) throw new Error(blocked);
  if (message.audioData && S.restr.voice) throw new Error("Um administrador bloqueou o envio de mensagens de voz.");

  const source = message.replyTo && message.replyTo.id === "__forwarded__"
    ? message.replyTo
    : { userId: message.userId, username: message.username || S.names[message.userId] || "Usuário", text };
  const data = {
    userId: S.uid,
    username: S.name,
    text,
    timestamp: serverTimestamp(),
    replyTo: {
      id: "__forwarded__",
      userId: String(source.userId || message.userId || ""),
      username: String(source.username || "Usuário").slice(0, 20),
      text: snippet(source.text || text) || "(mensagem)",
    },
  };
  if (message.audioData) {
    data.audioData = message.audioData;
    data.audioDuration = Number(message.audioDuration) || 1;
  }
  let attachmentWrites = {};
  if (message.attachment) {
    const srcFile = await fetchAttachmentFile(message);
    const destPath = target.type === "dm" ? `privateMessages/${target.id}/attachments` : `groupAttachments/${target.id}/${target.channelId || "general"}`;
    const newId = push(ref(db, destPath)).key;
    const a = message.attachment;
    data.attachment = { id: newId, name: a.name, mime: a.mime, ext: a.ext, size: a.size, uploadedBy: S.uid };
    attachmentWrites[`${destPath}/${newId}`] = { name: srcFile.name, mime: srcFile.mime, ext: srcFile.ext, size: srcFile.size, data: srcFile.data, uploadedBy: S.uid, uploadedAt: serverTimestamp() };
  }

  const base = target.type === "global" ? "messages" : target.type === "group" ? msgBase(target) : `privateMessages/${target.id}/messages`;
  const id = push(ref(db, base)).key;
  if (target.type === "group") {
    const group = S.groups[target.id] || {};
    const slow = Number(group.settings && group.settings.slowMode) || 0;
    if (slow > 0 && !isGroupAdmin(target.id)) {
      const lastSnap = await get(ref(db, `groupLast/${target.id}/${S.uid}`));
      const last = Number(lastSnap.val()) || 0;
      const wait = slow * 1000 - (Date.now() + S.offset - last);
      if (wait > 0) throw new Error(`Modo lento ativo nesse grupo. Aguarde ${Math.ceil(wait / 1000)}s.`);
    }
    await update(ref(db), { [`${base}/${id}`]: data, [`groupLast/${target.id}/${S.uid}`]: serverTimestamp(), ...attachmentWrites });
  } else if (target.type === "global") {
    if (!S.isAdmin) {
      const [cfgSnap, lastSnap] = await Promise.all([get(ref(db, "config/global")), get(ref(db, `globalLast/${S.uid}`))]);
      const slow = Number((cfgSnap.val() || {}).slowMode) || 0;
      const last = Number(lastSnap.val()) || 0;
      const wait = slow * 1000 - (Date.now() + S.offset - last);
      if (slow > 0 && wait > 0) throw new Error(`Modo lento ativo no chat global. Aguarde ${Math.ceil(wait / 1000)}s.`);
    }
    await update(ref(db), { [`${base}/${id}`]: data, [`globalLast/${S.uid}`]: serverTimestamp() });
  } else {
    await update(ref(db), { [`${base}/${id}`]: data, ...attachmentWrites });
  }
}

function openForwardDialog(message) {
  if (document.querySelector(".forward-dlg")) return;
  const targets = forwardTargets().filter((t) => !message.attachment || t.type === "dm" || (t.type === "group" && t.channelType === "media"));
  const search = h("input", { class: "input", type: "search", placeholder: "Buscar conversa, grupo ou pessoa...", autocomplete: "off", "aria-label": "Buscar destino" });
  const list = h("div", { class: "forward-targets" });
  const note = h("div", { class: "form-msg forward-status", role: "status" });
  const previewText = message.attachment ? `Arquivo · ${String(message.attachment.name || "").slice(0, 90)}` : message.audioData ? "Mensagem de voz" : message.poll ? `Enquete · ${String(message.text || "").slice(0, 90)}` : String(message.text || "").replace(/\s+/g, " ").trim().slice(0, 110);
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };

  function drawTargets() {
    const q = search.value.trim().toLocaleLowerCase("pt-BR");
    const found = targets.filter((item) => `${item.title} ${item.subtitle}`.toLocaleLowerCase("pt-BR").includes(q));
    if (!found.length) return list.replaceChildren(h("div", { class: "empty" }, "Nenhuma conversa encontrada."));
    list.replaceChildren(...found.map((target) => {
      const picture = target.type === "global"
        ? h("div", { class: "avatar forward-avatar global" }, iconEl("hash"))
        : target.type === "group"
          ? avatar(target.title, { photo: target.photo, size: "sm" })
          : av(target.uid, target.title, { size: "sm", online: dotOf(target.uid) });
      const row = h("button", { class: "forward-target", type: "button", onclick: async () => {
        if (row.disabled) return;
        row.disabled = true; note.textContent = `Encaminhando para ${target.title}...`;
        try {
          await forwardMessageTo(message, target);
          close(); toast(`Mensagem encaminhada para ${target.title}.`, "ok");
        } catch (e) {
          console.error("Falha ao encaminhar mensagem:", e);
          note.textContent = e.message || "Não foi possível encaminhar a mensagem.";
          row.disabled = false;
        }
      } }, picture,
      h("span", { class: "forward-target-meta" }, h("b", null, target.title), h("small", null, target.subtitle)),
      h("span", { class: "forward-target-action" }, iconEl("forward")));
      return row;
    }));
  }

  search.addEventListener("input", drawTargets);
  const ov = h("div", { class: "overlay forward-dlg", onclick: (e) => { if (e.target === ov) close(); } },
    h("div", { class: "modal forward-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "forwardTitle" },
      h("div", { class: "forward-heading" }, h("div", null, h("h3", { id: "forwardTitle" }, "Encaminhar mensagem"), h("p", null, previewText || "Conteúdo selecionado")),
        h("button", { class: "btn icon sm ghost", type: "button", "aria-label": "Fechar", onclick: close }, iconEl("x"))),
      search, list, note,
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: close }, "Cancelar"))));
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
  drawTargets();
  search.focus();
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
const pinPath = () => S.room.type === "global" ? "globalPins" : (channelIdOf(S.room) === "general" ? `groupPins/${S.room.id}` : `groupChannelPins/${S.room.id}/${channelIdOf(S.room)}`);
const votePath = () => S.room.type === "global" ? "pollVotes/global" : (channelIdOf(S.room) === "general" ? `pollVotes/group/${S.room.id}` : `pollVotes/channelGroup/${S.room.id}/${channelIdOf(S.room)}`);
const canPin = () => (S.room.type === "global" ? S.isAdmin : S.room.type === "group" && isGroupAdmin(S.room.id));
function subscribeRoomExtras() {
  const r = S.room, k = roomKey(r);
  if (k === exKey) return;
  exKey = k; exUnsubs.forEach((f) => f()); exUnsubs = [];
  S.pins = {}; S.votes = {}; S.reactions = {}; S.peerSeen = 0; pollEls.clear(); drawPins();
  if (r.type === "dm") {
    exUnsubs.push(onValue(ref(db, `privateMessages/${r.id}/seen/${r.uid}`), (s) => { if (roomKey(S.room) !== k) return; S.peerSeen = Number(s.val()) || 0; drawSeen(); }, () => {}));
    exUnsubs.push(onValue(ref(db, reactionPath()), (s) => { if (roomKey(S.room) !== k) return; S.reactions = s.val() || {}; renderMessages(); }, () => {}));
    return;
  }
  exUnsubs.push(onValue(ref(db, pinPath()), (s) => { if (roomKey(S.room) !== k) return; S.pins = s.val() || {}; drawPins(); renderMessages(); }, () => {}));
  exUnsubs.push(onValue(ref(db, votePath()), (s) => { if (roomKey(S.room) !== k) return; S.votes = s.val() || {}; refreshPolls(); }, () => {}));
  exUnsubs.push(onValue(ref(db, reactionPath()), (s) => { if (roomKey(S.room) !== k) return; S.reactions = s.val() || {}; renderMessages(); }, () => {}));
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
  const groupBlocked = S.room.type === "group" && (!!S.restr.groups || (!!groupChannel(S.room.id, S.room.channelId).readOnly && !isGroupAdmin(S.room.id)));
  const off = S.muted || dmLost || groupLost || globalLocked || dmBlocked || groupBlocked;
  const recording = !!voiceRecorder && voiceRecorder.state === "recording";
  const voiceLocked = voiceRequestPending || recording || !!voicePendingBlob || sendingVoice;
  $("input").disabled = off || voiceLocked;
  const slowWait = slowRemaining() > 0;
  $("sendBtn").disabled = off || voiceLocked || slowWait;
  $("emojiBtn").disabled = off || voiceLocked;
  $("pollBtn").hidden = S.room.type === "dm";
  $("pollBtn").disabled = off || voiceLocked;
  const attachBtn = $("attachBtn");
  if (attachBtn) {
    const isMediaChannel = S.room.type === "group" && S.room.channelType === "media";
    const policy = isMediaChannel ? uploadPolicy(S.room.id) : { allowed: false };
    attachBtn.hidden = !isMediaChannel;
    attachBtn.disabled = off || sendingVoice || S.attachmentBusy || !policy.allowed;
    if (policy.allowed) attachBtn.title = `Anexar arquivo (até ${formatBytes(policy.maxBytes)})`;
    else if (isMediaChannel && policy.reason) attachBtn.title = policy.reason;
    else attachBtn.title = "Anexar arquivo";
  }
  $("voiceBtn").disabled = off || !!S.restr.voice || sendingVoice || voiceRequestPending || (!!voicePendingBlob && !recording);
  $("voiceCancel").disabled = sendingVoice;
  $("voiceSend").disabled = off || sendingVoice || !voicePendingBlob || slowWait;
  $("voiceBtn").classList.toggle("recording", recording);
  const b = $("banner");
  b.hidden = !off;
  const bannerText = S.muted ? (S.mutedUntil > Date.now() + S.offset && !S.blockedFlag ? `Você está silenciado até ${timeHM(S.mutedUntil)}${dayKey(S.mutedUntil) !== dayKey(Date.now()) ? " de " + dayLabel(S.mutedUntil).toLowerCase() : ""}.` : "Você foi silenciado por um administrador e não pode enviar mensagens.") : S.room.type === "dm" && S.restr.dms ? "Um administrador bloqueou você de enviar mensagens privadas." : S.room.type === "group" && S.restr.groups ? "Um administrador bloqueou você de escrever em grupos." : S.room.type === "group" && groupChannel(S.room.id, S.room.channelId).readOnly && !isGroupAdmin(S.room.id) ? "Este canal permite mensagens somente de administradores." : dmBlocked ? "Esse usuário não pode receber mensagens." : dmLost ? "Vocês não são mais amigos. Não é possível enviar mensagens." : groupLost ? "Você não participa mais deste grupo." : globalLocked ? "O chat global está fechado para mensagens no momento." : "";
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

$("attachBtn").addEventListener("click", () => {
  if (S.room.type !== "group" || S.room.channelType !== "media") return;
  const policy = uploadPolicy(S.room.id);
  if (!policy.allowed) return toast(policy.reason, "err");
  $("fileInput").click();
});
$("fileInput").addEventListener("change", async () => {
  const file = $("fileInput").files && $("fileInput").files[0];
  $("fileInput").value = "";
  if (file) await sendGroupAttachment(file);
});

async function sendGroupAttachment(file) {
  if (S.attachmentBusy || S.room.type !== "group" || S.room.channelType !== "media") return;
  const groupId = S.room.id;
  const policy = uploadPolicy(groupId);
  if (!policy.allowed) return toast(policy.reason, "err");
  if (file.size <= 0) return toast("O arquivo está vazio.", "err");
  if (file.size > policy.maxBytes) return toast(`O limite deste canal é ${formatBytes(policy.maxBytes)} por arquivo.`, "err", 6500);
  const name = String(file.name || "arquivo").slice(0, 100);
  const ext = extensionOf(name);
  if (!policy.allowExecutables && DANGEROUS_EXT.has(ext)) {
    return toast("Arquivos executáveis e instaladores estão bloqueados por segurança. Peça ao administrador para liberar.", "err", 7000);
  }
  const mime = normalizeUploadMime(file, ext);
  if (slowBlocked()) return;
  const channelId = channelIdOf(S.room), base = msgBase();
  const messageId = push(ref(db, base)).key;
  const attachmentId = push(ref(db, `groupAttachments/${groupId}/${channelId}`)).key;
  S.attachmentBusy = true; renderComposer();
  try {
    const normalizedBlob = new Blob([file], { type: mime });
    const dataUrl = await blobToDataURL(normalizedBlob);
    if (dataUrl.length > MAX_UPLOAD_DATA) throw new Error(`O arquivo excedeu o limite de dados após a preparação. Use um arquivo de até ${formatBytes(policy.maxBytes)}.`);
    const timestamp = serverTimestamp();
    const message = {
      userId: S.uid, username: S.name, text: `📎 ${name}`, timestamp,
      attachment: { id: attachmentId, name, mime, ext, size: file.size, uploadedBy: S.uid },
    };
    const attachment = { name, mime, ext, size: file.size, data: dataUrl, uploadedBy: S.uid, uploadedAt: serverTimestamp() };
    await update(ref(db), {
      [`${base}/${messageId}`]: message,
      [`groupAttachments/${groupId}/${channelId}/${attachmentId}`]: attachment,
      [`groupLast/${groupId}/${S.uid}`]: serverTimestamp(),
    });
    if (roomKey(S.room) === `g:${groupId}:${channelId}`) S.stick = true;
    toast(`Arquivo enviado (${formatBytes(file.size)}).`, "ok");
  } catch (e) {
    console.error("Falha ao enviar anexo:", e);
    const denied = String(e && (e.code || e.message) || "").toUpperCase().includes("PERMISSION_DENIED");
    toast(denied
      ? "O Firebase recusou o anexo. Confira se você ainda é membro do grupo, se o canal permite arquivos e se o limite foi liberado nas regras."
      : (e.message || "Não foi possível enviar o arquivo. Verifique as regras do Realtime Database."), "err", 7000);
  } finally { S.attachmentBusy = false; renderComposer(); }
}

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
  mentionPop.replaceChildren(
    h("div", { class: "mention-pop-head" }, h("span", null, iconEl("atSign"), "Mencionar alguém"), h("small", null, "Enter para selecionar")),
    h("div", { class: "mention-pop-list" }, ...mItems.map((n, i) => h("button", {
      type: "button", class: "mention-item" + (i === mIndex ? " on" : ""),
      onpointerdown: (e) => { e.preventDefault(); pickMention(i); },
      "aria-selected": i === mIndex ? "true" : "false",
    }, av(S.byName[n], n, { size: "sm", online: dotOf(S.byName[n]) }), h("span", { class: "mention-item-name" }, n), isOnline(S.byName[n]) ? h("small", { class: "mention-online" }, "Online") : null))));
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
document.querySelectorAll("#sideTabs [data-side-tab]").forEach((btn) => btn.addEventListener("click", () => setSideTab(btn.dataset.sideTab)));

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
onValue(ref(db, "config/uploads"), (snap) => {
  const v = snap.val() || {};
  S.uploadsCfg = {
    enabled: v.enabled !== false,
    maxBytes: Number(v.maxBytes) || UPLOAD_TIERS[1].bytes,
    allowExecutables: v.allowExecutables === true,
  };
  renderComposer();
}, () => {});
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
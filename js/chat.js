import {
  db, ref, set, push, update, remove, get, onValue, query, limitToLast,
  onDisconnect, serverTimestamp, loadSession, guardSession, logout
} from "./firebase.js";
import {
  h, hydrateIcons, iconEl, avatar, toast, confirmDialog, toggleTheme,
  timeHM, dayKey, dayLabel, renderMarkdown
} from "./ui.js";

const $ = (id) => document.getElementById(id);
hydrateIcons();

const { user, profile } = await loadSession();

const S = {
  uid: user.uid,
  name: profile.username,
  isAdmin: false,
  muted: !!profile.isBlocked,
  connected: false,
  byName: {},          // username -> uid
  names: {},           // uid -> username
  status: {},          // uid -> {state, last_changed}
  friends: {},         // uid -> true
  requests: {},        // fromUid -> {from, at}
  sent: new Set(),     // pedidos enviados nesta sessão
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
};

const isOnline = (uid) => !!(S.status[uid] && S.status[uid].state === "online");
const msgBase = () => (S.room.type === "global" ? "messages" : `privateMessages/${S.room.id}/messages`);
const typingBase = () => (S.room.type === "global" ? "typing/global" : `privateMessages/${S.room.id}/typing`);
const roomIdFor = (a, b) => [a, b].sort().join("_");
const errText = (e) => (e && /permission_denied/i.test(e.code + e.message) ? "Sem permissão para essa ação." : "Algo deu errado. Tente novamente.");

/* =====================  Cabeçalho / sidebar  ===================== */
function renderMe() {
  $("me").replaceChildren(
    avatar(S.name, { online: S.connected }),
    h("div", { style: "min-width:0" },
      h("div", { class: "name" }, S.name),
      h("div", { class: "state" }, S.connected ? "Online" : "Conectando...")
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
  $("roomTitle").textContent = r.type === "global" ? "Chat global" : r.title;
  if (r.type === "global") {
    const n = Object.values(S.status).filter((s) => s && s.state === "online").length;
    $("roomSub").textContent = `${n} online agora`;
    $("roomAvatar").replaceChildren(h("div", { class: "avatar", style: "background:var(--own)" }, iconEl("hash")));
    document.title = "Chat global";
  } else {
    $("roomSub").textContent = isOnline(r.uid) ? "Online" : "Offline";
    $("roomAvatar").replaceChildren(avatar(r.title, { online: isOnline(r.uid) }));
    document.title = r.title + " — Chat";
  }
}

function secTitle(text, count) {
  return h("div", { class: "sec-title" }, h("span", null, text), count != null ? h("span", { class: "count" }, count) : null);
}

function renderSide() {
  const q = $("search").value.trim().toLowerCase();
  const out = [];

  if (q.length >= 2) {
    const found = Object.entries(S.byName).filter(([n, uid]) => n.includes(q) && uid !== S.uid).slice(0, 15);
    out.push(secTitle("Resultados", found.length));
    if (!found.length) out.push(h("div", { class: "empty" }, "Ninguém encontrado."));
    for (const [n, uid] of found) {
      let action;
      if (S.friends[uid]) action = h("button", { class: "btn sm", onclick: () => { $("search").value = ""; openRoom({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: n }); } }, "Conversar");
      else if (S.sent.has(uid)) action = h("span", { class: "pill ok" }, "Enviado");
      else action = h("button", { class: "btn sm primary", onclick: () => sendRequest(uid) }, "Adicionar");
      out.push(h("div", { class: "search-row" }, avatar(n, { size: "sm", online: isOnline(uid) }), h("div", { class: "meta" }, n), action));
    }
  } else {
    out.push(secTitle("Canais"));
    out.push(h("button", { class: "item" + (S.room.type === "global" ? " active" : ""), onclick: () => openRoom({ type: "global", id: "global", title: "Chat global" }) },
      h("div", { class: "avatar", style: "background:var(--own)" }, iconEl("hash")),
      h("div", { class: "meta" }, h("div", { class: "title" }, "Chat global"), h("div", { class: "desc" }, "Todos os usuários"))));

    const reqs = Object.keys(S.requests);
    if (reqs.length) {
      out.push(secTitle("Solicitações", reqs.length));
      for (const uid of reqs) {
        const n = S.names[uid] || "usuário";
        out.push(h("div", { class: "req" },
          avatar(n, { size: "sm" }),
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
      out.push(h("button", { class: "item" + (active ? " active" : ""), onclick: () => openRoom({ type: "dm", id: roomIdFor(S.uid, uid), uid, title: n }) },
        avatar(n, { online: isOnline(uid) }),
        h("div", { class: "meta" }, h("div", { class: "title" }, n), h("div", { class: "desc" }, isOnline(uid) ? "Online" : "Offline"))));
    }
  }
  $("sideScroll").replaceChildren(...out);
}

/* =====================  Amizades  ===================== */
async function sendRequest(uid) {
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

/* =====================  Salas / mensagens  ===================== */
function openRoom(room) {
  typingOff();
  S.room = room; S.limit = 60; S.msgs = null; S.error = false; S.editing = null;
  S.stick = true; S.lastId = null;
  closeDrawer(); hideEmoji();
  renderHeader(); renderSide(); renderComposer();
  subscribeMessages(); subscribeTyping();
  $("input").focus({ preventScroll: true });
}

function subscribeMessages() {
  if (S.unsubMsgs) S.unsubMsgs();
  const room = S.room;
  renderMessages();
  S.unsubMsgs = onValue(query(ref(db, msgBase()), limitToLast(S.limit)), (snap) => {
    if (S.room !== room) return;
    const arr = [];
    snap.forEach((c) => { arr.push({ id: c.key, ...c.val() }); });
    S.msgs = arr; S.error = false;
    renderMessages();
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

function msgEl(m, grouped) {
  const own = m.userId === S.uid;
  const name = m.username || S.names[m.userId] || "?";
  const canDelete = own || (S.isAdmin && S.room.type === "global");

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
  } else {
    const md = h("div", { class: "md" });
    md.innerHTML = renderMarkdown(m.text);
    body = h("div", null, md, m.editedAt ? h("span", { class: "edited" }, "(editado)") : null);
  }

  const tools = (own || canDelete) && S.editing !== m.id ? h("div", { class: "tools" },
    own ? h("button", { class: "btn icon sm ghost", title: "Editar", "aria-label": "Editar", onclick: () => { S.editing = m.id; renderMessages(); } }, iconEl("edit")) : null,
    canDelete ? h("button", { class: "btn icon sm ghost danger", title: "Apagar", "aria-label": "Apagar", onclick: () => deleteMsg(m) }, iconEl("trash")) : null) : null;

  const row = h("div", { class: "msg" + (own ? " own" : "") + (grouped ? " grouped" : " first"), "data-id": m.id },
    avatar(name, { size: "sm" }),
    h("div", { class: "col" },
      h("div", { class: "msg-head" }, h("span", { class: "who" }, name), h("span", { class: "when" }, timeHM(m.timestamp))),
      h("div", { class: "bubble" }, body)),
    tools);
  // toque em telas sem hover mostra as ferramentas
  row.addEventListener("click", (e) => {
    if (e.target.closest("button,a,textarea")) return;
    const was = row.classList.contains("active");
    document.querySelectorAll(".msg.active").forEach((x) => x.classList.remove("active"));
    if (!was) row.classList.add("active");
  });
  return row;
}

function renderMessages() {
  const el = $("messages");
  const wasNear = nearBottom();
  const prevH = el.scrollHeight, prevTop = el.scrollTop;
  const nodes = [];

  if (S.msgs === null) {
    [55, 35, 70, 45].forEach((w, i) => nodes.push(h("div", { class: "skeleton sk" + (i % 2 ? " own" : ""), style: `width:${w}%` })));
  } else if (S.error) {
    nodes.push(h("div", { class: "placeholder" }, h("div", { class: "big" }, iconEl("shield")), h("h3", null, "Não foi possível carregar"), h("div", null, "Sem permissão ou sem conexão. Verifique as regras do banco e recarregue.")));
  } else if (!S.msgs.length) {
    nodes.push(h("div", { class: "placeholder" }, h("div", { class: "big" }, iconEl("chat")), h("h3", null, "Nenhuma mensagem ainda"), h("div", null, "Seja o primeiro a escrever.")));
  } else {
    if (S.msgs.length >= S.limit) nodes.push(h("button", { class: "btn sm load-more", onclick: loadMore }, "Carregar mensagens anteriores"));
    let prev = null;
    for (const m of S.msgs) {
      const newDay = !prev || dayKey(prev.timestamp) !== dayKey(m.timestamp);
      if (newDay) nodes.push(h("div", { class: "day" }, dayLabel(m.timestamp)));
      const grouped = !newDay && prev.userId === m.userId && typeof m.timestamp === "number" && typeof prev.timestamp === "number" && m.timestamp - prev.timestamp < 5 * 60 * 1000;
      nodes.push(msgEl(m, grouped));
      prev = m;
    }
  }
  el.replaceChildren(...nodes);

  if (S.msgs === null) return;
  const last = S.msgs[S.msgs.length - 1];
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
  try { await remove(ref(db, `${msgBase()}/${m.id}`)); }
  catch (e) { console.error(e); toast(errText(e), "err"); }
}

/* =====================  Composer  ===================== */
let sending = false;
function renderComposer() {
  const dmLost = S.room.type === "dm" && !S.friends[S.room.uid];
  const off = S.muted || dmLost;
  $("input").disabled = off; $("sendBtn").disabled = off; $("emojiBtn").disabled = off;
  const b = $("banner");
  b.hidden = !off;
  b.textContent = S.muted ? "Você foi silenciado por um administrador e não pode enviar mensagens." : dmLost ? "Vocês não são mais amigos. Não é possível enviar mensagens." : "";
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
  sending = true;
  input.value = ""; autosize(); typingOff(); S.stick = true;
  try {
    await push(ref(db, msgBase()), { userId: S.uid, username: S.name, text, timestamp: serverTimestamp() });
  } catch (e) {
    console.error(e);
    input.value = text; autosize();
    toast(S.muted ? "Você está silenciado." : errText(e), "err");
  } finally {
    sending = false; input.focus();
  }
}

$("sendBtn").addEventListener("click", send);
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
$("input").addEventListener("input", () => { autosize(); $("input").value.trim() ? typingOn() : typingOff(); });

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

/* =====================  Menu, gaveta, tema  ===================== */
const menuPop = $("menuPop");
$("menuBtn").addEventListener("click", (e) => { e.stopPropagation(); menuPop.hidden = !menuPop.hidden; });
document.addEventListener("click", (e) => {
  if (!menuPop.hidden && !menuPop.contains(e.target)) menuPop.hidden = true;
  if (!pop.hidden && !pop.contains(e.target)) hideEmoji();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { menuPop.hidden = true; hideEmoji(); closeDrawer(); } });
$("themeBtn").addEventListener("click", toggleTheme);
$("logoutBtn").addEventListener("click", () => { typingOff(); logout(); });

const closeDrawer = () => $("app").classList.remove("drawer");
$("drawerBtn").addEventListener("click", () => $("app").classList.add("drawer"));
$("scrim").addEventListener("click", closeDrawer);

$("search").addEventListener("input", renderSide);
$("newPill").addEventListener("click", () => { setScroll($("messages").scrollHeight, true); $("newPill").hidden = true; });
$("messages").addEventListener("scroll", () => { if (nearBottom()) $("newPill").hidden = true; }, { passive: true });

/* =====================  Listeners do banco  ===================== */
onValue(ref(db, "usernames"), (snap) => {
  S.byName = snap.val() || {};
  S.names = {};
  for (const [n, uid] of Object.entries(S.byName)) S.names[uid] = n;
  renderSide(); renderHeader();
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

// presença (onDisconnect é registrado ANTES de marcar online)
onValue(ref(db, ".info/connected"), (snap) => {
  S.connected = snap.val() === true;
  renderConn();
  if (S.connected) {
    const r = ref(db, `status/${S.uid}`);
    onDisconnect(r).set({ state: "offline", last_changed: serverTimestamp() })
      .then(() => set(r, { state: "online", last_changed: serverTimestamp() }))
      .catch((e) => console.error("presença", e));
  }
});

// ban / logout forçado / silenciado
guardSession(S.uid, profile, (p) => {
  const was = S.muted;
  S.muted = !!p.isBlocked;
  if (was !== S.muted) { renderComposer(); toast(S.muted ? "Você foi silenciado." : "Você pode voltar a escrever.", S.muted ? "err" : "ok"); }
});

get(ref(db, `admins/${S.uid}`)).then((s) => {
  S.isAdmin = s.val() === true;
  $("adminLink").hidden = !S.isAdmin;
  renderMessages();
}).catch(() => {});

/* início */
renderMe(); renderHeader(); renderSide(); renderComposer(); autosize();
subscribeMessages(); subscribeTyping();

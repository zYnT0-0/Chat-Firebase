// Configuração e utilidades compartilhadas do Firebase
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-auth.js";
import { getDatabase, ref, get, set, onValue, onDisconnect, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.5.0/firebase-database.js";

export * from "https://www.gstatic.com/firebasejs/12.5.0/firebase-auth.js";
export * from "https://www.gstatic.com/firebasejs/12.5.0/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyDAQS7qpWTDH7itAgn1eAJIeLOfVxy__cM",
  authDomain: "chat-firebase-efcbe.firebaseapp.com",
  databaseURL: "https://chat-firebase-efcbe-default-rtdb.firebaseio.com",
  projectId: "chat-firebase-efcbe",
  storageBucket: "chat-firebase-efcbe.firebasestorage.app",
  messagingSenderId: "376919463932",
  appId: "1:376919463932:web:4b2139df551d0a026ac479",
  measurementId: "G-R14XVTJBFL"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

// O Firebase Auth exige e-mail. Usamos um e-mail "falso" derivado do nome de usuário.
// Nenhum e-mail é enviado. O usuário só vê o nome de usuário.
export const EMAIL_DOMAIN = "chat.local";
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const emailFor = (username) => `${String(username).trim().toLowerCase()}@${EMAIL_DOMAIN}`;

export function authError(e) {
  const c = (e && e.code) || "";
  if (["auth/invalid-credential", "auth/user-not-found", "auth/wrong-password", "auth/invalid-email"].includes(c)) return "Usuário ou senha incorretos.";
  if (c === "auth/email-already-in-use") return "Esse nome de usuário já existe.";
  if (c === "auth/weak-password") return "Senha fraca (mínimo 6 caracteres).";
  if (c === "auth/too-many-requests") return "Muitas tentativas. Aguarde um pouco e tente de novo.";
  if (c === "auth/network-request-failed") return "Sem conexão com a internet.";
  if (c === "auth/operation-not-allowed") return "Ative o login por Email/Senha no Firebase (Authentication > Sign-in method).";
  if (c === "auth/requires-recent-login") return "Entre novamente para fazer isso.";
  if (c === "PERMISSION_DENIED" || /permission_denied/i.test((e && e.message) || "")) return "Sem permissão. Verifique as regras do banco.";
  return "Erro inesperado. Tente novamente.";
}

const never = () => new Promise(() => {});

export function waitForUser() {
  return new Promise((resolve) => {
    const off = onAuthStateChanged(auth, (u) => { off(); resolve(u); });
  });
}

// Exige usuário logado com perfil válido. Redireciona para o login se não houver.
export async function loadSession() {
  const user = await waitForUser();
  if (!user) { location.replace("index.html"); return never(); }
  let profile = null;
  try { profile = (await get(ref(db, "users/" + user.uid))).val(); }
  catch (e) { console.error(e); }
  if (!profile || !profile.username) { await logout("profile"); return never(); }
  if (profile.isBanned) { await logout("banned"); return never(); }
  return { user, profile };
}

let leaving = false;
export async function logout(reason) {
  if (leaving) return;
  leaving = true;
  const u = auth.currentUser;
  if (u) {
    try {
      const r = ref(db, "status/" + u.uid);
      await onDisconnect(r).cancel();
      await set(r, { state: "offline", last_changed: serverTimestamp() });
    } catch (e) { /* ignora */ }
  }
  try { await signOut(auth); } catch (e) { /* ignora */ }
  location.replace("index.html" + (reason ? "?e=" + reason : ""));
}

// Observa o próprio usuário: ban, logout forçado e mudanças (ex.: silenciado).
export function guardSession(uid, profile, onUpdate) {
  const base = profile.forceLogoutAt || 0;
  return onValue(ref(db, "users/" + uid), (snap) => {
    const p = snap.val();
    if (!p) return;
    if (p.isBanned) return logout("banned");
    if ((p.forceLogoutAt || 0) !== base) return logout("kicked");
    if (onUpdate) onUpdate(p);
  });
}

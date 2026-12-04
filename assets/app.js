/* ============================================================
   dsc · panel — application
   GitHub Actions : secrets, variables, runs, dispatch
   ============================================================ */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const DEFAULTS = {
  owner: "Chevalier577pro",
  repo: "dsc",
  wf: "keepalive.yml",
  panelRepo: "dsc-panel",
};

const SECRET_PRESETS = ["DISCORD_TOKEN", "DISCORD_TOKEN_2", "GH_PAT"];

const SCHEMA = [
  {
    id: "spam", title: "Salon texte", icon: "#i-wave",
    desc: "Le compte principal répète ce message dans le salon, à intervalle fixe.",
    fields: [
      { key: "SPAM_CHANNEL", label: "ID du salon texte", kind: "id", placeholder: "123456789012345678",
        hint: "Clic droit sur le salon → Copier l'identifiant." },
      { key: "SPAM_MESSAGE", label: "Message", kind: "textarea", full: true, max: 2000,
        placeholder: "texte envoyé en boucle…", hint: "Répété tel quel. Discord plafonne à 2000 caractères." },
      { key: "SPAM_DELAY", label: "Délai entre deux envois", kind: "number", min: 1, step: 0.5,
        placeholder: "2", hint: "En secondes. Minimum 1 s ; en dessous, le runner remonte à 1." },
      { key: "SPAM_COUNT", label: "Nombre d'envois", kind: "number", min: 0, step: 1,
        placeholder: "0", hint: "0 = infini jusqu'à la fin du run." },
    ],
  },
  {
    id: "vocal", title: "Vocal AFK", icon: "#i-power",
    desc: "Le compte rejoint un salon vocal et y reste pendant toute la durée du run.",
    fields: [
      { key: "AFK_GUILD", label: "ID du serveur", kind: "id", placeholder: "123456789012345678",
        hint: "Clic droit sur le serveur → Copier l'identifiant du serveur." },
      { key: "AFK_CHANNEL", label: "ID du salon vocal", kind: "id", placeholder: "123456789012345678",
        hint: "Le compte doit avoir la permission de rejoindre." },
      { key: "AFK_MUTE", label: "Micro coupé", kind: "toggle", hint: "S'applique seulement hors mode stream." },
      { key: "AFK_DEAF", label: "Casque coupé", kind: "toggle", hint: "S'applique seulement hors mode stream." },
    ],
  },
  {
    id: "flux", title: "Diffusion", icon: "#i-bolt",
    desc: "Le mode stream pousse un vrai go live, avec un second compte dans le vocal.",
    fields: [
      { key: "STREAM", label: "Mode stream", kind: "toggle",
        hint: "Remplace l'AFK simple par un go live + visionneuse." },
      { key: "RUNTIME_MINUTES", label: "Durée du run", kind: "range", min: 30, max: 340, step: 5,
        hint: "Le workflow coupe à 360 min. Garde une marge sous le plafond." },
    ],
  },
];

const ALL_KEYS = SCHEMA.flatMap(g => g.fields.map(f => f.key));

/* ---------- stockage local ---------- */
const store = {
  get(k, d = null) {
    try { const v = localStorage.getItem("dsc." + k); return v === null ? d : JSON.parse(v); }
    catch { return d; }
  },
  set(k, v) { try { localStorage.setItem("dsc." + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem("dsc." + k); } catch {} },
};

/* ---------- état ---------- */
const state = {
  token: store.get("token", ""),
  owner: store.get("owner", DEFAULTS.owner),
  repo: store.get("repo", DEFAULTS.repo),
  wf: store.get("wf", DEFAULTS.wf),
  panelRepo: store.get("panelRepo", DEFAULTS.panelRepo),
  login: store.get("login", ""),
  avatar: store.get("avatar", ""),
  secrets: [],
  vars: [],
  runs: [],
  activeRun: null,
  lastSync: store.get("lastSync", null),
  apiOk: false,
  syncing: false,
  pubKey: null,
  sodium: null,
  defaultBranch: "main",
  config: {},
  dirty: {},
  route: "console",
  saving: false,
  syncPending: false,
};

/* ---------- utilitaires ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [
    String(Math.floor(s / 3600)).padStart(2, "0"),
    String(Math.floor((s % 3600) / 60)).padStart(2, "0"),
    String(s % 60).padStart(2, "0"),
  ].join(":");
}
function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, "0")}` : `${m} min`;
}
function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("fr-FR", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}
function timeAgo(iso) {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  return `il y a ${d} j`;
}
const varMap = () => Object.fromEntries(state.vars.map(v => [v.name, v.value]));
const hasSecret = (n) => state.secrets.some(s => s.name === n);
const hasVar = (n) => state.vars.some(v => v.name === n);

/* ---------- toasts ---------- */
function toast(title, sub = "", kind = "ok", ms = 4200) {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.innerHTML = `<i class="bar"></i><div class="t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</div>`;
  $("#toasts").appendChild(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 320);
  }, ms);
}

/* ---------- API GitHub ---------- */
async function gh(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (state.token) headers.Authorization = "Bearer " + state.token;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let res;
  try {
    res = await fetch("https://api.github.com" + path, {
      method, headers,
      cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    state.apiOk = false;
    throw new Error("réseau indisponible — " + e.message);
  }

  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }

  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || res.statusText;
    const extra = data && data.errors ? " — " + data.errors.map(e => e.message || e.code).join(", ") : "";
    const err = new Error(`${res.status} ${msg}${extra}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const repoPath = () => `/repos/${state.owner}/${state.repo}`;

/* GitHub : POST crée une variable, PATCH la met à jour. PUT n'existe pas. */
async function writeVar(name, value) {
  const patch = () => gh(`${repoPath()}/actions/variables/${encodeURIComponent(name)}`, {
    method: "PATCH", body: { name, value: String(value) },
  });
  const post = () => gh(`${repoPath()}/actions/variables`, {
    method: "POST", body: { name, value: String(value) },
  });

  if (hasVar(name)) {
    await patch();
  } else {
    try {
      await post();
    } catch (e) {
      // variable créée depuis un autre onglet : l'état local est en retard
      if (e.status === 409) await patch();
      else throw e;
    }
  }
  const existing = state.vars.find(v => v.name === name);
  if (existing) existing.value = String(value);
  else state.vars.push({ name, value: String(value) });
  state.config[name] = String(value);
}

/* ---------- chiffrement des secrets ---------- */
const SODIUM_CDN = [
  "https://esm.sh/libsodium-wrappers@0.7.15",
  "https://cdn.jsdelivr.net/npm/libsodium-wrappers@0.7.15/+esm",
];

async function loadSodium() {
  if (state.sodium) return state.sodium;
  let lastErr;
  for (const url of SODIUM_CDN) {
    try {
      const mod = await import(/* @vite-ignore */ url);
      const sodium = mod.default || mod;
      await sodium.ready;
      state.sodium = sodium;
      return sodium;
    } catch (e) { lastErr = e; }
  }
  throw new Error("libsodium indisponible — " + (lastErr?.message || "CDN bloqué"));
}

async function fetchPubKey() {
  const sodium = await loadSodium();
  const d = await gh(`${repoPath()}/actions/secrets/public-key`);
  state.pubKey = {
    key: sodium.from_base64(d.key, sodium.base64_variants.ORIGINAL),
    name: d.key_id,
  };
  return state.pubKey;
}

async function sealSecret(value) {
  const sodium = await loadSodium();
  if (!state.pubKey) await fetchPubKey();
  const box = sodium.crypto_box_seal(sodium.from_string(value), state.pubKey.key);
  return sodium.to_base64(box, sodium.base64_variants.ORIGINAL);
}

/* ---------- modal ---------- */
let modalSubmit = null;

function openModal({ eyebrow = "action", title, sub = "", body = "", submit = "Confirmer", danger = false, onSubmit = null }) {
  $("#modalEyebrow").textContent = eyebrow;
  $("#modalTitle").textContent = title;
  $("#modalSub").textContent = sub;
  $("#modalBody").innerHTML = body;
  const foot = $("#modalFoot");
  foot.innerHTML = "";
  const cancel = document.createElement("button");
  cancel.className = "btn ghost";
  cancel.textContent = "Annuler";
  cancel.onclick = closeModal;
  foot.appendChild(cancel);

  if (onSubmit) {
    const ok = document.createElement("button");
    ok.className = "btn " + (danger ? "danger" : "brand");
    ok.id = "modalOk";
    ok.textContent = submit;
    ok.onclick = async () => {
      if (ok.getAttribute("aria-busy") === "true") return;
      ok.setAttribute("aria-busy", "true");
      const label = ok.textContent;
      ok.textContent = "…";
      try {
        await onSubmit();
        closeModal();
      } catch (e) {
        toast("échec", e.message, "err", 6000);
      } finally {
        ok.removeAttribute("aria-busy");
        ok.textContent = label;
      }
    };
    foot.appendChild(ok);
    modalSubmit = ok;
  } else {
    modalSubmit = null;
  }

  $("#overlay").hidden = false;
  setTimeout(() => {
    const first = $("#modalBody input, #modalBody textarea, #modalOk");
    if (first) first.focus();
  }, 60);
}

function closeModal() {
  $("#overlay").hidden = true;
  modalSubmit = null;
}
function confirmAction(opts) { openModal(opts); }

/* ---------- palette ---------- */
let paletteItems = [];
let paletteIndex = 0;

function paletteCommands() {
  return [
    { label: "Console", group: "vue", icon: "#i-gauge", run: () => go("console") },
    { label: "Configuration", group: "vue", icon: "#i-sliders", run: () => go("config") },
    { label: "Secrets", group: "vue", icon: "#i-key", run: () => go("secrets") },
    { label: "Runs", group: "vue", icon: "#i-play", run: () => go("runs") },
    { label: "Réglages", group: "vue", icon: "#i-cog", run: () => go("settings") },
    { label: "Synchroniser", group: "action", icon: "#i-sync", run: () => syncAll() },
    { label: "Lancer un run", group: "action", icon: "#i-play", run: () => dispatchRun() },
    { label: "Arrêter le run actif", group: "action", icon: "#i-power", run: () => cancelRun() },
    { label: "Écrire un secret", group: "action", icon: "#i-key", run: () => secretModal() },
    { label: "Armer le stream (STREAM=1)", group: "config", icon: "#i-bolt", run: () => setVar("STREAM", "1") },
    { label: "Désarmer le stream (STREAM=0)", group: "config", icon: "#i-bolt", run: () => setVar("STREAM", "0") },
    { label: "Publier le panel", group: "action", icon: "#i-bolt", run: () => deployPanel() },
  ];
}

function openPalette() {
  $("#palette").hidden = false;
  const input = $("#paletteInput");
  input.value = "";
  paletteIndex = 0;
  renderPalette("");
  setTimeout(() => input.focus(), 40);
}
function closePalette() { $("#palette").hidden = true; }

function renderPalette(q) {
  const all = paletteCommands();
  const f = q.trim().toLowerCase();
  paletteItems = f ? all.filter(c => (c.label + " " + c.group).toLowerCase().includes(f)) : all;
  if (paletteIndex >= paletteItems.length) paletteIndex = 0;
  const list = $("#paletteList");
  if (!paletteItems.length) {
    list.innerHTML = `<div class="palette-empty">aucune commande</div>`;
    return;
  }
  list.innerHTML = paletteItems.map((c, i) => `
    <button class="palette-item${i === paletteIndex ? " sel" : ""}" data-i="${i}">
      <svg class="ico"><use href="${c.icon}"/></svg>
      <span>${esc(c.label)}</span>
      <span class="grp">${esc(c.group)}</span>
    </button>`).join("");
}

function runPalette(i) {
  const cmd = paletteItems[i];
  if (!cmd) return;
  closePalette();
  setTimeout(() => cmd.run(), 60);
}

/* ---------- routeur ---------- */
const ROUTES = {
  console: { crumb: "vue d'ensemble", render: renderConsole },
  config: { crumb: "configuration", render: renderConfigRoute },
  secrets: { crumb: "secrets", render: renderSecrets },
  runs: { crumb: "runs", render: renderRunsRoute },
  settings: { crumb: "réglages", render: renderSettings },
};

function go(route, push = true) {
  if (!ROUTES[route]) route = "console";
  state.route = route;
  if (push && location.hash !== "#/" + route) location.hash = "#/" + route;

  $$(".nav-item").forEach(b => b.classList.toggle("is-active", b.dataset.route === route));
  $$(".tabbar button").forEach(b => b.classList.toggle("is-active", b.dataset.route === route));
  $$(".view").forEach(v => v.classList.toggle("is-active", v.id === "v-" + route));

  $("#crumbRoot").textContent = "dsc";
  $("#crumbLeaf").textContent = ROUTES[route].crumb;
  document.title = `dsc · ${ROUTES[route].crumb}`;
  window.scrollTo({ top: 0 });

  ROUTES[route].render();
  if (route === "runs" && state.token) loadRuns(true);
}

/* ============================================================
   synchronisation
   ============================================================ */
function setSync(stateName, text) {
  const pill = $("#syncPill");
  pill.className = "pill " + (stateName || "");
  pill.querySelector("span").textContent = text;
  pill.querySelector(".led").className = "led " + (
    stateName === "ok" ? "on" : stateName === "bad" ? "bad" : stateName === "live" ? "warn" : ""
  );
}

async function syncAll(opts = {}) {
  const { silent = false } = opts;
  if (state.syncing) { state.syncPending = true; return; }
  if (!state.token) {
    paintChrome();
    if (!silent) toast("Aucun token", "Réglages → colle un personal access token.", "warn");
    return;
  }

  state.syncing = true;
  setSync("live", "synchronisation…");
  $$("#syncBtn, #syncBtn2").forEach(b => b.setAttribute("aria-busy", "true"));

  const errs = [];
  try {
    const u = await gh("/user");
    state.login = u.login;
    state.avatar = u.avatar_url || "";
    store.set("login", state.login);
    store.set("avatar", state.avatar);
  } catch (e) { errs.push("identité : " + e.message); }

  try {
    const repo = await gh(repoPath());
    state.defaultBranch = repo.default_branch || "main";
  } catch { /* le repo peut rester inaccessible ; on garde main */ }

  try { await fetchPubKey(); } catch (e) { errs.push("clé publique : " + e.message); }

  try {
    const d = await gh(`${repoPath()}/actions/secrets?per_page=100`);
    state.secrets = d.secrets || [];
  } catch (e) { errs.push("secrets : " + e.message); }

  try {
    const d = await gh(`${repoPath()}/actions/variables?per_page=100`);
    state.vars = d.variables || [];
  } catch (e) { errs.push("variables : " + e.message); }

  try { await loadRuns(true); } catch (e) { errs.push("runs : " + e.message); }

  state.apiOk = errs.length === 0;
  state.lastSync = Date.now();
  store.set("lastSync", state.lastSync);
  state.syncing = false;
  $$("#syncBtn, #syncBtn2").forEach(b => b.removeAttribute("aria-busy"));

  setSync(state.apiOk ? "ok" : "bad",
    state.apiOk ? "à jour · " + new Date(state.lastSync).toLocaleTimeString("fr-FR", { hour12: false })
                : errs.length + " erreur(s)");

  state.config = Object.fromEntries(state.vars.map(v => [v.name, v.value]));
  state.dirty = {};
  renderAll();

  if (!silent) {
    if (errs.length) toast("Synchronisation partielle", errs.join(" · "), "err", 7000);
    else toast("Synchronisé", `${state.secrets.length} secrets · ${state.vars.length} variables · ${state.runs.length} runs`, "ok", 3000);
  }

  if (state.syncPending) {
    state.syncPending = false;
    setTimeout(() => syncAll({ silent: true }), 60);
  }
}

/* Rafraîchissement ciblé : une écriture vient d'avoir lieu, l'état local est en retard. */
async function refreshVars() {
  if (!state.token) return;
  try {
    const d = await gh(`${repoPath()}/actions/variables?per_page=100`);
    state.vars = d.variables || [];
    state.config = Object.fromEntries(state.vars.map(v => [v.name, v.value]));
    if (state.route === "config") renderConfig();
    if (state.route === "console") renderConsole();
    paintConfigCount();
  } catch { /* le prochain sync réparera */ }
}

async function refreshSecrets() {
  if (!state.token) return;
  try {
    const d = await gh(`${repoPath()}/actions/secrets?per_page=100`);
    state.secrets = d.secrets || [];
    if (state.route === "secrets") renderSecrets();
    if (state.route === "console") renderConsole();
  } catch { /* idem */ }
}

async function loadRuns(quiet = false) {
  try {
    let d;
    try {
      d = await gh(`${repoPath()}/actions/workflows/${encodeURIComponent(state.wf)}/runs?per_page=30`);
    } catch (e) {
      if (e.status !== 404) throw e;
      d = await gh(`${repoPath()}/actions/runs?per_page=30`);
    }
    state.runs = d.workflow_runs || [];
    state.activeRun = state.runs.find(r => ["in_progress", "queued", "requested", "waiting", "pending"].includes(r.status)) || null;
    if (state.route === "runs") renderRuns();
    if (state.route === "console") renderConsole();
  } catch (e) {
    if (!quiet) toast("Runs indisponibles", e.message, "err");
  }
}

/* ============================================================
   rendu global
   ============================================================ */
function renderAll() {
  paintChrome();
  if (state.route === "console") renderConsole();
  if (state.route === "config") renderConfig();
  if (state.route === "secrets") renderSecrets();
  if (state.route === "runs") renderRuns();
  if (state.route === "settings") renderSettings();
}

function paintChrome() {
  const has = !!state.token;
  $("#sideRepo").textContent = `${state.owner}/${state.repo}`;
  $("#sideWf").textContent = state.wf;
  $("#brandSub").textContent = state.wf.replace(/\.ya?ml$/, "");
  $("#footMeta").textContent = `${state.owner}/${state.repo} · ${state.wf}`;
  $("#runsWf").textContent = state.wf;

  const led = $("#sideLed");
  const stateLabel = !has ? "hors ligne" : state.apiOk ? "connecté" : "erreur api";
  led.className = "led " + (!has ? "" : state.apiOk ? "on" : "bad");
  $("#sideState").textContent = stateLabel;
  $("#sideSub").textContent = has ? (state.login ? "@" + state.login : "token enregistré") : "aucun token";

  const av = $("#avatar");
  if (state.avatar) { av.src = state.avatar; av.hidden = false; } else { av.hidden = true; }

  if (state.lastSync && !state.syncing) {
    setSync(state.apiOk ? "ok" : (has ? "bad" : ""),
      state.apiOk ? "à jour · " + new Date(state.lastSync).toLocaleTimeString("fr-FR", { hour12: false })
                  : has ? "erreur api" : "jamais synchronisé");
  } else if (!has) {
    setSync("", "jamais synchronisé");
  }

  $("#clock").textContent = new Date().toLocaleTimeString("fr-FR", { hour12: false });
  paintConfigCount();
}

/* ============================================================
   console
   ============================================================ */
function nextHourIn() {
  const now = new Date();
  const next = new Date(now);
  next.setMinutes(0, 0, 0);
  if (next <= now) next.setHours(next.getHours() + 1);
  return next - now;
}

function runtimeMinutes() {
  const v = parseInt(varMap().RUNTIME_MINUTES, 10);
  return Number.isFinite(v) && v > 0 ? v : 340;
}

function paintRunClock() {
  const run = state.activeRun;
  const ring = $("#ringFill");
  if (!run) {
    $("#runNo").textContent = "----";
    $("#runClock").textContent = "00:00:00";
    ring.style.strokeDashoffset = "358";
    $("#nextRun").textContent = "dans " + fmtDur(nextHourIn()).slice(3);
    return;
  }
  const elapsed = Date.now() - new Date(run.run_started_at || run.created_at).getTime();
  $("#runNo").textContent = "#" + run.run_number;
  $("#runClock").textContent = fmtDur(elapsed);
  const pct = Math.min(1, elapsed / (runtimeMinutes() * 60000));
  ring.style.strokeDashoffset = String(358 * (1 - pct));
  $("#nextRun").textContent = "dans " + fmtDur(nextHourIn()).slice(3);
}

let miniRunsHtml = "";

function renderConsole() {
  const v = varMap();
  const has = !!state.token;
  const run = state.activeRun;
  const login = state.login;

  /* hero */
  const hero = $(".hero");
  const h1 = $("#heroState");
  hero.classList.toggle("is-live", !!run);

  let heroText = "hors ligne", cls = "", chip = "hors ligne", chipCls = "";
  if (!has) {
    heroText = "hors ligne"; cls = "";
    chip = "non connecté"; chipCls = "";
    $("#heroSub").innerHTML = "Aucun token enregistré. Ouvre <b>réglages</b>, colle un PAT limité au repo, puis synchronise.";
  } else if (run) {
    heroText = "en production"; cls = "warn";
    chip = "run actif"; chipCls = "warn";
    $("#heroSub").innerHTML = `Workflow <b>${esc(state.wf)}</b> en cours — le compte ${login ? "<b>@" + esc(login) + "</b>" : ""} tourne dans le salon.`;
  } else if (state.apiOk) {
    heroText = "en veille"; cls = "on";
    chip = "prêt"; chipCls = "ok";
    $("#heroSub").innerHTML = `Aucun run actif. Le cron horaire relance automatiquement — prochain passage dans <b>${fmtDur(nextHourIn()).slice(3)}</b>.`;
  } else {
    heroText = "erreur api"; cls = "bad";
    chip = "token refusé"; chipCls = "bad";
    $("#heroSub").innerHTML = "L'API GitHub n'a pas répondu. Vérifie le token et ses scopes dans <b>réglages</b>.";
  }
  h1.textContent = heroText;
  h1.className = cls;
  const chipEl = $("#heroChip");
  chipEl.textContent = chip;
  chipEl.className = "chip " + chipCls;
  $("#heroLed").className = "led " + (!has ? "" : run ? "live" : state.apiOk ? "on" : "bad");

  $("#cancelBtn").hidden = !run;
  $("#dispatchBtn").disabled = !has || !!run || state.syncing;

  const last = state.runs[0] || null;
  $("#heroBranch").textContent = state.defaultBranch || "main";
  $("#heroEvent").textContent = last ? last.event : "—";
  $("#heroRuntime").textContent = fmtClock(runtimeMinutes() * 60000);
  paintRunClock();

  /* signaux */
  const setSig = (id, ledCls, value, sub) => {
    $("#led" + id).className = "led " + (ledCls || "");
    $("#sig" + id).textContent = value;
    $("#sig" + id + "Sub").textContent = sub;
  };
  setSig("Run", run ? "live" : "", run ? "en cours" : "au repos",
    run ? "depuis " + fmtDur(Date.now() - new Date(run.run_started_at || run.created_at).getTime()) : "cron horaire");
  setSig("Stream", v.STREAM === "1" ? "on" : "", v.STREAM === "1" ? "armé" : "désarmé", "STREAM=" + (v.STREAM ?? "0"));
  setSig("Vocal", v.AFK_GUILD && v.AFK_CHANNEL ? "on" : "warn",
    v.AFK_CHANNEL ? "salon lié" : "non réglé",
    v.AFK_CHANNEL || "AFK_CHANNEL vide");
  setSig("Viewer", hasSecret("DISCORD_TOKEN_2") ? "on" : "warn",
    hasSecret("DISCORD_TOKEN_2") ? "présent" : "absent", "DISCORD_TOKEN_2");
  setSig("Pat", has ? "on" : "", has ? (login || "enregistré") : "absent", has ? "scope repo" : "aucun token");
  setSig("Api", state.apiOk ? "on" : has ? "bad" : "", state.apiOk ? "ok" : has ? "erreur" : "non testé",
    state.lastSync ? timeAgo(new Date(state.lastSync).toISOString()) : "jamais");

  /* dernier run */
  const lr = state.runs[0];
  const link = $("#lastRunLink");
  if (lr) {
    $("#lastRunTitle").textContent = "run #" + lr.run_number;
    link.hidden = false;
    link.href = lr.html_url;
    $("#lrStatus").innerHTML = statusTag(lr);
    $("#lrEvent").textContent = lr.event || "—";
    $("#lrDuration").textContent = runDuration(lr);
    $("#lrSha").textContent = (lr.head_sha || "").slice(0, 10) || "—";
    $("#lrBranch").textContent = lr.head_branch || "—";
    $("#lrWhen").textContent = timeAgo(lr.updated_at || lr.created_at);
  } else {
    $("#lastRunTitle").textContent = "aucun run";
    link.hidden = true;
    $("#lrStatus").textContent = "—";
    $("#lrDuration").textContent = "—";
    $("#lrSha").textContent = "—";
    $("#lrBranch").textContent = "—";
    $("#lrWhen").textContent = "—";
  }

  paintBadge();
  paintSpark();
  paintMiniRuns();
}

function paintBadge() {
  const v = varMap();
  const run = state.activeRun;
  const set = (id, cls, subId, sub) => {
    const li = $(id);
    if (!li) return;
    li.className = cls;
    if (subId) $(subId).textContent = sub;
  };
  const streamOn = v.STREAM === "1";
  set("#chkStream", streamOn ? "ok" : "warn", "#chkStreamSub",
    streamOn ? "STREAM=1 — go live armé au prochain run" : "STREAM≠1 — arme la variable pour le go live");
  const viewer = hasSecret("DISCORD_TOKEN_2");
  set("#chkViewer", viewer ? "ok" : "warn", "#chkViewerSub",
    viewer ? "DISCORD_TOKEN_2 présent — le 2e compte rejoint" : "secret absent — ajoute-le dans secrets");
  set("#chkRun", run ? "ok" : "warn", "#chkRunSub",
    run ? `run #${run.run_number} actif depuis ${fmtDur(Date.now() - new Date(run.run_started_at || run.created_at).getTime())}`
        : "aucun run actif — attends le cron ou lance un dispatch");
  const dur = run ? Date.now() - new Date(run.run_started_at || run.created_at).getTime() : 0;
  set("#chkDuration", dur >= 3600000 ? "ok" : "warn", "#chkDurationSub",
    run ? `${fmtDur(dur)} écoulées — seuil 01:00:00` : "seuil minimum : 1 h de visionnage");

  const confirmed = store.get("pers", false);
  const persInput = $("#persConfirm");
  if (persInput.checked !== confirmed) persInput.checked = confirmed;
  set("#chkPers", confirmed ? "ok" : "warn", null, null);

  const ready = streamOn && viewer && run && dur >= 3600000 && confirmed;
  const tag = $("#badgeState");
  tag.className = "chip " + (ready ? "ok" : "live");
  tag.textContent = ready ? "conditions réunies" : "en attente";
}

function paintSpark() {
  const runs = state.runs.slice(0, 12).reverse();
  const svg = $("#spark");
  const empty = $("#sparkEmpty");
  const peak = runs.reduce((m, r) => Math.max(m, runDurationMs(r)), 0);
  $("#sparkPeak").textContent = peak ? "max " + fmtClock(peak) : "—";
  if (runs.length < 2) {
    svg.hidden = true;
    empty.hidden = false;
    return;
  }
  svg.hidden = false;
  empty.hidden = true;
  const W = 320, H = 64, pad = 6;
  const pts = runs.map((r, i) => {
    const d = runDurationMs(r);
    const x = pad + (i * (W - pad * 2)) / (runs.length - 1);
    const y = H - pad - (peak ? (d / peak) * (H - pad * 2) : 0);
    return [x, y];
  });
  const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const area = `${line} L${W - pad} ${H} L${pad} ${H} Z`;
  const last = pts[pts.length - 1];
  svg.innerHTML = `
    <defs>
      <linearGradient id="sparkLine" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#6D7BFF"/><stop offset="55%" stop-color="#A78BFA"/><stop offset="100%" stop-color="#5BE3FF"/>
      </linearGradient>
      <linearGradient id="sparkArea" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(109,123,255,.30)"/><stop offset="100%" stop-color="rgba(109,123,255,0)"/>
      </linearGradient>
    </defs>
    <path class="area" d="${area}"/>
    <path class="line" d="${line}"/>
    <circle class="dot" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3"/>`;
}

function paintMiniRuns() {
  const box = $("#miniRuns");
  const runs = state.runs.slice(0, 4);
  if (!runs.length) {
    box.innerHTML = `<div class="empty">
      <svg class="ico"><use href="#i-play"/></svg>
      <b>Aucun run</b><span>Lance un dispatch ou attends le cron horaire.</span></div>`;
    return;
  }
  box.innerHTML = runs.map(r => `
    <div class="mini-run">
      <span class="num">#${r.run_number}</span>
      <div class="what">
        <b>${esc((r.head_commit && r.head_commit.message || "—").split("\n")[0].slice(0, 70))}</b>
        <small>${esc(r.event)} · ${esc(r.head_branch || "—")}</small>
      </div>
      ${statusTag(r)}
      <span class="when">${timeAgo(r.updated_at || r.created_at)}</span>
    </div>`).join("");
}

/* ---------- helpers runs ---------- */
const STATUS_LABEL = {
  queued: ["mute", "en file"], in_progress: ["live", "en cours"], completed: ["ok", "terminé"],
  requested: ["mute", "demandé"], waiting: ["mute", "en attente"], pending: ["mute", "en attente"],
};
const CONCLUSION_LABEL = {
  success: ["ok", "succès"], failure: ["bad", "échec"], cancelled: ["mute", "annulé"],
  skipped: ["mute", "ignoré"], timed_out: ["bad", "timeout"], action_required: ["warn", "action requise"],
};

function runDurationMs(r) {
  const start = new Date(r.run_started_at || r.created_at).getTime();
  const end = r.status === "completed" ? new Date(r.updated_at).getTime() : Date.now();
  return Math.max(0, end - start);
}
function runDuration(r) { return fmtDur(runDurationMs(r)); }

function statusTag(r) {
  const [cls, label] = r.status === "completed"
    ? (CONCLUSION_LABEL[r.conclusion] || ["mute", r.conclusion || "terminé"])
    : (STATUS_LABEL[r.status] || ["mute", r.status]);
  const live = ["in_progress", "queued", "requested", "waiting", "pending"].includes(r.status);
  return `<span class="run-status ${cls}">${live ? '<i class="led live"></i>' : ""}${esc(label)}</span>`;
}

/* ============================================================
   configuration
   ============================================================ */
function fieldValue(key) {
  return String(state.config[key] ?? "");
}

function fieldHTML(f) {
  const raw = fieldValue(f.key);
  const isSet = hasVar(f.key) || raw !== "";
  const badge = `<span class="state${isSet ? " set" : ""}">${isSet ? "défini" : "absent"}</span>`;

  if (f.kind === "toggle") {
    return `<div class="toggle-field" data-field="${f.key}">
      <div class="tl"><b>${esc(f.label)}</b><small>${esc(f.hint || "")}</small></div>
      <button type="button" class="switch" role="switch" data-toggle="${f.key}"
        aria-checked="${raw === "1"}" aria-label="${esc(f.label)}"></button>
    </div>`;
  }

  if (f.kind === "range") {
    const val = Number(raw) >= 30 ? Number(raw) : 340;
    const pct = ((val - f.min) / (f.max - f.min)) * 100;
    return `<div class="field" data-field="${f.key}">
      <div class="fhead"><label class="fl" for="f-${f.key}">${esc(f.label)}</label>${badge}</div>
      <input type="range" id="f-${f.key}" data-range="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}"
        value="${val}" style="--p:${pct}%">
      <div class="foot-note"><span class="hint">${esc(f.hint || "")}</span><span class="mono" data-out="${f.key}">${fmtClock(val * 60000)}</span></div>
    </div>`;
  }

  if (f.kind === "textarea") {
    return `<div class="field${f.full ? " fields-full" : ""}" data-field="${f.key}">
      <div class="fhead"><label class="fl" for="f-${f.key}">${esc(f.label)}</label>${badge}</div>
      <textarea id="f-${f.key}" data-input="${f.key}" maxlength="${f.max || 4000}"
        placeholder="${esc(f.placeholder || "")}" spellcheck="false">${esc(raw)}</textarea>
      <div class="foot-note"><span class="hint">${esc(f.hint || "")}</span>
        <span class="mono${raw.length > (f.max || 2000) * 0.92 ? " count-warn" : ""}" data-counter="${f.key}">${raw.length} / ${f.max || 2000}</span></div>
    </div>`;
  }

  const type = f.kind === "number" ? "number" : "text";
  const extra = f.kind === "number"
    ? `min="${f.min ?? 0}" step="${f.step ?? 1}"`
    : `inputmode="numeric"`;
  return `<div class="field" data-field="${f.key}">
    <div class="fhead"><label class="fl" for="f-${f.key}">${esc(f.label)}</label>${badge}</div>
    <input type="${type}" id="f-${f.key}" data-input="${f.key}" value="${esc(raw)}"
      placeholder="${esc(f.placeholder || "")}" spellcheck="false" autocomplete="off" ${extra}>
    <div class="foot-note"><span class="hint">${esc(f.hint || "")}</span>${f.suffix ? `<span class="mono">${esc(f.suffix)}</span>` : ""}</div>
  </div>`;
}

function renderConfig(force = false) {
  // ne pas écraser une saisie en cours lors d'une synchro automatique
  if (!force && Object.keys(state.dirty).length) return;
  const wrap = $("#configGroups");
  if (!state.token) {
    wrap.innerHTML = `<div class="panel card"><div class="empty">
      <svg class="ico"><use href="#i-lock"/></svg>
      <b>Token requis</b><span>Connecte le repo dans réglages pour lire et écrire la configuration.</span>
      <button class="btn brand sm" data-go="settings">Ouvrir réglages</button></div></div>`;
    return;
  }
  wrap.classList.add("stagger");
  wrap.innerHTML = SCHEMA.map(g => `
    <div class="panel group">
      <div class="group-head">
        <svg class="ico"><use href="${g.icon}"/></svg>
        <h2>${esc(g.title)}</h2>
      </div>
      <p class="group-desc">${esc(g.desc)}</p>
      <div class="fields-2">${g.fields.map(fieldHTML).join("")}</div>
    </div>`).join("");
  syncDirtyUI();
  renderRawVars();
}

function renderConfigRoute() {
  renderConfig();
}

function markDirty(key, value) {
  const original = String(state.config[key] ?? "");
  const now = String(value ?? "");
  state.config[key] = now;
  if (now === original) delete state.dirty[key];
  else state.dirty[key] = now;

  const field = $(`[data-field="${key}"]`);
  if (field) field.classList.toggle("is-dirty", key in state.dirty);

  const counter = $(`[data-counter="${key}"]`);
  if (counter) {
    const max = (SCHEMA.flatMap(g => g.fields).find(f => f.key === key) || {}).max || 2000;
    counter.textContent = `${now.length} / ${max}`;
    counter.classList.toggle("count-warn", now.length > max * 0.92);
  }
  const out = $(`[data-out="${key}"]`);
  if (out) out.textContent = fmtClock(Number(now || 0) * 60000);
  syncDirtyUI();
}

function paintConfigCount() {
  const n = Object.keys(state.dirty).length;
  const bar = $("#savebar");
  if (bar) bar.classList.toggle("show", n > 0);
  const c = $("#dirtyCount");
  if (c) c.textContent = String(n);
  $$("#saveConfig, #saveConfig2").forEach(b => { b.disabled = n === 0 || state.saving; });
}

function syncDirtyUI() {
  paintConfigCount();
}

async function saveConfig() {
  const entries = Object.entries(state.dirty);
  if (!entries.length) return;
  if (!state.token) return toast("Token requis", "Connecte le repo d'abord.", "err");
  state.saving = true;
  paintConfigCount();

  const btn = $("#saveConfig2");
  let done = 0;
  try {
    for (const [name, value] of entries) {
      if (btn) btn.textContent = `enregistrement ${++done}/${entries.length}…`;
      if (String(value).trim() === "") {
        if (hasVar(name)) {
          await gh(`${repoPath()}/actions/variables/${encodeURIComponent(name)}`, { method: "DELETE" });
        }
      } else {
        await writeVar(name, value);
      }
    }
    toast("Configuration enregistrée", `${entries.length} valeur(s) — prise en compte au prochain run.`, "ok");
    state.dirty = {};
    await refreshVars();
  } catch (e) {
    toast("Enregistrement interrompu", e.message, "err", 7000);
  } finally {
    state.saving = false;
    if (btn) btn.textContent = "Enregistrer";
    paintConfigCount();
  }
}

async function setVar(name, value, quiet = false) {
  if (!state.token) return toast("Token requis", "Connecte le repo d'abord.", "err");
  try {
    await writeVar(name, String(value));
    delete state.dirty[name];
    if (!quiet) toast("Variable mise à jour", `${name} = ${value}`, "ok");
    renderAll();
  } catch (e) {
    toast("Écriture refusée", e.message, "err", 6000);
  }
}

function renderRawVars() {
  const body = $("#rawBody");
  if (!body) return;
  if (!state.vars.length) {
    body.innerHTML = `<tr><td colspan="4"><div class="empty"><b>Aucune variable</b><span>Écris la première.</span></div></td></tr>`;
    return;
  }
  body.innerHTML = state.vars.map(v => `
    <tr data-name="${esc(v.name)}">
      <td class="nm">${esc(v.name)}</td>
      <td class="val" title="${esc(v.value)}">${esc(v.value) || '<span style="color:#5D6577">vide</span>'}</td>
      <td class="meta">${fmtDate(v.updated_at)}</td>
      <td class="acts">
        <button class="btn sm" data-act="edit-var">modifier</button>
        <button class="btn sm danger" data-act="del-var">supprimer</button>
      </td>
    </tr>`).join("");
}

function varModal(name = "", value = "") {
  openModal({
    eyebrow: "actions/variables",
    title: name ? "Modifier " + name : "Nouvelle variable",
    sub: "Écrite immédiatement sur le repo. Vide = suppression.",
    body: `
      <div class="field"><label class="fl" for="mVarName">Nom</label>
        <input id="mVarName" class="mono" value="${esc(name)}" placeholder="MA_VARIABLE" autocomplete="off" spellcheck="false"></div>
      <div class="field"><label class="fl" for="mVarValue">Valeur</label>
        <textarea id="mVarValue" class="mono" placeholder="valeur">${esc(value)}</textarea></div>`,
    submit: name ? "Enregistrer" : "Créer",
    onSubmit: async () => {
      const n = $("#mVarName").value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      const val = $("#mVarValue").value;
      if (!n) throw new Error("nom vide");
      if (val.trim() === "") {
        await gh(`${repoPath()}/actions/variables/${encodeURIComponent(n)}`, { method: "DELETE" });
        toast("Variable supprimée", n, "ok");
      } else {
        await writeVar(n, val);
        toast("Variable enregistrée", `${n} (${val.length} car.)`, "ok");
      }
      await refreshVars();
    },
  });
}

/* ---------- interactions config ---------- */
function bindConfig() {
  const groups = $("#configGroups");

  groups.addEventListener("input", e => {
    const input = e.target.closest("[data-input]");
    if (input) { markDirty(input.dataset.input, input.value); return; }
    const range = e.target.closest("[data-range]");
    if (range) {
      const pct = ((Number(range.value) - Number(range.min)) / (Number(range.max) - Number(range.min))) * 100;
      range.style.setProperty("--p", pct + "%");
      markDirty(range.dataset.range, range.value);
    }
  });

  groups.addEventListener("click", e => {
    const sw = e.target.closest("[data-toggle]");
    if (sw) {
      const next = sw.getAttribute("aria-checked") !== "true";
      sw.setAttribute("aria-checked", String(next));
      markDirty(sw.dataset.toggle, next ? "1" : "0");
      return;
    }
    const nav = e.target.closest("[data-go]");
    if (nav) go(nav.dataset.go);
  });

  $("#rawBody").addEventListener("click", e => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const name = btn.closest("tr").dataset.name;
    const row = state.vars.find(v => v.name === name);
    if (btn.dataset.act === "edit-var") varModal(name, row?.value || "");
    if (btn.dataset.act === "del-var") {
      confirmAction({
        eyebrow: "suppression",
        title: "Supprimer " + name + " ?",
        sub: "Le workflow lira une variable vide au prochain run.",
        submit: "Supprimer", danger: true,
        onSubmit: async () => {
          await gh(`${repoPath()}/actions/variables/${encodeURIComponent(name)}`, { method: "DELETE" });
          toast("Variable supprimée", name, "ok");
          await refreshVars();
        },
      });
    }
  });

  $("#rawToggle").addEventListener("click", () => {
    const w = $("#rawWrap");
    w.hidden = !w.hidden;
    $("#rawToggle").textContent = w.hidden ? "afficher" : "masquer";
  });

  $("#newVarBtn").addEventListener("click", () => varModal());
  $("#reloadVars").addEventListener("click", () => syncAll());
  $("#saveConfig").addEventListener("click", saveConfig);
  $("#saveConfig2").addEventListener("click", saveConfig);
  $("#discardConfig").addEventListener("click", () => {
    state.dirty = {};
    state.config = Object.fromEntries(state.vars.map(v => [v.name, v.value]));
    renderConfig();
  });
}

/* ============================================================
   secrets
   ============================================================ */
function renderSecrets() {
  const presets = $("#secretPresets");
  presets.innerHTML = SECRET_PRESETS.map(n => `
    <button class="chip${hasSecret(n) ? " has" : ""}" data-preset="${esc(n)}">${esc(n)}</button>`).join("");

  const list = $("#secretList");
  if (!state.token) {
    list.innerHTML = `<div class="empty">
      <svg class="ico"><use href="#i-lock"/></svg>
      <b>Token requis</b><span>Connecte le repo dans réglages pour gérer les secrets.</span>
      <button class="btn brand sm" data-go="settings">Ouvrir réglages</button></div>`;
    return;
  }
  if (!state.secrets.length) {
    list.innerHTML = `<div class="empty">
      <svg class="ico"><use href="#i-key"/></svg>
      <b>Aucun secret</b><span>Écris le premier — DISCORD_TOKEN.</span></div>`;
    return;
  }
  list.innerHTML = state.secrets.map(s => `
    <div class="list-row row-secret" data-name="${esc(s.name)}">
      <div class="name"><svg class="ico"><use href="#i-lock"/></svg><span class="trunc">${esc(s.name)}</span></div>
      <span class="meta">${fmtDate(s.updated_at)}</span>
      <span class="meta">repo</span>
      <div class="acts">
        <button class="btn sm" data-act="edit-secret">réécrire</button>
        <button class="btn sm danger" data-act="del-secret">supprimer</button>
      </div>
    </div>`).join("");
}

function secretModal(name = "") {
  openModal({
    eyebrow: "actions/secrets",
    title: name ? "Réécrire " + name : "Nouveau secret",
    sub: "Chiffré dans le navigateur avec crypto_box_seal, puis envoyé à GitHub.",
    body: `
      <div class="field"><label class="fl" for="mSecretName">Nom</label>
        <input id="mSecretName" class="mono" value="${esc(name)}" placeholder="DISCORD_TOKEN" autocomplete="off" spellcheck="false"></div>
      <div class="field"><label class="fl" for="mSecretValue">Valeur</label>
        <textarea id="mSecretValue" class="mono" placeholder="valeur du secret — jamais relue après écriture" spellcheck="false" autocomplete="off"></textarea>
        <p class="hint">GitHub ne renvoie jamais la valeur. Pour la changer, réécris-la : l'écriture écrase.</p></div>`,
    submit: "Écrire le secret",
    onSubmit: async () => {
      const n = $("#mSecretName").value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      const val = $("#mSecretValue").value;
      if (!n) throw new Error("nom vide");
      if (!val) throw new Error("valeur vide");
      const encrypted_value = await sealSecret(val);
      await gh(`${repoPath()}/actions/secrets/${encodeURIComponent(n)}`, {
        method: "PUT",
        body: { encrypted_value, key_id: state.pubKey.name },
      });
      toast("Secret écrit", n + " — actif au prochain run.", "ok");
      await refreshSecrets();
    },
  });
}

function deleteSecret(name) {
  confirmAction({
    eyebrow: "suppression",
    title: "Supprimer " + name + " ?",
    sub: "Le workflow ne verra plus ce secret. Action irréversible.",
    submit: "Supprimer", danger: true,
    onSubmit: async () => {
      await gh(`${repoPath()}/actions/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });
      toast("Secret supprimé", name, "ok");
      await refreshSecrets();
    },
  });
}

/* ============================================================
   runs
   ============================================================ */
function renderRuns() {
  const list = $("#runList");
  const runs = state.runs;
  const completed = runs.filter(r => r.status === "completed");
  const ok = completed.filter(r => r.conclusion === "success").length;
  const bad = completed.filter(r => ["failure", "timed_out"].includes(r.conclusion)).length;
  const avg = completed.length
    ? completed.reduce((s, r) => s + runDurationMs(r), 0) / completed.length
    : 0;

  $("#stTotal").textContent = String(runs.length);
  $("#stOk").textContent = String(ok);
  $("#stBad").textContent = String(bad);
  $("#stAvg").textContent = avg ? fmtClock(avg) : "—";

  if (!state.token) {
    list.innerHTML = `<div class="empty">
      <svg class="ico"><use href="#i-lock"/></svg>
      <b>Token requis</b><span>Connecte le repo pour lire l'historique.</span>
      <button class="btn brand sm" data-go="settings">Ouvrir réglages</button></div>`;
    return;
  }
  if (!runs.length) {
    list.innerHTML = `<div class="empty">
      <svg class="ico"><use href="#i-play"/></svg>
      <b>Aucun run</b><span>Lance un dispatch ou attends le cron horaire.</span></div>`;
    return;
  }

  list.innerHTML = runs.map(r => {
    const live = ["in_progress", "queued", "requested", "waiting", "pending"].includes(r.status);
    return `<div class="list-row row-run" data-id="${r.id}">
      <span class="mono">#${r.run_number}</span>
      <span>${statusTag(r)}</span>
      <span class="run-msg" title="${esc((r.head_commit && r.head_commit.message || "").trim())}">${esc((r.head_commit && r.head_commit.message || "—").split("\n")[0])}</span>
      <span class="run-dur">${runDuration(r)}</span>
      <span class="run-when">${timeAgo(r.updated_at || r.created_at)}</span>
      <div class="acts">
        ${live ? `<button class="btn sm danger" data-act="cancel">arrêter</button>` : ""}
        <a class="btn sm" href="${esc(r.html_url)}" target="_blank" rel="noopener">ouvrir</a>
      </div>
    </div>`;
  }).join("");
}

function renderRunsRoute() {
  if (!state.runs.length && state.token) loadRuns(true);
  renderRuns();
}

async function dispatchRun() {
  if (!state.token) return toast("Token requis", "Connecte le repo d'abord.", "err");
  if (state.activeRun) return toast("Run déjà en cours", "Attends la fin ou arrête-le.", "warn");
  const btns = $$("#dispatchBtn, #dispatchBtn2");
  btns.forEach(b => b.setAttribute("aria-busy", "true"));
  try {
    await gh(`${repoPath()}/actions/workflows/${encodeURIComponent(state.wf)}/dispatches`, {
      method: "POST", body: { ref: state.defaultBranch || "main" },
    });
    toast("Run lancé", `${state.wf} · ${state.defaultBranch || "main"} — démarrage en quelques secondes.`, "ok");
    setTimeout(() => loadRuns(true), 2500);
    setTimeout(() => loadRuns(true), 7000);
  } catch (e) {
    toast("Dispatch impossible", e.message, "err", 7000);
  } finally {
    btns.forEach(b => b.removeAttribute("aria-busy"));
  }
}

async function cancelRun() {
  const run = state.activeRun;
  if (!run) return toast("Aucun run actif", "Rien à arrêter.", "warn");
  confirmAction({
    eyebrow: "run #" + run.run_number,
    title: "Arrêter le run ?",
    sub: "Le job est annulé côté GitHub. Le cron relancera au prochain créneau.",
    submit: "Arrêter", danger: true,
    onSubmit: async () => {
      await gh(`${repoPath()}/actions/runs/${run.id}/cancel`, { method: "POST" });
      toast("Arrêt demandé", "run #" + run.run_number + " — annulation en cours.", "warn");
      setTimeout(() => loadRuns(true), 3000);
    },
  });
}

/* ============================================================
   réglages
   ============================================================ */
const setIfIdle = (el, value) => {
  if (!el) return;
  if (document.activeElement === el) return;
  el.value = value;
};

function renderSettings() {
  const chip = $("#authChip");
  chip.className = "chip " + (!state.token ? "" : state.apiOk ? "ok" : "bad");
  chip.textContent = !state.token ? "déconnecté" : state.apiOk ? "connecté" : "erreur";

  setIfIdle($("#ownerInput"), state.owner);
  setIfIdle($("#repoInput"), state.repo);
  setIfIdle($("#wfInput"), state.wf);
  setIfIdle($("#panelRepoInput"), state.panelRepo);
  $("#tokenInput").placeholder = state.token ? "••••••••  token enregistré" : "ghp_…";
  $("#targetHint").textContent = `${state.owner}/${state.repo} · ${state.wf}`;

  const box = $("#accountBox");
  if (state.login) {
    box.hidden = false;
    $("#accountName").textContent = "@" + state.login;
    $("#accountRepo").textContent = `${state.owner}/${state.repo}`;
    const av = $("#accountAvatar");
    if (state.avatar) { av.src = state.avatar; av.hidden = false; } else { av.hidden = true; }
  } else {
    box.hidden = true;
  }

  const keys = ["token", "owner", "repo", "wf", "panelRepo", "login", "avatar", "pers"].filter(k => store.get(k) !== null);
  $("#storageInfo").textContent = keys.length + " clé(s) locale(s)";
}

/* ---------- déploiement ---------- */
function bytesToB64(bytes) {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(s);
}

const PANEL_FILES = ["index.html", "assets/style.css", "assets/app.js"];

async function deployPanel() {
  if (!state.token) return toast("Token requis", "Connecte le repo d'abord.", "err");
  const repo = state.panelRepo || DEFAULTS.panelRepo;

  confirmAction({
    eyebrow: "publication",
    title: "Publier sur " + repo + " ?",
    sub: "Les trois fichiers du panel sont envoyés par l'API Contents. Un commit par fichier.",
    submit: "Publier", danger: false,
    onSubmit: async () => {
      const out = $("#deployState");
      let branch = "main";
      try {
        const info = await gh(`/repos/${state.owner}/${repo}`);
        branch = info.default_branch || "main";
      } catch (e) {
        if (e.status === 404) throw new Error(`repo ${state.owner}/${repo} introuvable`);
      }

      for (let i = 0; i < PANEL_FILES.length; i++) {
        const path = PANEL_FILES[i];
        if (out) out.textContent = `envoi ${i + 1}/${PANEL_FILES.length} · ${path}`;
        const res = await fetch(path, { cache: "no-store" });
        if (!res.ok) throw new Error(`lecture locale de ${path} impossible (${res.status})`);
        const bytes = new Uint8Array(await res.arrayBuffer());

        const api = `/repos/${state.owner}/${repo}/contents/${path}`;
        let sha;
        try { const cur = await gh(api + "?ref=" + encodeURIComponent(branch)); sha = cur.sha; }
        catch (e) { if (e.status !== 404) throw e; }

        await gh(api, {
          method: "PUT",
          body: {
            message: `panel · ${path}`,
            content: bytesToB64(bytes),
            branch,
            ...(sha ? { sha } : {}),
          },
        });
      }
      if (out) out.textContent = "publié · " + new Date().toLocaleTimeString("fr-FR", { hour12: false });
      toast("Panel publié", `${state.owner}/${repo}@${branch} — GitHub Pages reconstruit dans ~1 min.`, "ok", 7000);
    },
  });
}

/* ============================================================
   interactions globales
   ============================================================ */
function bindGlobal() {
  $("#nav").addEventListener("click", e => {
    const b = e.target.closest(".nav-item");
    if (b) go(b.dataset.route);
  });
  $("#tabbar").addEventListener("click", e => {
    const b = e.target.closest("button[data-route]");
    if (b) go(b.dataset.route);
  });
  $("#sideConn").addEventListener("click", () => go("settings"));

  $$("#syncBtn, #syncBtn2").forEach(b => b.addEventListener("click", () => syncAll()));
  $("#dispatchBtn").addEventListener("click", dispatchRun);
  $("#dispatchBtn2").addEventListener("click", dispatchRun);
  $("#cancelBtn").addEventListener("click", cancelRun);
  $("#refreshRuns").addEventListener("click", () => loadRuns());
  $("#seeAllRuns").addEventListener("click", () => go("runs"));
  $("#newSecretBtn").addEventListener("click", () => secretModal());

  $("#persConfirm").addEventListener("change", e => {
    store.set("pers", e.target.checked);
    paintBadge();
  });

  /* secrets */
  $("#secretPresets").addEventListener("click", e => {
    const b = e.target.closest("[data-preset]");
    if (b) secretModal(b.dataset.preset);
  });
  $("#secretList").addEventListener("click", e => {
    const nav = e.target.closest("[data-go]");
    if (nav) return go(nav.dataset.go);
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const name = btn.closest("[data-name]").dataset.name;
    if (btn.dataset.act === "edit-secret") secretModal(name);
    if (btn.dataset.act === "del-secret") deleteSecret(name);
  });

  /* runs */
  $("#runList").addEventListener("click", e => {
    const nav = e.target.closest("[data-go]");
    if (nav) return go(nav.dataset.go);
    const btn = e.target.closest("button[data-act]");
    if (btn && btn.dataset.act === "cancel") cancelRun();
  });

  /* modal */
  $("#modalClose").addEventListener("click", closeModal);
  $("#overlay").addEventListener("mousedown", e => { if (e.target.id === "overlay") closeModal(); });

  /* palette */
  $("#paletteBtn").addEventListener("click", openPalette);
  $("#palette").addEventListener("mousedown", e => { if (e.target.id === "palette") closePalette(); });
  $("#paletteInput").addEventListener("input", e => { paletteIndex = 0; renderPalette(e.target.value); });
  $("#paletteInput").addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { e.preventDefault(); paletteIndex = Math.min(paletteIndex + 1, paletteItems.length - 1); renderPalette($("#paletteInput").value); }
    if (e.key === "ArrowUp") { e.preventDefault(); paletteIndex = Math.max(paletteIndex - 1, 0); renderPalette($("#paletteInput").value); }
    if (e.key === "Enter") { e.preventDefault(); runPalette(paletteIndex); }
  });
  $("#paletteList").addEventListener("click", e => {
    const b = e.target.closest(".palette-item");
    if (b) runPalette(Number(b.dataset.i));
  });
  $("#paletteList").addEventListener("mousemove", e => {
    const b = e.target.closest(".palette-item");
    if (b && Number(b.dataset.i) !== paletteIndex) {
      paletteIndex = Number(b.dataset.i);
      $$("#paletteList .palette-item").forEach(x => x.classList.toggle("sel", Number(x.dataset.i) === paletteIndex));
    }
  });

  /* clavier */
  document.addEventListener("keydown", e => {
    const typing = e.target.matches("input,textarea,select") || e.target.isContentEditable;
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); $("#palette").hidden ? openPalette() : closePalette(); return; }

    if (e.key === "Escape") {
      if (!$("#overlay").hidden) return closeModal();
      if (!$("#palette").hidden) return closePalette();
    }
    if (typing || mod || e.altKey) return;

    const map = { "1": "console", "2": "config", "3": "secrets", "4": "runs", "5": "settings" };
    if (map[e.key]) { e.preventDefault(); return go(map[e.key]); }
    if (e.key.toLowerCase() === "r") { e.preventDefault(); return syncAll(); }
    if (e.key.toLowerCase() === "d") { e.preventDefault(); return dispatchRun(); }
    if (e.key === "/" || e.key === "k") { e.preventDefault(); return openPalette(); }
  });

  /* réglages */
  $("#revealToken").addEventListener("click", () => {
    const i = $("#tokenInput");
    i.type = i.type === "password" ? "text" : "password";
  });

  $("#saveTokenBtn").addEventListener("click", async e => {
    const value = $("#tokenInput").value.trim();
    if (!value) return toast("Token vide", "Colle un personal access token.", "err");
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = "connexion…";
    state.token = value;
    store.set("token", value);
    try {
      const u = await gh("/user");
      state.login = u.login;
      state.avatar = u.avatar_url || "";
      store.set("login", u.login);
      store.set("avatar", state.avatar);
      $("#tokenInput").value = "";
      toast("Connecté", "@" + u.login, "ok");
      await syncAll({ silent: true });
    } catch (err) {
      state.token = store.get("token", "");
      toast("Token refusé", err.message, "err", 7000);
    } finally {
      btn.disabled = false; btn.textContent = "Connexion";
      renderSettings();
      paintChrome();
    }
  });

  $("#testTokenBtn").addEventListener("click", async e => {
    const typed = $("#tokenInput").value.trim();
    if (typed) return $("#saveTokenBtn").click();
    if (!state.token) return toast("Aucun token", "Renseigne le champ puis connexion.", "err");
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const u = await gh("/user");
      state.login = u.login; store.set("login", u.login);
      toast("Token valide", "@" + u.login + " — scopes : " + (u.plan ? "repo" : "vérifié"), "ok");
      paintChrome(); renderSettings();
    } catch (err) {
      toast("Test échoué", err.message, "err", 6000);
    } finally { btn.disabled = false; }
  });

  $("#clearTokenBtn").addEventListener("click", () => {
    confirmAction({
      eyebrow: "déconnexion",
      title: "Effacer le token ?",
      sub: "Il sera retiré de ce navigateur. Le repo n'est pas modifié.",
      submit: "Effacer", danger: true,
      onSubmit: async () => {
        state.token = ""; state.login = ""; state.avatar = ""; state.apiOk = false;
        state.secrets = []; state.vars = []; state.runs = []; state.activeRun = null;
        ["token", "login", "avatar", "lastSync"].forEach(store.del);
        setSync("", "jamais synchronisé");
        toast("Déconnecté", "Token effacé du navigateur.", "warn");
        renderAll();
      },
    });
  });

  $("#saveTargetBtn").addEventListener("click", async () => {
    const owner = $("#ownerInput").value.trim();
    const repo = $("#repoInput").value.trim();
    const wf = $("#wfInput").value.trim() || DEFAULTS.wf;
    const panelRepo = $("#panelRepoInput").value.trim() || DEFAULTS.panelRepo;
    if (!owner || !repo) return toast("Cible invalide", "Owner et repo sont requis.", "err");
    state.owner = owner; state.repo = repo; state.wf = wf; state.panelRepo = panelRepo;
    store.set("owner", owner); store.set("repo", repo); store.set("wf", wf); store.set("panelRepo", panelRepo);
    state.pubKey = null;
    toast("Cible appliquée", `${owner}/${repo} · ${wf}`, "ok");
    paintChrome(); renderSettings();
    await syncAll({ silent: true });
  });

  $("#deployBtn").addEventListener("click", deployPanel);

  $("#resetBtn").addEventListener("click", () => {
    confirmAction({
      eyebrow: "zone sensible",
      title: "Vider le stockage local ?",
      sub: "Token, cible et préférences de ce navigateur. Rien côté GitHub.",
      submit: "Tout vider", danger: true,
      onSubmit: async () => {
        ["token", "owner", "repo", "wf", "panelRepo", "login", "avatar", "pers", "lastSync"].forEach(store.del);
        state.token = ""; state.login = ""; state.avatar = ""; state.apiOk = false;
        state.owner = DEFAULTS.owner; state.repo = DEFAULTS.repo;
        state.wf = DEFAULTS.wf; state.panelRepo = DEFAULTS.panelRepo;
        state.secrets = []; state.vars = []; state.runs = []; state.activeRun = null;
        state.config = {}; state.dirty = {}; state.pubKey = null; state.lastSync = null;
        setSync("", "jamais synchronisé");
        toast("Stockage vidé", "Tout repart de zéro.", "warn");
        renderAll();
      },
    });
  });

  window.addEventListener("beforeunload", e => {
    if (Object.keys(state.dirty).length) { e.preventDefault(); e.returnValue = ""; }
  });
}

/* ============================================================
   boucles
   ============================================================ */
function startTicks() {
  setInterval(() => {
    $("#clock").textContent = new Date().toLocaleTimeString("fr-FR", { hour12: false });
    if (state.route === "console") paintRunClock();
  }, 1000);

  let tick = 0;
  setInterval(() => {
    tick++;
    if (document.hidden || !state.token) return;
    if (state.route === "runs" && tick % 30 === 0) loadRuns(true);
    if (state.route === "console" && tick % 30 === 0) loadRuns(true);
    if (tick % 300 === 0) syncAll({ silent: true });
  }, 1000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.token) loadRuns(true);
  });
}

/* ============================================================
   init
   ============================================================ */
function init() {
  bindGlobal();
  bindConfig();

  if (state.lastSync && state.token) {
    setSync(state.apiOk ? "ok" : "", "à jour · " + new Date(state.lastSync).toLocaleTimeString("fr-FR", { hour12: false }));
  }

  const route = (location.hash || "").replace(/^#\//, "") || "console";
  go(route, false);

  paintChrome();
  renderAll();
  startTicks();

  if (!state.token) {
    setTimeout(() => toast("Aucun token", "Réglages → colle un PAT limité au repo, puis synchronise.", "warn", 6500), 700);
  } else {
    syncAll({ silent: true });
  }
}

window.addEventListener("hashchange", () => {
  const route = (location.hash || "").replace(/^#\//, "") || "console";
  if (route !== state.route) go(route, false);
});

init();

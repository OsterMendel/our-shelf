"use strict";
/* Our Shelf: shows only approved artists and podcasts.
   Spotify's web player runs inside this page, so the phone needs no Spotify app. */

const CFG = window.SHELF_CONFIG || {};
const API = CFG.apiBase || "https://api.spotify.com/v1";
const ACCOUNTS = CFG.accountsBase || "https://accounts.spotify.com";
// Spotify's web player asks for the email and private scopes; this app never reads either.
const VERSION = 7;
const SCOPES = "streaming user-read-email user-read-private user-modify-playback-state user-read-playback-position";
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, "");
const $ = id => document.getElementById(id);

/* ---------- small helpers ---------- */
const store = {
  get(k, d = null) { try { return JSON.parse(localStorage.getItem("shelf." + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem("shelf." + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem("shelf." + k); }
};
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v; // allowed by the page's security policy, unlike a style attribute
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}
const ICONS = {
  back: "M15.5 4 7.5 12l8 8 1.8-1.8L11 12l6.300-6.200z", down: "M4 8.500 12 16.500l8-8-1.800-1.800L12 13 5.800 6.700z",
  play: "M7 4.500v15l12.500-7.500z", pause: "M6.500 5h4v14h-4zM13.500 5h4v14h-4z",
  prev: "M6 5h2.500v14H6zM19 5v14L9.500 12z", next: "M15.500 5H18v14h-2.500zM5 5v14l9.500-7z"
};
function icon(name) {
  const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); p.setAttribute("d", ICONS[name]); s.append(p);
  return s;
}
const iconBtn = (name, label, onclick, cls = "") => h("button", { class: "icon " + cls, "aria-label": label, onclick }, icon(name));
const cover = (url, cls) => url ? h("img", { src: url, alt: "", loading: "lazy", class: cls }) : h("span", { class: "blank " + (cls || "") });
// Spotify lists images largest first; take the smallest that is still sharp enough.
function pic(images, min = 300) {
  const l = (images || []).filter(Boolean).sort((a, b) => (b.width || 0) - (a.width || 0));
  return (l.filter(i => i.width >= min).pop() || l[0] || {}).url || "";
}
const names = list => (list || []).map(a => a.name).join(", ");
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), hr = Math.floor(m / 60);
  return (hr ? hr + ":" + String(m % 60).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };
const mins = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + " min" : Math.floor(m / 60) + " hr" + (m % 60 ? " " + m % 60 + " min" : ""); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let toastTimer;
function toast(msg, ms = 4500) { const t = $("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), ms); }

/* ---------- signing in (PKCE: no secret anywhere) ---------- */
const clientId = () => CFG.clientId || store.get("clientId", "");
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function signIn() {
  const verifier = random(48), state = random(12);
  store.set("pkce", { verifier, state });
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  location.href = ACCOUNTS + "/authorize?" + new URLSearchParams({
    client_id: clientId(), response_type: "code", redirect_uri: REDIRECT, scope: SCOPES,
    state, code_challenge_method: "S256", code_challenge: challenge });
}
async function tokenRequest(params) {
  const r = await fetch(ACCOUNTS + "/api/token", { method: "POST", body: new URLSearchParams({ client_id: clientId(), ...params }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error_description || "Spotify did not accept the sign-in."), { status: r.status, code: j.error });
  const old = store.get("token", {});
  store.set("token", { access: j.access_token, refresh: j.refresh_token || old.refresh, until: Date.now() + (j.expires_in - 60) * 1000 });
}
async function finishSignIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return;
  const saved = store.get("pkce"); store.del("pkce");
  history.replaceState(null, "", REDIRECT);
  if (q.has("error")) return toast("Sign-in was cancelled.");
  if (!saved || saved.state !== q.get("state")) return toast("That sign-in expired. Please try again.");
  try { await tokenRequest({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: REDIRECT, code_verifier: saved.verifier }); }
  catch (e) { toast(e.message); }
}
let refreshing;
// Spotify replaces the sign-in each time it is renewed. If the app is open twice, only one copy may renew it.
function renew(old) {
  const run = async () => {
    await wait(200); // what the other copy just saved can take a moment to show up here
    const t = store.get("token");
    if (!t) throw signedOut();
    if (t.access === old) await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh });
  };
  return navigator.locks ? navigator.locks.request("shelf-sign-in", run) : run();
}
async function accessToken(force) {
  const t = store.get("token");
  if (!t) throw signedOut();
  if (!force && t.until > Date.now()) return t.access;
  refreshing ||= renew(t.access).finally(() => { refreshing = null; });
  try { await refreshing; } catch (e) {
    if (e.code !== "invalid_grant") throw e;
    await wait(800); // sign out only if no other copy has renewed it meanwhile
    if ((store.get("token")?.access ?? t.access) === t.access) throw signedOut();
  }
  return store.get("token").access;
}
function signedOut() { store.del("token"); setTimeout(render); return Object.assign(new Error("Please sign in to Spotify again."), { status: 401 }); }

/* ---------- Spotify requests ---------- */
let quietUntil = 0;
async function api(path, { method = "GET", body } = {}, retried) {
  if (Date.now() < quietUntil) throw Object.assign(new Error("Spotify asked us to pause requests for a moment. Try again shortly."), { status: 429 });
  const token = await accessToken();
  let r;
  try {
    r = await fetch(API + path, { method, headers: { Authorization: "Bearer " + token, ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body) });
  } catch { throw Object.assign(new Error("No connection. Check the internet and try again."), { status: 0 }); }
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* player commands may answer without JSON */ }
  if (r.ok) return j;
  if (r.status === 401 && !retried) { await accessToken(true); return api(path, { method, body }, true); }
  if (r.status === 429) quietUntil = Date.now() + (Number(r.headers.get("Retry-After")) || 5) * 1000;
  let msg = j?.error?.message || text || "Spotify had a problem (" + r.status + ").";
  if (r.status === 429) msg = "Spotify asked us to pause requests for a moment. Try again shortly.";
  if (r.status === 403 && /register|developer|dashboard/i.test(msg)) msg = "This Spotify account has not been added to your app yet. Add its email under User Management in the Spotify developer dashboard.";
  throw Object.assign(new Error(msg), { status: r.status, reason: j?.error?.reason });
}
// Page sizes allowed for personal apps have changed over time, so step down if Spotify refuses.
let pageSize = 50;
async function page(path, offset = 0) {
  const url = n => `${path}${path.includes("?") ? "&" : "?"}limit=${n}&offset=${offset}`;
  try { return await api(url(pageSize)); }
  catch (e) { if (e.status !== 400 || pageSize === 10) throw e; pageSize = 10; return api(url(10)); }
}

/* ---------- the approved list ---------- */
const shelf = () => store.get("list", { artist: [], show: [] });
const approved = (type, id) => shelf()[type].find(x => x.id === id);
function approve(type, item) {
  const l = shelf(), entry = { id: item.id, name: item.name, image: pic(item.images) }, i = l[type].findIndex(x => x.id === item.id);
  if (i < 0) l[type].push(entry); else l[type][i] = entry;
  store.set("list", l);
}
// Adds every Spotify artist or podcast link found in a text. Returns null if there are none.
async function addLinks(text) {
  const links = [...new Map([...text.matchAll(/(artist|show)[/:]([A-Za-z0-9]{22})/g)].map(m => [m[0].replace("/", ":"), m])).values()];
  if (!links.length) return null;
  let ok = 0;
  for (const [, type, id] of links) { try { approve(type, await api(`/${type}s/${id}`)); ok++; } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; } }
  return ok === links.length ? `Added ${ok}.` : `Added ${ok} of ${links.length}. The others were not found.`;
}
async function pasteList(e) {
  let text;
  try { text = await navigator.clipboard.readText(); }
  catch { go("/edit"); return toast("Press and hold the search box, choose Paste, then tap Search."); }
  const btn = e.target; btn.disabled = true; btn.textContent = "Adding…";
  try { toast(await addLinks(text) || "Copy the list first, then tap this again."); }
  catch (err) { toast(err.message); }
  render();
}
function unapprove(type, id) { const l = shelf(); l[type] = l[type].filter(x => x.id !== id); store.set("list", l); }

/* ---------- playing (Spotify's web player runs inside this page) ---------- */
// now: what the bar shows. job: what she chose, so nothing outside it gets played.
let now = store.get("now"), nowAt = 0, job = store.get("last"), player = null, deviceId = null;
let mustStart = true;   // the web player has nothing loaded, so Play has to send the choice again
let finished = false, switchingUntil = 0;
if (now) now.is_playing = false;
if (!job?.uris) job = now = null; // saved by an older version
let refused = "", trouble = "";  // refused: why the player cannot start. trouble: the last thing that went wrong while playing
let linked = null, linkedAt = 0; // whether the player reached Spotify, and since when
let starting = null, newToken = false, playTurn = 0;
const notes = [];                // what the player did, for the player check
const note = t => { notes.push((performance.now() / 1000).toFixed(1) + "s " + t); if (notes.length > 25) notes.shift(); };

// The hidden frame talks to Spotify's script with messages. Seeing them shows how far it got.
let alive = false, born = 0, loads = 0;
const FRAME = 'iframe[alt="Audio Playback Container"]', SDK_HOST = "https://sdk.scdn.co";
addEventListener("message", e => {
  const topic = e.data?.type === "SP_MESSAGE" && e.data.body?.topic;
  if (!topic || (e.origin !== SDK_HOST && !CFG.sdkUrl) || e.source !== document.querySelector(FRAME)?.contentWindow) return;
  if (!alive) note("frame answered (" + topic + ")");
  alive = true;
});

// Spotify's script keeps one hidden frame, and only the first player made in that frame ever becomes ready. It also says
// nothing when Spotify's server turns the player away. So a quiet player is reconnected, never replaced by a second one,
// and a truly fresh start loads the script and its frame again.
function loadPlayer() {
  if (player || !store.get("token")) return;
  born = Date.now(); alive = false; loads++;
  const make = () => {
    if (player || !store.get("token")) return;
    note("script loaded");
    const frame = document.querySelector(FRAME);
    if (!frame) note("no frame");
    else {
      frame.addEventListener("load", () => note("frame loaded"));
      // Spotify makes it 0 by 0 and just off the screen. If it did not answer like that, give it a little room on the screen.
      if (loads > 1) for (const [k, v] of [["width", "2px"], ["height", "2px"], ["left", "0"], ["top", "0"], ["opacity", "0.01"], ["pointer-events", "none"]]) frame.style.setProperty(k, v, "important");
    }
    const p = player = new Spotify.Player({ name: "Our Shelf", volume: 1, enableMediaSession: true,
      getOAuthToken: cb => { note("asked for the sign-in"); const force = newToken; newToken = false; accessToken(force).then(cb, e => { refused = e.message; note("sign-in failed: " + e.message); }); } });
    const on = (name, fn) => p.addListener(name, e => { if (player === p) fn(e); });
    const problem = (name, advice) => on(name, e => { const why = name.replace("_", " ") + (e?.message ? ": " + e.message : ""); note(why); if (!deviceId) refused = advice + " (" + why + ")"; });
    on("ready", e => { note("ready"); deviceId = e.device_id; refused = ""; });
    on("not_ready", () => { note("not ready"); deviceId = null; mustStart = true; });
    on("player_state_changed", onState);
    on("autoplay_failed", () => { note("needs a tap"); if (now) { now.is_playing = false; drawPlayer(); } toast("Tap play to start.", 15000); });
    problem("initialization_error", "This browser cannot play Spotify. Try Safari on iPhone or Chrome on Android.");
    problem("authentication_error", "Spotify did not accept the sign-in for playing. Sign out and in again.");
    problem("account_error", "Playing needs a Spotify Premium account.");
    on("authentication_error", () => { newToken = true; });
    on("playback_error", e => { trouble = "playback error: " + e?.message; note(trouble); toast("Spotify could not play that one. (" + trouble + ")", 15000); });
    connect();
  };
  if (window.Spotify) return make();
  window.onSpotifyWebPlaybackSDKReady = make;
  document.head.append(h("script", { src: CFG.sdkUrl || "https://sdk.scdn.co/spotify-player.js", "data-sdk": "1", onerror: () => { refused = "Spotify's player could not be downloaded."; note("download failed"); } }));
}
function connect() {
  const p = player, at = linkedAt = Date.now(); linked = null;
  p.connect().then(ok => { if (player !== p || linkedAt !== at) return; linked = !!ok; linkedAt = Date.now(); note(ok ? "connected" : "could not connect"); });
}
function reconnect() { note("reconnecting"); player.disconnect(); connect(); }
function reloadPlayer() {
  note("starting over");
  player?.disconnect(); player = deviceId = linked = null; mustStart = true; refused = "";
  document.querySelectorAll("script[data-sdk], " + FRAME).forEach(x => x.remove());
  delete window.Spotify;
  loadPlayer();
}
const readyDevice = () => starting ??= getReady().finally(() => { starting = null; });
async function getReady() {
  let reloads = 0;
  loadPlayer();
  for (let i = 0; i < 190 && !deviceId; i++) { // about 48 seconds
    const quiet = Date.now() - linkedAt;
    if (!store.get("token")) throw new Error("Please sign in to Spotify again.");
    const age = Date.now() - born;
    if (refused ? reloads < 1 : reloads < 2 && age > (alive || !player ? 20000 : 12000)) { reloads++; reloadPlayer(); }
    else if (refused) break;
    else if (player && (linked ? quiet > 4000 : linked === false && quiet > 1500)) reconnect();
    await wait(250);
  }
  if (!deviceId) throw new Error("The player did not start. " + (refused || "Spotify did not answer. Open Change what's here and tap Check the player."));
  return deviceId;
}
// Phones only allow sound that begins with a tap, so this must run directly inside the tap.
const allowSound = () => { player?.activateElement(); };

// choice: { body, fallback, uris, titles }. body goes to Spotify; uris and titles are all that may play.
async function play(choice, change = {}) {
  allowSound();
  const mine = ++playTurn;
  toast(deviceId ? "Starting…" : "Starting the player…", 60000); // stays until it plays or says why not
  const slow = setTimeout(() => mine === playTurn && toast("Still starting the player. The first time can take up to a minute…", 60000), 6000);
  try {
    let id = await readyDevice();
    if (mine !== playTurn) return; // she tapped something else while waiting
    job = choice; store.set("last", job); finished = false; switchingUntil = Date.now() + 8000;
    const send = async body => {
      for (let i = 0; ; i++) {
        try { return await api("/me/player/play?device_id=" + encodeURIComponent(id), { method: "PUT", body: { ...body, ...change } }); }
        catch (e) {
          if (e.status !== 404 || i === 5) throw e;
          await wait(900); // Spotify can take a moment to notice a new player
          if (i === 1) await api("/me/player", { method: "PUT", body: { device_ids: [id] } }).catch(() => {}); // or needs telling
          if (i === 3) { deviceId = null; reconnect(); id = await readyDevice(); } // or has forgotten it, for example after the phone slept
        }
      }
    };
    try { await send(choice.body); }
    catch (e) { if (!choice.fallback || !(e.status >= 400) || e.status === 429) throw e; await send(choice.fallback); }
    mustStart = false;
    $("toast").classList.remove("on");
    trouble = ""; await wait(900);
    const s = await player.getCurrentState();
    // Songs must come in the order shown and stop at the end.
    if (s?.shuffle) await api("/me/player/shuffle?state=false&device_id=" + encodeURIComponent(id), { method: "PUT" }).catch(() => {});
    if (s?.repeat_mode) await api("/me/player/repeat?state=off&device_id=" + encodeURIComponent(id), { method: "PUT" }).catch(() => {});
  } catch (e) {
    trouble = "play: " + (e.status || "") + " " + e.message; note(trouble);
    if (mine === playTurn) toast(e.message, 30000);
  } finally { clearTimeout(slow); }
}
// Carry on from where the bar stands, for example after the app was closed.
function playAgain() {
  if (!job) return;
  if (finished || !now) return play(job);
  const i = Math.max(0, job.uris.indexOf(now.item.uri) >= 0 ? job.uris.indexOf(now.item.uri) : job.titles.indexOf(now.item.name));
  const at = { position_ms: Math.floor(position()) };
  return job.body.uris ? play(job, job.fallback ? at : { uris: job.uris.slice(i), ...at }) : play(job, { offset: { position: i }, ...at });
}

function onState(s) {
  const t = s?.track_window?.current_track;
  if (!t) { if (now?.is_playing) { now.progress_ms = position(); now.is_playing = false; } mustStart = true; return keepNow(); }
  if (!job || !(job.uris.includes(t.uri) || job.titles.includes(t.name))) {
    if (Date.now() < switchingUntil) return; // still the previous song, on its way out
    // Spotify went on to something she did not choose.
    if (!s.paused) player.pause();
    if (now) { now.is_playing = false; now.progress_ms = 0; }
    if (!finished) toast("That was the last one.");
    finished = mustStart = true;
    return keepNow();
  }
  switchingUntil = 0; mustStart = false; finished = false;
  now = { item: { uri: t.uri, type: t.type, name: t.name, duration_ms: s.duration || t.duration_ms || 0, artists: t.artists, album: t.album && { name: t.album.name }, images: t.album?.images }, progress_ms: s.position, is_playing: !s.paused };
  nowAt = Date.now();
  keepNow();
}
function keepNow() { if (now) store.set("now", { ...now, progress_ms: position() }); drawPlayer(); }

const position = () => !now ? 0 : Math.min(now.item.duration_ms, now.progress_ms + (now.is_playing ? Date.now() - nowAt : 0));
const seek = ms => {
  now.progress_ms = Math.round(Math.max(0, Math.min(ms, now.item.duration_ms - 1000))); nowAt = Date.now(); keepNow();
  if (!mustStart) player.seek(now.progress_ms);
};
const step = way => { if (mustStart) return playAgain(); allowSound(); return way > 0 ? player.nextTrack() : player.previousTrack(); };
async function toggle() {
  if (mustStart) return playAgain();
  allowSound();
  if (now.is_playing) { now.progress_ms = position(); now.is_playing = false; drawPlayer(); return player.pause(); }
  now.is_playing = true; nowAt = Date.now(); drawPlayer();
  await player.resume();
}
async function checkPlayer() { // after the phone was locked or the app was in the background
  if (!player || mustStart) return;
  const s = await player.getCurrentState();
  if (Date.now() > switchingUntil) onState(s);
}

function drawPlayer() {
  const bar = $("bar"), full = $("player");
  document.querySelectorAll("[data-uri]").forEach(el => el.setAttribute("aria-current", String(isNow(el.dataset.uri))));
  if (!now) { bar.hidden = true; if (full.open) full.close(); return; }
  const it = now.item, ep = it.type === "episode", images = it.images;
  const by = (ep && it.album?.name) || names(it.artists), playing = now.is_playing;
  const btn = cls => iconBtn(playing ? "pause" : "play", playing ? "Pause" : "Play", toggle, cls);
  const focus = document.activeElement?.getAttribute("aria-label"), host = [bar, full].find(x => x.contains(document.activeElement));
  bar.hidden = false;
  bar.replaceChildren(h("div", {},
    h("button", { class: "open", "aria-label": "Now playing: " + it.name, onclick: () => { full.showModal(); drawPlayer(); } },
      cover(pic(images, 64)),
      h("span", { class: "text" }, h("strong", { class: "clip", dir: "auto" }, it.name), h("span", { class: "clip soft small", dir: "auto" }, by))),
    btn()));
  const range = h("input", { type: "range", min: 0, max: it.duration_ms, value: position(), step: 1000, "aria-label": "Position", "aria-valuetext": clock(position()),
    oninput: e => { range.dataset.held = "1"; full.querySelector(".at").textContent = clock(+e.target.value); }, onchange: e => seek(+e.target.value) });
  if (full.open && !full.querySelector("[data-held]")) full.replaceChildren(h("div", { class: "inner" },
    iconBtn("down", "Close", () => full.close(), "back"),
    cover(pic(images), "art"),
    h("p", { class: "title", dir: "auto" }, it.name), h("p", { class: "soft", dir: "auto" }, by),
    range,
    h("div", { class: "times small soft" }, h("span", { class: "at" }, clock(position())), h("span", {}, clock(it.duration_ms))),
    h("div", { class: "controls" },
      ep ? h("button", { class: "icon skip", "aria-label": "Back 15 seconds", onclick: () => seek(position() - 15000) }, "−15")
         : iconBtn("prev", "Previous", () => step(-1)),
      btn("big"),
      ep ? h("button", { class: "icon skip", "aria-label": "Forward 30 seconds", onclick: () => seek(position() + 30000) }, "+30")
         : iconBtn("next", "Next", () => step(1))),
    h("p", { class: "small soft" }, spotifyLink({ external_urls: { spotify: "https://open.spotify.com/" + it.uri.split(":").slice(1).join("/") } }, "From Spotify"))));
  if (host && focus) [...host.querySelectorAll("[aria-label]")].find(x => x.getAttribute("aria-label") === focus || (/^(Play|Pause)$/.test(focus) && /^(Play|Pause)$/.test(x.getAttribute("aria-label"))))?.focus();
}
const isNow = uri => !!now && now.item.uri === uri;
let beat = 0;
setInterval(() => {
  if (now?.is_playing && ++beat % 5 === 0) store.set("now", { ...now, progress_ms: position() }); // so closing the app loses no place
  const full = $("player"), r = full.open && full.querySelector("input[type=range]");
  if (r && now?.is_playing && !r.dataset.held) { r.value = position(); full.querySelector(".at").textContent = clock(position()); }
}, 1000);

const spotifyLink = (item, text) => h("a", { href: item.external_urls?.spotify || "https://open.spotify.com/", target: "_blank", rel: "noopener" }, text);

/* ---------- screens ---------- */
const go = path => { location.hash = path; };
const backBtn = to => iconBtn("back", "Back", () => history.state?.inApp ? history.back() : go(to), "back");

function setupScreen() {
  const box = h("input", { id: "cid", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
  return [h("h1", {}, "Connect your shelf"),
    h("ol", { class: "steps" },
      h("li", {}, "Open ", h("a", { href: "https://developer.spotify.com/dashboard", target: "_blank", rel: "noopener" }, "Spotify's developer page"), " and create an app. Choose Web API and Web Playback SDK."),
      h("li", {}, "Copy this address into Redirect URIs: ", h("code", {}, REDIRECT)),
      h("li", {}, "Copy the Client ID it gives you and paste it here. Leave the client secret alone.")),
    h("label", { for: "cid" }, "Client ID"), box,
    h("div", { class: "actions" }, h("button", { class: "btn main", onclick: () => {
      const v = box.value.trim();
      if (!/^[0-9a-f]{32}$/i.test(v)) return toast("A Client ID is 32 letters and numbers. Please check it.");
      store.set("clientId", v); render();
    } }, "Save"))];
}
const signInScreen = () => [h("h1", {}, "Our Shelf"),
  h("p", { style: "margin-top:.75rem" }, "Only the artists and podcasts you chose. Sign in once with your Spotify Premium account."),
  h("div", { class: "actions" }, h("button", { class: "btn main", onclick: signIn }, "Sign in with Spotify"))];

function homeScreen() {
  const l = shelf(), empty = !l.artist.length && !l.show.length;
  return [h("h1", {}, "Our Shelf"),
    empty && h("p", { style: "margin-top:.75rem" }, "Nothing here yet. If someone sent you a list, copy it and paste it here. Or add artists and podcasts one by one."),
    empty && h("div", { class: "actions" }, h("button", { class: "btn main", onclick: pasteList }, "Paste our list")),
    l.artist.length > 0 && [h("h2", {}, "Artists"), h("div", { class: "shelf" }, l.artist.map(a =>
      h("button", { onclick: () => go("/artist/" + a.id) }, cover(a.image), h("span", { class: "name", dir: "auto" }, a.name))))],
    l.show.length > 0 && [h("h2", {}, "Podcasts"), h("ul", { class: "rows" }, l.show.map(s =>
      h("li", {}, h("button", { class: "row", onclick: () => go("/show/" + s.id) }, cover(s.image), h("strong", { class: "grow", dir: "auto" }, s.name)))))],
    h("div", { class: "foot" }, h("button", { class: "btn", onclick: () => go("/edit") }, empty ? "Add one by one" : "Change what's here"),
      h("span", { class: "small soft" }, "Music and podcasts from Spotify"))].flat(2);
}

// A list that grows only when asked: no endless scrolling.
function pagedList(path, listEl, draw, emptyText) {
  const more = h("button", { class: "btn", style: "margin-top:1rem", onclick: () => load() }, "Show more");
  const wrap = h("div", {}, listEl, more), seen = [];
  let offset = 0;
  async function load() {
    more.disabled = true; more.textContent = "Loading…"; more.hidden = false;
    try {
      const p = await page(path, offset), items = (p.items || []).filter(Boolean);
      offset += (p.items || []).length; seen.push(...items);
      listEl.append(...items.map(draw));
      more.hidden = !p.next || !p.items.length;
      more.textContent = "Show more";
      if (!seen.length && more.hidden) wrap.append(h("p", { class: "soft" }, emptyText));
      drawPlayer();
    } catch (e) { more.textContent = "Try again"; toast(e.message); }
    more.disabled = false;
  }
  load();
  return { wrap, seen };
}

function artistScreen(id) {
  const a = approved("artist", id);
  if (!a) return notHere();
  api("/artists/" + id).then(x => approved("artist", id) && approve("artist", x)).catch(() => {}); // keeps name and picture fresh
  const area = h("div"), tabs = h("div", { class: "pick" });
  let list;
  function show(group) {
    tabs.replaceChildren(...[["album", "Albums"], ["single", "Singles"]].map(([g, t]) =>
      h("button", { "aria-pressed": String(g === group), onclick: () => show(g) }, t)));
    list = pagedList(`/artists/${id}/albums?include_groups=${group}`, h("div", { class: "shelf" }), al =>
      h("button", { onclick: () => go(`/album/${al.id}/${id}`) }, cover(pic(al.images)),
        h("span", { class: "name", dir: "auto" }, al.name), h("span", { class: "small soft" }, (al.release_date || "").slice(0, 4))), group === "album" ? "No albums. Try Singles." : "No singles.");
    area.replaceChildren(list.wrap);
  }
  show("album");
  const mix = h("button", { class: "btn main", onclick: async () => {
    if (!list.seen.length) return toast("Nothing to shuffle here yet.");
    mix.disabled = true; allowSound();
    try {
      const some = shuffle(list.seen).slice(0, 4);
      const lists = await Promise.all(some.map(al => page(`/albums/${al.id}/tracks`)));
      const songs = shuffle(lists.flatMap(p => p.items).filter(t => t?.uri && t.is_playable !== false && t.artists.some(x => x.id === id))).slice(0, 50), uris = songs.map(t => t.uri);
      if (!uris.length) toast("Nothing to shuffle here yet.");
      else await play({ body: { uris }, uris, titles: songs.map(t => t.name) });
    } catch (e) { toast(e.message); }
    mix.disabled = false;
  } }, "Shuffle some songs");
  return [backBtn("/"), h("div", { class: "hero" }, cover(a.image), h("div", {}, h("h1", { dir: "auto" }, a.name))),
    h("div", { class: "actions" }, mix), tabs, area,
    h("p", { class: "small soft", style: "margin-top:2rem" }, spotifyLink({ external_urls: { spotify: "https://open.spotify.com/artist/" + id } }, "From Spotify"))];
}
function shuffle(list) { const l = [...list]; for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; }

async function albumScreen(id, artistId) {
  if (!approved("artist", artistId)) return notHere();
  const al = await api("/albums/" + id);
  if (!al.artists.some(a => a.id === artistId)) return notHere();
  const tracks = [...(al.tracks?.items || [])];
  while ((!al.tracks?.items || al.tracks.next) && tracks.length < 400) {
    const p = await page(`/albums/${id}/tracks`, tracks.length);
    if (!p.items.length) break;
    tracks.push(...p.items);
    if (!p.next) break;
  }
  const from = i => play({ body: { context_uri: "spotify:album:" + id, offset: { position: i } }, uris: tracks.map(t => t.uri), titles: tracks.map(t => t.name) });
  return [backBtn("/artist/" + artistId),
    h("div", { class: "hero" }, cover(pic(al.images)), h("div", {}, h("h1", { dir: "auto" }, al.name),
      h("p", { class: "soft", dir: "auto" }, names(al.artists)), h("p", { class: "soft small" }, (al.release_date || "").slice(0, 4)))),
    h("div", { class: "actions" }, h("button", { class: "btn main", onclick: () => from(0) }, "Play album")),
    h("ul", { class: "rows", style: "margin-top:1rem" }, tracks.map((t, i) => h("li", {},
      h("button", { class: "row", "data-uri": t.uri, "aria-current": String(isNow(t.uri)), disabled: t.is_playable === false, onclick: () => from(i) },
        h("span", { class: "num soft" }, String(i + 1)),
        h("span", { class: "grow" }, h("strong", { dir: "auto" }, t.name), names(t.artists) !== names(al.artists) && h("span", { class: "soft small", dir: "auto" }, names(t.artists))),
        h("span", { class: "soft small" }, clock(t.duration_ms)))))),
    h("p", { class: "small soft", style: "margin-top:2rem" }, spotifyLink(al, "From Spotify"))];
}

function showScreen(id) {
  const s = approved("show", id);
  if (!s) return notHere();
  api("/shows/" + id).then(x => approved("show", id) && approve("show", x)).catch(() => {});
  const list = pagedList(`/shows/${id}/episodes`, h("ul", { class: "rows" }), e => {
    const at = e.resume_point?.resume_position_ms || 0, done = e.resume_point?.fully_played;
    const date = e.release_date ? new Date(e.release_date.length === 10 ? e.release_date + "T12:00" : e.release_date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
    const time = done ? "Finished" : at > 0 ? mins(e.duration_ms - at) + " left" : mins(e.duration_ms);
    return h("li", {}, h("button", { class: "row", "data-uri": e.uri, "aria-current": String(isNow(e.uri)), disabled: e.is_playable === false,
      // One episode only, so nothing rolls on to the next by itself.
      onclick: () => play({ body: { uris: [e.uri], position_ms: done ? 0 : at }, fallback: { context_uri: "spotify:show:" + id, offset: { uri: e.uri }, position_ms: done ? 0 : at }, uris: [e.uri], titles: [e.name] }) },
      h("span", { class: "grow" }, h("strong", { dir: "auto" }, e.name), h("span", { class: "soft small" }, [date, time].filter(Boolean).join(" · ")),
        e.description && h("span", { class: "small desc", dir: "auto" }, e.description))));
  }, "No episodes yet.");
  return [backBtn("/"), h("div", { class: "hero" }, cover(s.image), h("div", {}, h("h1", { dir: "auto" }, s.name))),
    h("h2", {}, "Episodes"), list.wrap,
    h("p", { class: "small soft", style: "margin-top:2rem" }, spotifyLink({ external_urls: { spotify: "https://open.spotify.com/show/" + id } }, "From Spotify"))];
}
const notHere = () => [backBtn("/"), h("h1", {}, "Not on your shelf"), h("p", { style: "margin-top:.75rem" }, "Add it first if you want it here.")];

// Whether the phone can reach the places Spotify's player needs. A content filter, ad blocker or VPN may stop them.
async function reach(host) {
  try { await fetch("https://" + host + "/", { mode: "no-cors", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(8000) }); return ""; } catch { return host; }
}
// Fetches something Spotify's frame needs, the way the frame does, and says what came back.
async function get(url) {
  try { const r = await fetch(url, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(12000) }); return r.status + ", " + (await r.text()).length + " letters"; }
  catch (e) { return "FAILED (" + e.name + ": " + e.message + ")"; }
}
// Opens Spotify's frame once more, at a normal size, to see whether it answers at all on this phone.
const tryFrame = () => new Promise(done => {
  const f = h("iframe", { src: SDK_HOST + "/embedded/index.html", allow: "encrypted-media; autoplay", style: "width:200px;height:40px;border:0" }), t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
  let loaded = "never loaded";
  const end = t => { removeEventListener("message", hear); clearTimeout(timer); f.remove(); done(t); };
  const hear = e => { if (e.source === f.contentWindow) end("answered after " + secs()); };
  const timer = setTimeout(() => end("NO ANSWER, " + loaded), 10000);
  addEventListener("message", hear); f.addEventListener("load", () => { loaded = "loaded after " + secs(); });
  document.body.append(f);
});
// A short report that can be sent to whoever looks after the app.
async function checkPlayerReport(box) {
  box.replaceChildren(h("p", { class: "soft" }, "Checking… this can take up to a minute."));
  const can = async (sys, types) => { try { await navigator.requestMediaKeySystemAccess(sys, [{ initDataTypes: types, audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }]); return true; } catch { return false; } };
  const drm = [await can("com.widevine.alpha", ["cenc"]) && "Widevine", await can("com.apple.fps.1_0", ["sinf", "skd", "cenc"]) && "FairPlay"].filter(Boolean);
  const blocked = (await Promise.all(["apresolve.spotify.com", "spclient.wg.spotify.com", "gew1-spclient.spotify.com", "gue1-dealer.g2.spotify.com", "gew1-dealer.g2.spotify.com"].map(reach))).filter(Boolean);
  let started = "yes"; try { await readyDevice(); } catch { started = "NO"; }
  const more = deviceId ? [] : ["Phone says it is online: " + (navigator.onLine ? "yes" : "NO"), "Frame's code: " + await get(SDK_HOST + "/embedded/index.js"),
    "Server lookup: " + await get("https://apresolve.spotify.com/?type=dealer-g2&type=spclient"), "Second frame: " + await tryFrame()];
  const text = ["Our Shelf player check", "App version: " + VERSION, "Protected music supported: " + (drm.join(", ") || "NO"), "Spotify's player downloaded: " + (window.Spotify ? "yes" : "NO"), "Player started: " + started,
    "Spotify's complaint: " + (refused || trouble || "none"), "Places the phone cannot reach: " + (blocked.join(", ") || "none"), "Steps: " + notes.join(", "), ...more, "Opened from: " + (matchMedia("(display-mode: standalone)").matches || navigator.standalone ? "Home Screen icon" : "browser"), "Browser: " + navigator.userAgent].join("\n");
  box.replaceChildren(h("p", { style: "white-space:pre-wrap;overflow-wrap:anywhere" }, text),
    h("div", { class: "actions" }, h("button", { class: "btn main", onclick: () => navigator.clipboard.writeText(text).then(() => toast("Copied."), () => toast("Take a screenshot instead.")) }, "Copy this")));
}
function editScreen() {
  const report = h("div", { style: "margin-top:1rem" });
  const box = h("input", { id: "q", type: "search", autocomplete: "off", enterkeyhint: "search", onkeydown: e => { if (e.key === "Enter") find(); } });
  const out = h("div"), mine = h("div");
  const KIND = { artist: "Artist", show: "Podcast" };
  const line = (type, x, image, btn) => h("li", {}, h("div", { class: "row" }, cover(image),
    h("span", { class: "grow" }, h("strong", { dir: "auto" }, x.name), h("span", { class: "soft small", dir: "auto" }, KIND[type] + (x.publisher ? " · " + x.publisher : ""))), btn));
  function drawMine() {
    const l = shelf(), all = [...l.artist.map(x => ["artist", x]), ...l.show.map(x => ["show", x])];
    mine.replaceChildren(h("h2", {}, "On the shelf"), all.length ? h("ul", { class: "rows" }, all.map(([type, x]) =>
      line(type, x, x.image, h("button", { class: "btn", "aria-label": "Remove " + x.name, onclick: () => {
        if (confirm(`Take ${x.name} off the shelf?`)) { unapprove(type, x.id); drawMine(); } } }, "Remove")))) : h("p", { class: "soft" }, "Nothing yet."),
      all.length ? h("div", { class: "actions" }, h("button", { class: "btn", onclick: async () => {
        const text = all.map(([type, x]) => `spotify:${type}:${x.id} ${x.name}`).join("\n");
        try { await navigator.clipboard.writeText(text); toast("Copied. Paste it into the search box on any phone to add everything."); }
        catch { toast("This phone did not allow copying."); }
      } }, "Copy the whole list")) : "");
  }
  async function find() {
    const q = box.value.trim();
    if (!q) return;
    box.blur(); out.replaceChildren(h("p", { class: "soft", style: "margin-top:1rem" }, "Looking…"));
    try {
      const added = await addLinks(q);
      if (added) { out.replaceChildren(); box.value = ""; drawMine(); return toast(added); }
      const r = await api("/search?" + new URLSearchParams({ q, type: "artist,show", limit: 5 }));
      const hits = [...(r.artists?.items || []).filter(Boolean).map(x => ["artist", x]), ...(r.shows?.items || []).filter(Boolean).map(x => ["show", x])];
      out.replaceChildren(hits.length ? h("ul", { class: "rows", style: "margin-top:1rem" }, hits.map(([type, x]) => {
        const b = h("button", { class: "btn main", "aria-label": "Add " + x.name, onclick: () => { approve(type, x); b.disabled = true; b.textContent = "Added"; drawMine(); } }, "Add");
        if (approved(type, x.id)) { b.disabled = true; b.textContent = "Added"; }
        return line(type, x, pic(x.images), b);
      })) : h("p", { class: "soft", style: "margin-top:1rem" }, "Nothing found by that name."));
    } catch (e) { out.replaceChildren(); drawMine(); toast(e.message); }
  }
  drawMine();
  return [backBtn("/"), h("h1", {}, "Change the shelf"),
    h("label", { for: "q" }, "Find an artist or podcast"), box, h("p", { class: "small soft", style: "margin-top:.4rem" }, "You can also paste a Spotify link."),
    h("div", { class: "actions" }, h("button", { class: "btn main", onclick: find }, "Search")), out, mine,
    h("h2", {}, "This phone"),
    h("div", { class: "actions", style: "margin-top:0" },
      h("button", { class: "btn", onclick: () => checkPlayerReport(report) }, "Check the player"),
      h("button", { class: "btn", onclick: () => { player?.disconnect(); player = deviceId = now = job = null; mustStart = true; playTurn++; ["token", "now", "last"].forEach(store.del); drawPlayer(); go("/"); render(); } }, "Sign out")), report, h("p", { class: "small soft", style: "margin-top:1rem" }, "App version " + VERSION)];
}

/* ---------- routing ---------- */
let turn = 0;
async function render() {
  const mine = ++turn, view = $("view"), [, screen, id, extra] = location.hash.replace(/^#/, "").split("/");
  let parts;
  try {
    if (!clientId()) parts = setupScreen();
    else if (!store.get("token")) parts = signInScreen();
    else if (screen === "artist") parts = artistScreen(id);
    else if (screen === "show") parts = showScreen(id);
    else if (screen === "edit") parts = editScreen();
    else if (screen === "album") {
      const slow = setTimeout(() => mine === turn && view.replaceChildren(backBtn("/artist/" + extra), h("p", { class: "soft" }, "Loading…")), 200);
      try { parts = await albumScreen(id, extra); } finally { clearTimeout(slow); }
    } else parts = homeScreen();
  } catch (e) {
    parts = [backBtn("/"), h("p", {}, e.message), h("div", { class: "actions" }, h("button", { class: "btn main", onclick: render }, "Try again"))];
  }
  if (mine !== turn) return;
  view.replaceChildren(...parts.filter(Boolean));
  drawPlayer();
}
const scrolls = new Map(); let here = location.hash;
addEventListener("scroll", () => scrolls.set(here, scrollY), { passive: true });
addEventListener("hashchange", async () => {
  const back = history.state?.inApp; here = location.hash;
  if (!back) { history.replaceState({ inApp: true }, ""); scrolls.delete(here); }
  await render(); scrollTo(0, back ? scrolls.get(here) || 0 : 0);
  $("view").focus({ preventScroll: true });
});
let update = () => {}; // looks for a newer version of this app
document.addEventListener("visibilitychange", () => { if (document.hidden) return; checkPlayer(); update(); if (store.get("token") && !deviceId) readyDevice().catch(() => {}); });

(async () => {
  await finishSignIn();
  await render();
  if (store.get("token")) readyDevice().catch(() => {}); // ready before the first tap
  navigator.storage?.persist?.().catch(() => {});
  if (!("serviceWorker" in navigator)) return;
  // When a newer version arrives, switch to it, but never in the middle of a song.
  let had = !!navigator.serviceWorker.controller, newer = false;
  const swap = () => { if (newer && !now?.is_playing && !starting && !document.querySelector("dialog[open]") && !location.hash.startsWith("#/edit")) location.reload(); };
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) newer = true; had = true; swap(); });
  setInterval(swap, 5000);
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => { update = () => r.update().catch(() => {}); }, () => {});
})();

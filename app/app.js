"use strict";
/* Our Shelf: shows only approved artists and podcasts.
   Spotify's own app on the phone makes the sound; this page tells it what to play. */

const CFG = window.SHELF_CONFIG || {};
const API = CFG.apiBase || "https://api.spotify.com/v1";
const ACCOUNTS = CFG.accountsBase || "https://accounts.spotify.com";
const SCOPES = "user-read-playback-state user-modify-playback-state user-read-playback-position";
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
  const l = (images || []).filter(Boolean);
  return (l.filter(i => (i.width || 640) >= min).pop() || l[0] || {}).url || "";
}
const names = list => (list || []).map(a => a.name).join(", ");
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), hr = Math.floor(m / 60);
  return (hr ? hr + ":" + String(m % 60).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };
const mins = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + " min" : Math.floor(m / 60) + " hr" + (m % 60 ? " " + m % 60 + " min" : ""); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 4500); }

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
async function accessToken(force) {
  const t = store.get("token");
  if (!t) throw signedOut();
  if (!force && t.until > Date.now()) return t.access;
  refreshing ||= tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh }).finally(() => { refreshing = null; });
  try { await refreshing; } catch (e) {
    if (e.code === "invalid_grant") throw signedOut();
    throw e;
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
function unapprove(type, id) { const l = shelf(); l[type] = l[type].filter(x => x.id !== id); store.set("list", l); }

/* ---------- playing ---------- */
let now = null, nowAt = 0, pollTimer;
const isPhone = matchMedia("(pointer: coarse)").matches;

function chooseDevice(devices) {
  const saved = store.get("device");
  if (saved) return devices.find(d => d.id === saved.id) || devices.find(d => d.name === saved.name && d.type === saved.type);
  const phones = devices.filter(d => d.type === "Smartphone");
  return isPhone && phones.length === 1 ? phones[0] : null;
}
async function getDevices() { return ((await api("/me/player/devices"))?.devices || []).filter(d => d.id && !d.is_restricted); }

// job: { body, uri, shuffle } - body goes to Spotify, uri is the page opened if Spotify must be woken.
async function play(job) {
  store.set("last", job);
  toast("Starting…");
  try {
    const devices = await getDevices(), d = chooseDevice(devices);
    if (!d) return askDevice(job, devices);
    await playOn(d, job);
  } catch (e) { toast(e.message); }
}
async function playOn(device, job) {
  store.set("device", { id: device.id, name: device.name, type: device.type });
  const q = "?device_id=" + encodeURIComponent(device.id);
  try {
    try { await api("/me/player/play" + q, { method: "PUT", body: job.body }); }
    catch (e) {
      if (!job.fallback || e.status === 404 || !(e.status >= 400)) throw e;
      await api("/me/player/play" + q, { method: "PUT", body: job.fallback });
    }
  } catch (e) {
    if (e.status === 404) return askDevice(job, []);
    throw e;
  }
  store.del("pending");
  if ($("sheet").open) $("sheet").close();
  $("toast").classList.remove("on");
  // Tracks must come in the order shown, even if shuffle was left on in Spotify.
  await api("/me/player/shuffle" + q + "&state=false", { method: "PUT" }).catch(() => {});
  await wait(600); await poll();
}
function askDevice(job, devices) {
  $("toast").classList.remove("on");
  store.set("pending", { job, at: Date.now() });
  const s = $("sheet");
  s.replaceChildren(
    h("h2", { id: "sheet-title" }, "Wake up Spotify"),
    h("p", {}, "Spotify makes the sound, and it is asleep. Open it, then come straight back here. Your choice starts by itself."),
    h("div", { class: "actions" },
      h("a", { class: "btn main", href: job.uri }, "Open Spotify"),
      h("button", { class: "btn", onclick: () => { store.del("pending"); s.close(); } }, "Not now")),
    devices.length ? h("h2", { style: "margin-top:1.5rem" }, "Or play on") : "",
    h("ul", { class: "rows" }, devices.map(d => h("li", {}, h("button", { class: "row", onclick: () => playOn(d, job).catch(e => toast(e.message)) },
      h("span", { class: "grow" }, h("strong", { dir: "auto" }, d.name), h("span", { class: "soft small" }, d.type)))))));
  if (!s.open) s.showModal();
}
// After she comes back from waking Spotify, start what she had tapped.
let resuming = false;
async function resumePending() {
  const p = store.get("pending");
  if (!p || resuming) return;
  if (Date.now() - p.at > 10 * 60000) return store.del("pending");
  resuming = true;
  try {
    for (let i = 0; i < 4 && store.get("pending"); i++) {
      const devices = await getDevices(), d = chooseDevice(devices);
      if (d) { await playOn(d, p.job); return; }
      if (i === 3) askDevice(p.job, devices);
      await wait(1200);
    }
  } catch (e) { toast(e.message); } finally { resuming = false; }
}

const position = () => !now ? 0 : Math.min(now.item.duration_ms, now.progress_ms + (now.is_playing ? Date.now() - nowAt : 0));
async function poll() {
  clearTimeout(pollTimer);
  if (document.hidden || !store.get("token")) return;
  try {
    const s = await api("/me/player?additional_types=track,episode");
    now = s?.item ? s : null; nowAt = Date.now();
  } catch (e) { if (e.status === 401) return; }
  drawPlayer();
  // Look again when this track should be over, and otherwise only now and then.
  const left = now?.is_playing ? now.item.duration_ms - position() + 1200 : Infinity;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, Math.max(1500, Math.min(left, now?.is_playing ? 20000 : 60000)));
}
async function command(path, method, guess) {
  if (guess && now) { guess(); drawPlayer(); }
  try { await api("/me/player/" + path, { method }); await wait(500); }
  catch (e) {
    if (e.status === 404 && store.get("last")) return play(store.get("last"));
    if (e.status !== 403) toast(e.message); // 403: already in that state, or nothing to skip to
  }
  await poll();
}
const seek = ms => { ms = Math.round(Math.max(0, Math.min(ms, now.item.duration_ms - 1000)));
  return command("seek?position_ms=" + ms, "PUT", () => { now.progress_ms = ms; nowAt = Date.now(); }); };
const toggle = () => now.is_playing
  ? command("pause", "PUT", () => { now.progress_ms = position(); now.is_playing = false; })
  : command("play", "PUT", () => { nowAt = Date.now(); now.is_playing = true; });

function drawPlayer() {
  const bar = $("bar"), full = $("player");
  document.querySelectorAll("[data-uri]").forEach(el => el.setAttribute("aria-current", String(isNow(el.dataset.uri))));
  if (!now) { bar.hidden = true; if (full.open) full.close(); return; }
  const it = now.item, ep = it.type === "episode", images = ep ? (it.images?.length ? it.images : it.show?.images) : it.album?.images;
  const by = ep ? it.show?.name || "" : names(it.artists), playing = now.is_playing;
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
         : iconBtn("prev", "Previous", () => command("previous", "POST")),
      btn("big"),
      ep ? h("button", { class: "icon skip", "aria-label": "Forward 30 seconds", onclick: () => seek(position() + 30000) }, "+30")
         : iconBtn("next", "Next", () => command("next", "POST"))),
    h("p", { class: "small soft" }, now.device ? "Playing on " + now.device.name + ". " : "", spotifyLink(it, "From Spotify"))));
  if (host && focus) [...host.querySelectorAll("[aria-label]")].find(x => x.getAttribute("aria-label") === focus || (/^(Play|Pause)$/.test(focus) && /^(Play|Pause)$/.test(x.getAttribute("aria-label"))))?.focus();
}
const isNow = uri => !!now && (now.item.uri === uri || now.item.linked_from?.uri === uri);
setInterval(() => {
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
      h("li", {}, "Open ", h("a", { href: "https://developer.spotify.com/dashboard", target: "_blank", rel: "noopener" }, "Spotify's developer page"), " and create an app. Choose Web API."),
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
    empty && h("p", { style: "margin-top:.75rem" }, "Nothing here yet. Add the first artist or podcast and it will stay right here."),
    l.artist.length > 0 && [h("h2", {}, "Artists"), h("div", { class: "shelf" }, l.artist.map(a =>
      h("button", { onclick: () => go("/artist/" + a.id) }, cover(a.image), h("span", { class: "name", dir: "auto" }, a.name))))],
    l.show.length > 0 && [h("h2", {}, "Podcasts"), h("ul", { class: "rows" }, l.show.map(s =>
      h("li", {}, h("button", { class: "row", onclick: () => go("/show/" + s.id) }, cover(s.image), h("strong", { class: "grow", dir: "auto" }, s.name)))))],
    h("div", { class: "foot" }, h("button", { class: empty ? "btn main" : "btn", onclick: () => go("/edit") }, empty ? "Add to the shelf" : "Change what's here"),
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
    mix.disabled = true;
    try {
      const some = shuffle(list.seen).slice(0, 4);
      const lists = await Promise.all(some.map(al => page(`/albums/${al.id}/tracks`)));
      const uris = shuffle(lists.flatMap(p => p.items).filter(t => t?.uri && t.is_playable !== false && t.artists.some(x => x.id === id)).map(t => t.uri)).slice(0, 50);
      if (!uris.length) toast("Nothing to shuffle here yet.");
      else await play({ body: { uris }, uri: "spotify:album:" + some[0].id });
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
  const from = i => play({ body: { context_uri: "spotify:album:" + id, offset: { position: i } }, uri: "spotify:album:" + id });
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
      onclick: () => play({ body: { uris: [e.uri], position_ms: done ? 0 : at }, fallback: { context_uri: "spotify:show:" + id, offset: { uri: e.uri }, position_ms: done ? 0 : at }, uri: e.uri }) },
      h("span", { class: "grow" }, h("strong", { dir: "auto" }, e.name), h("span", { class: "soft small" }, [date, time].filter(Boolean).join(" · ")),
        e.description && h("span", { class: "small desc", dir: "auto" }, e.description))));
  }, "No episodes yet.");
  return [backBtn("/"), h("div", { class: "hero" }, cover(s.image), h("div", {}, h("h1", { dir: "auto" }, s.name))),
    h("h2", {}, "Episodes"), list.wrap,
    h("p", { class: "small soft", style: "margin-top:2rem" }, spotifyLink({ external_urls: { spotify: "https://open.spotify.com/show/" + id } }, "From Spotify"))];
}
const notHere = () => [backBtn("/"), h("h1", {}, "Not on your shelf"), h("p", { style: "margin-top:.75rem" }, "Add it first if you want it here.")];

function editScreen() {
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
      const links = [...q.matchAll(/(artist|show)[/:]([A-Za-z0-9]{22})/g)];
      if (links.length) {
        let ok = 0;
        for (const [, type, id] of links) { try { approve(type, await api(`/${type}s/${id}`)); ok++; } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; } }
        out.replaceChildren(); box.value = ""; drawMine();
        return toast(ok === links.length ? `Added ${ok}.` : `Added ${ok} of ${links.length}. The others were not found.`);
      }
      const r = await api("/search?" + new URLSearchParams({ q, type: "artist,show", limit: 5 }));
      const hits = [...(r.artists?.items || []).filter(Boolean).map(x => ["artist", x]), ...(r.shows?.items || []).filter(Boolean).map(x => ["show", x])];
      out.replaceChildren(hits.length ? h("ul", { class: "rows", style: "margin-top:1rem" }, hits.map(([type, x]) => {
        const b = h("button", { class: "btn main", "aria-label": "Add " + x.name, onclick: () => { approve(type, x); b.disabled = true; b.textContent = "Added"; drawMine(); } }, "Add");
        if (approved(type, x.id)) { b.disabled = true; b.textContent = "Added"; }
        return line(type, x, pic(x.images), b);
      })) : h("p", { class: "soft", style: "margin-top:1rem" }, "Nothing found by that name."));
    } catch (e) { out.replaceChildren(); toast(e.message); }
  }
  drawMine();
  const dev = store.get("device");
  return [backBtn("/"), h("h1", {}, "Change the shelf"),
    h("label", { for: "q" }, "Find an artist or podcast"), box, h("p", { class: "small soft", style: "margin-top:.4rem" }, "You can also paste a Spotify link."),
    h("div", { class: "actions" }, h("button", { class: "btn main", onclick: find }, "Search")), out, mine,
    h("h2", {}, "This phone"),
    h("div", { class: "actions", style: "margin-top:0" },
      dev && h("button", { class: "btn", onclick: e => { store.del("device"); e.target.remove(); toast("Next time you play, you can choose where."); } }, "Stop using " + dev.name),
      h("button", { class: "btn", onclick: () => { store.del("token"); now = null; drawPlayer(); go("/"); render(); } }, "Sign out"))];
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
document.addEventListener("visibilitychange", () => { if (!document.hidden) { poll(); resumePending(); } });
$("sheet").addEventListener("cancel", () => store.del("pending"));

(async () => {
  await finishSignIn();
  await render();
  poll(); resumePending();
  navigator.storage?.persist?.().catch(() => {});
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();

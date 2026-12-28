// Pretend Spotify, for testing the app without a real account:  node dev/mock-server.js 5340
// With REAL_SDK=1 the page loads Spotify's real player script, to check that it is allowed to run.
// Serves ../app and imitates the parts of Spotify's API that the app uses.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const PORT = Number(process.argv[2] || 5340), APP = path.join(__dirname, "..", "app");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const id = s => (s + "0".repeat(22)).slice(0, 22);
const art = n => [640, 300, 64].map(w => ({ width: w, height: w, url: `http://127.0.0.1:${PORT}/art/${n}` }));
const link = (t, i) => ({ external_urls: { spotify: `https://open.spotify.com/${t}/${i}` } });

const artists = ["River Quartet", "נגן לדוגמה", "The Long Name Philharmonic Orchestra", "Solo Piano"].map((name, n) => ({ id: id("artist" + n), name, type: "artist", images: n === 3 ? [] : art(n), ...link("artist", id("artist" + n)) }));
const albums = artists.flatMap((a, n) => Array.from({ length: n === 0 ? 23 : 3 }, (_, k) => ({ id: id(`album${n}x${k}`), name: `Album ${k + 1}`, album_group: k % 3 === 2 ? "single" : "album", release_date: String(2024 - k), artists: [a], images: art(n * 7 + k), ...link("album", id(`album${n}x${k}`)) })));
const tracksOf = al => Array.from({ length: al.id.startsWith("album0x0") ? 60 : 8 }, (_, k) => ({ id: id(`${al.id.slice(0, 9)}t${k}`), uri: "spotify:track:" + id(`${al.id.slice(0, 9)}t${k}`), type: "track", name: `Song ${k + 1}`, duration_ms: 185000 + k * 1000, artists: k === 2 ? [...al.artists, { id: "guest", name: "A Guest" }] : al.artists }));
const shows = ["Morning Ideas", "History Slowly"].map((name, n) => ({ id: id("show" + n), name, publisher: "Example Radio", type: "show", images: art(20 + n), ...link("show", id("show" + n)) }));
const episodesOf = s => Array.from({ length: 14 }, (_, k) => ({ id: id(`ep${s.id.slice(0, 5)}x${k}`), uri: "spotify:episode:" + id(`ep${s.id.slice(0, 5)}x${k}`), type: "episode", name: `Episode ${14 - k}: a conversation`, description: "A long description of this episode that goes on for more than two lines on a phone, so that we can see it being cut off neatly at the end of the second line.", release_date: `2026-11-${String(28 - k).padStart(2, "0")}`, duration_ms: 2700000, images: s.images, resume_point: { fully_played: k === 1, resume_position_ms: k === 2 ? 1500000 : 0 } }));

const S = { devices: [], player: null, log: [], challenge: null, access: null, refresh: "r0", maxLimit: 50, episodeUris: true };
const cut = (items, q) => { const limit = Number(q.get("limit") || 20), o = Number(q.get("offset") || 0);
  if (limit > S.maxLimit) return { status: 400, error: "Invalid limit" };
  return { items: items.slice(o, o + limit), next: o + limit < items.length ? "more" : null, total: items.length }; };
const grant = () => { S.access = crypto.randomBytes(6).toString("hex"); S.refresh = crypto.randomBytes(6).toString("hex"); return { access_token: S.access, refresh_token: S.refresh, expires_in: 3600 }; };
const tick = () => { const p = S.player; if (!p?.is_playing) return;
  const n = Date.now(); p.progress_ms += n - S.at; S.at = n;
  if (p.progress_ms < p.item.duration_ms) return;
  p.progress_ms = 0; S.i++;
  if (S.queue[S.i]) p.item = find(S.queue[S.i]);
  else if (S.autoplay) p.item = { uri: "spotify:track:unwanted", name: "Something Spotify picked", type: "track", duration_ms: 200000, artists: [{ name: "Stranger" }], album: albums[30] };
  else { S.i = 0; p.item = find(S.queue[0]); p.is_playing = false; } };
// A stand-in for Spotify's web player script, driven by this server. Like the real one, only the first player made per
// loaded script becomes ready. mute: how many registrations fail without a word. hang: how many loaded scripts never connect. dead: how many hidden frames never answer.
const SDK = `(()=>{let first=null,hang=null;const f=document.createElement("iframe");f.alt="Audio Playback Container";f.setAttribute("alt",f.alt);f.style.display="none";document.body.append(f);window.Spotify={Player:class{constructor(o){this.o=o;this.l={}}addListener(n,f){(this.l[n]??=[]).push(f);return true}
emit(n,v){(this.l[n]||[]).forEach(f=>f(v))}cmd(c){return fetch("/sdk/"+c,{method:"POST"}).then(r=>r.json())}
async connect(){this.o.getOAuthToken(()=>{});first??=this;if((await this.cmd("dead")).yes)return new Promise(()=>{});window.dispatchEvent(new MessageEvent("message",{data:{type:"SP_MESSAGE",body:{topic:"LOADED"}},source:f.contentWindow}));hang??=(await this.cmd("hang")).yes;if(hang)return new Promise(()=>{});
const r=await this.cmd("register");if(r.deny){this.emit(r.deny,{message:"pretend refusal"});return true}if(first!==this||r.mute)return true;await this.cmd("connect");this.emit("ready",{device_id:"web"});let last="";
this.t??=setInterval(async()=>{const s=await this.getCurrentState(),k=s&&s.track_window.current_track.uri+s.paused;if(k&&k!==last){last=k;this.emit("player_state_changed",s)}},150);return true}
disconnect(){clearInterval(this.t);this.t=null}activateElement(){window.__activated=(window.__activated||0)+1;return Promise.resolve()}
getCurrentState(){return this.cmd("state")}pause(){return this.cmd("pause")}resume(){return this.cmd("resume")}seek(m){return this.cmd("seek?ms="+m)}nextTrack(){return this.cmd("next")}previousTrack(){return this.cmd("prev")}}};
setTimeout(()=>window.onSpotifyWebPlaybackSDKReady())})();`;
const find = uri => { const i = uri.split(":")[2];
  for (const al of albums) { const t = tracksOf(al).find(x => x.id === i); if (t) return { ...t, album: al, ...link("track", i) }; }
  for (const s of shows) { const e = episodesOf(s).find(x => x.id === i); if (e) return { ...e, show: s, ...link("episode", i) }; } };

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname, q = u.searchParams;
  let body = ""; for await (const c of req) body += c;
  const send = (o, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(o == null ? "" : JSON.stringify(o)); };
  const fail = (status, message, reason) => send({ error: { status, message, reason } }, status);

  if (p === "/test") { if (body) Object.assign(S, JSON.parse(body)); return send({ ...S }); }            // test controls
  if (p.startsWith("/art/")) { const n = Number(p.slice(5)); res.writeHead(200, { "Content-Type": "image/svg+xml" });
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="hsl(${n * 67 % 360} 38% 42%)"/><circle cx="${3 + n % 5}" cy="6" r="3" fill="hsl(${n * 67 % 360 + 40} 55% 72%)"/></svg>`); }
  if (p === "/config.js") { res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(`window.SHELF_CONFIG={clientId:${JSON.stringify(q.get("c") ?? "a".repeat(32))},apiBase:"/v1",accountsBase:"/accounts"${process.env.REAL_SDK ? "" : ',sdkUrl:"/sdk.js"'}};`); }
  if (p === "/sdk.js") { res.writeHead(200, { "Content-Type": "text/javascript" }); return res.end(SDK); }
  if (p.startsWith("/sdk/")) { tick(); const c = p.slice(5), pl = S.player;
    if (c === "dead") return send({ yes: S.dead > 0 && !!S.dead-- });
    if (c === "hang") return send({ yes: S.hang > 0 && !!S.hang-- });
    if (c === "register") return send({ mute: S.mute > 0 && !!S.mute--, deny: S.deny });
    if (c === "connect") { S.devices = [{ id: "web", name: "Our Shelf", type: "Computer", is_active: true }]; if (!S.keep) S.player = null; }
    else if (pl && c === "pause") pl.is_playing = false;
    else if (pl && c === "resume") { pl.is_playing = true; S.at = Date.now(); }
    else if (pl && c === "seek") { pl.progress_ms = Number(q.get("ms")); S.at = Date.now(); }
    else if (pl && (c === "next" || c === "prev")) { const i = S.i + (c === "next" ? 1 : -1); if (S.queue[i]) { S.i = i; pl.item = find(S.queue[i]); pl.progress_ms = 0; S.at = Date.now(); } }
    if (!S.player) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end("null"); }
    const { item: t, is_playing, progress_ms } = S.player;
    return send({ paused: !is_playing, position: progress_ms, duration: t.duration_ms, shuffle: !!S.shuffle, repeat_mode: 0, context: { uri: null },
      track_window: { current_track: { uri: t.uri, id: t.id, type: t.type, name: t.name, artists: t.show ? [{ name: t.show.name }] : t.artists, album: t.show ? { name: t.show.name, images: t.show.images } : { name: t.album.name, images: [...t.album.images].reverse() } } } }); }
  if (p === "/accounts/authorize") { S.challenge = q.get("code_challenge"); S.redirect = q.get("redirect_uri"); S.scope = q.get("scope");
    res.writeHead(302, { Location: `${S.redirect}?code=abc&state=${encodeURIComponent(q.get("state"))}` }); return res.end(); }
  if (p === "/accounts/api/token") { const f = new URLSearchParams(body);
    if (f.get("grant_type") === "refresh_token") await new Promise(r => setTimeout(r, 300)); // like a real network
    if (f.get("grant_type") === "refresh_token") return f.get("refresh_token") === S.refresh ? send(grant()) : send({ error: "invalid_grant", error_description: "Refresh token revoked" }, 400);
    const ok = crypto.createHash("sha256").update(f.get("code_verifier") || "").digest("base64url") === S.challenge && f.get("redirect_uri") === S.redirect;
    return ok ? send(grant()) : send({ error: "invalid_grant", error_description: "code_verifier was incorrect" }, 400); }

  if (p.startsWith("/v1/")) {
    S.log.push(`${req.method} ${p}${u.search}${body ? " " + body : ""}`);
    if (req.headers.authorization !== "Bearer " + S.access) return fail(401, "The access token expired");
    const [, , kind, i, sub] = p.split("/");
    const paged = l => { const r = cut(l, q); return r.error ? fail(r.status, r.error) : send(r); };
    if (kind === "artists") { const a = artists.find(x => x.id === i); if (!a) return fail(404, "Not found");
      return sub ? paged(albums.filter(x => x.artists[0].id === i && x.album_group === q.get("include_groups"))) : send(a); }
    if (kind === "albums") { const a = albums.find(x => x.id === i); if (!a) return fail(404, "Not found");
      const t = tracksOf(a); return sub ? paged(t) : send({ ...a, tracks: { items: t.slice(0, 50), next: t.length > 50 ? "more" : null } }); }
    if (kind === "shows") { const s = shows.find(x => x.id === i); if (!s) return fail(404, "Not found"); return sub ? paged(episodesOf(s)) : send(s); }
    if (kind === "search") { const m = l => ({ items: l.filter(x => x.name.toLowerCase().includes(q.get("q").toLowerCase())).slice(0, 5) }); return send({ artists: m(artists), shows: { items: [null, ...m(shows).items] } }); }
    if (p === "/v1/me/player/devices") return send({ devices: S.devices });
    if (p === "/v1/me/player") { tick(); return S.player ? send(S.player) : send(null, 204); }
    if (p.startsWith("/v1/me/player/")) {
      const dev = q.get("device_id") ? S.devices.find(d => d.id === q.get("device_id")) : S.devices.find(d => d.is_active);
      if (!dev) return fail(404, "Player command failed: No active device found", "NO_ACTIVE_DEVICE");
      tick(); const b = body ? JSON.parse(body) : null;
      if (sub === "play") {
        if (b?.uris) { if (!S.episodeUris && b.uris[0].includes("episode")) return fail(400, "Unsupported uri"); S.queue = b.uris; S.i = 0; }
        else if (b) { const [, t, cid] = b.context_uri.split(":"); S.queue = (t === "album" ? tracksOf(albums.find(x => x.id === cid)) : episodesOf(shows.find(x => x.id === cid))).map(x => x.uri); S.i = b.offset?.position ?? S.queue.indexOf(b.offset.uri); }
        if (b) S.player = { item: find(S.queue[S.i]), progress_ms: b.position_ms || 0 };
        if (!S.player) return fail(404, "Nothing to play", "NO_ACTIVE_DEVICE");
        S.player.is_playing = true; S.player.device = dev; S.at = Date.now(); S.devices.forEach(d => d.is_active = d === dev);
      } else if (sub === "shuffle") S.shuffle = q.get("state") === "true";
      else if (sub === "pause") S.player.is_playing = false;
      else if (sub === "seek") { S.player.progress_ms = Number(q.get("position_ms")); S.at = Date.now(); }
      else if (sub === "next" || sub === "previous") { S.i = Math.max(0, S.i + (sub === "next" ? 1 : -1)); if (!S.queue[S.i]) return fail(403, "Restriction violated"); S.player.item = find(S.queue[S.i]); S.player.progress_ms = 0; S.at = Date.now(); }
      return send(null, 204);
    }
    return fail(404, "Service not found");
  }
  const f = path.join(APP, p === "/" ? "index.html" : path.basename(p));
  if (!fs.existsSync(f)) return send({}, 404);
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, "127.0.0.1", () => console.log("Our Shelf with pretend Spotify: http://127.0.0.1:" + PORT));

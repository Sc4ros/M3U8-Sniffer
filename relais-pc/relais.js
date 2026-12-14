// Relais PC : reçoit la vidéo lue dans Chrome (extension M3U8 Sniffer) et la sert en M3U8 sur le réseau
// local, pour Stream Relay, VLC, Jellyfin… Aucune dépendance : lancer avec « node relais.js ».
'use strict';
const http = require('http');
const os = require('os');

const PORT = Number(process.env.PORT) || 8787;
const WINDOW = 8;                       // morceaux annoncés dans la playlist de direct
const FILE_TTL_MS = 4 * 60 * 1000;      // morceaux gardés 4 min
const CHANNEL_MAX_BYTES = 500 * 1024 * 1024;
const CHANNEL_TTL_MS = 60 * 60 * 1000;  // chaîne oubliée après 1 h sans rien recevoir
const WAIT_FILE_MS = 20000;
const SEG_EXTS = new Set(['ts', 'aac', 'ac3', 'eac3', 'ec3', 'mp3', 'mp4', 'm4s', 'm4a', 'm4v', 'cmfv', 'cmfa', 'fmp4', 'vtt', 'webvtt']);
const MIME = { ts: 'video/mp2t', aac: 'audio/aac', mp3: 'audio/mpeg', mp4: 'video/mp4', m4s: 'video/iso.segment', m4a: 'audio/mp4', m4v: 'video/mp4', fmp4: 'video/mp4', cmfv: 'video/mp4', cmfa: 'audio/mp4', vtt: 'text/vtt', webvtt: 'text/vtt', key: 'application/octet-stream' };

const channels = new Map();
const strip = (u) => String(u).split('#')[0].split('?')[0];
const abs = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };
const now = () => Date.now();
const log = (msg) => console.log(`${new Date().toLocaleTimeString('fr-FR')} ${msg}`);

function lanIps() {
  // Les cartes virtuelles (VirtualBox, VMware, WSL, VPN…) passent après la vraie carte Wi-Fi / Ethernet.
  const VIRTUAL = /virtual|vmware|vbox|vethernet|hyper-v|wsl|docker|radmin|zerotier|hamachi|tailscale|wireguard|vpn|tap|tun/i;
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push({ ip: a.address, virtual: VIRTUAL.test(name) || /^192\.168\.56\./.test(a.address) });
  }
  const score = ({ ip, virtual }) => (virtual ? 10 : 0) + (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => score(a) - score(b)).map((x) => x.ip);
}

function newChannel(name) {
  return {
    name, created: now(), updated: 0, lastFile: 0, appended: 0, bytes: 0,
    tracks: new Map(),       // playlist (sans paramètres) -> piste
    segIndex: new Map(),     // URL de morceau -> piste
    files: new Map(),        // URL -> { buf, at }
    keep: new Set(),         // segments d'initialisation et clés : jamais effacés
    ids: new Map(), urls: new Map(), idn: 0, kinds: new Map(),
    audioKeys: new Set(), variants: new Map(),
    tl: { video: [], audio: [] }, seq: { video: 0, audio: 0 },
    waiters: new Map(),
  };
}
function channel(name) {
  let c = channels.get(name);
  if (!c) channels.set(name, (c = newChannel(name)));
  return c;
}

function attrs(s) {
  const o = {};
  s.replace(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g, (_, k, q, v) => { o[k] = q !== undefined ? q : v; return ''; });
  return o;
}

// ---------- Réception d'une playlist ----------
function onPlaylist(c, url, text) {
  c.updated = now();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (text.includes('#EXT-X-STREAM-INF')) {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('#EXT-X-MEDIA:')) {
        const a = attrs(l.slice(13));
        if (a.TYPE === 'AUDIO' && a.URI) c.audioKeys.add(strip(abs(a.URI, url)));
      } else if (l.startsWith('#EXT-X-STREAM-INF:')) {
        const a = attrs(l.slice(18));
        const uri = lines.slice(i + 1).find((x) => !x.startsWith('#'));
        if (uri) c.variants.set(strip(abs(uri, url)), { bw: +a.BANDWIDTH || 0, res: a.RESOLUTION || '', codecs: a.CODECS || '' });
      }
    }
    return;
  }
  if (!text.includes('#EXTINF')) return;
  const key = strip(url);
  let t = c.tracks.get(key);
  if (!t) {
    c.tracks.set(key, (t = { key, segs: new Map(), lastSeq: -1, target: 6 }));
    log(`[${c.name}] nouvelle piste ${c.audioKeys.has(key) ? 'son' : 'vidéo'} : ${key.slice(0, 120)}`);
  }
  t.updated = now();
  t.target = +(text.match(/#EXT-X-TARGETDURATION:(\d+)/) || [])[1] || t.target;
  let seq = +(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0;
  let dur = null, map = null, keyLine = null, disc = false;
  const listed = [];
  for (const l of lines) {
    if (l.startsWith('#EXTINF:')) dur = parseFloat(l.slice(8)) || null;
    else if (l.startsWith('#EXT-X-MAP:')) {
      const m = l.match(/URI="([^"]+)"/);
      map = m ? abs(m[1], url) : null;
      if (map) { c.keep.add(map); c.kinds.set(map, 'init'); }
    } else if (l.startsWith('#EXT-X-KEY:')) {
      const a = attrs(l.slice(11));
      if (!a.METHOD || a.METHOD === 'NONE') keyLine = null;
      else {
        const u = a.URI && !/^(skd|data):/i.test(a.URI) ? abs(a.URI, url) : null;
        if (u) { c.keep.add(u); c.kinds.set(u, 'key'); }
        keyLine = { line: l, uri: u };
      }
    } else if (l.startsWith('#EXT-X-DISCONTINUITY') && !l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE')) disc = true;
    else if (!l.startsWith('#')) {
      const su = abs(l, url);
      if (su) {
        if (!t.segs.has(su)) t.segs.set(su, { seq, dur, map, key: keyLine, disc });
        c.segIndex.set(su, key);
        listed.push(su);
      }
      seq++; dur = null; disc = false;
    }
  }
  while (t.segs.size > 400) t.segs.delete(t.segs.keys().next().value);
  while (c.segIndex.size > 4000) c.segIndex.delete(c.segIndex.keys().next().value);
  // Morceaux arrivés avant leur playlist
  for (const su of listed) if (c.files.has(su)) append(c, t, su);
}

// ---------- Réception d'un morceau (segment, init, clé) ----------
function storeFile(c, url, buf) {
  const t0 = now();
  c.lastFile = t0;
  const old = c.files.get(url);
  if (old) c.bytes -= old.buf.length;
  c.files.set(url, { buf, at: t0 });
  c.bytes += buf.length;
  for (const [u, f] of c.files) {
    if (c.bytes <= CHANNEL_MAX_BYTES && t0 - f.at <= FILE_TTL_MS) break;
    if (c.keep.has(u)) continue;
    c.files.delete(u); c.bytes -= f.buf.length;
  }
  const w = c.waiters.get(url);
  if (w) { c.waiters.delete(url); w.forEach((fn) => fn()); }
}

function onFile(c, url, buf) {
  storeFile(c, url, buf);
  const tk = c.segIndex.get(url);
  if (tk && c.tracks.has(tk)) append(c, c.tracks.get(tk), url);
}

function append(c, t, url) {
  const s = t.segs.get(url);
  if (!s || s.appended) return;
  s.appended = true;
  if (s.seq <= t.lastSeq) return; // morceau plus ancien (retour en arrière du lecteur) : ignoré
  t.lastSeq = s.seq;
  const role = c.audioKeys.has(t.key) ? 'audio' : 'video';
  const tl = c.tl[role];
  const prev = tl[tl.length - 1];
  const disc = !!prev && (s.disc || prev.track !== t.key);
  const dseq = (prev ? prev.dseq : 0) + (disc ? 1 : 0); // nombre de coupures depuis le début
  tl.push({ n: c.seq[role]++, url, dur: s.dur || t.target || 6, map: s.map, key: s.key, track: t.key, disc, dseq, at: now() });
  c.appended++;
  c.secs = c.secs || { video: 0, audio: 0 };
  c.secs[role] += s.dur || t.target || 6;
  c.lastHls = now();
  if (c.appended === 1) log(`[${c.name}] ✓ premier morceau de vidéo reçu : le relais marche`);
  while (tl.length > 60) tl.shift();
}

// ---------- Capture à l'entrée du lecteur (MediaSource) ----------
// L'extension envoie tout ce que le lecteur de la page reçoit (MP4 fragmenté : segment d'initialisation,
// puis morceaux moof+mdat), une piste par SourceBuffer (souvent image et son séparés). On en refait des
// playlists HLS. Utilisé quand les liens classiques ne passent plus (partage entre spectateurs, etc.).
const MSE_SWITCH_MS = 10000;

function mp4Boxes(buf, start = 0, end = buf.length) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = Number(buf.readBigUInt64BE(p + 8)); hdr = 16;
    } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break; // boîte incomplète : la suite arrivera au prochain envoi
    out.push({ type, start: p, hdr, end: p + size });
    p += size;
  }
  return out;
}
const mp4Kids = (buf, box) => mp4Boxes(buf, box.start + box.hdr, box.end);
const mp4Kid = (buf, box, type) => box && mp4Kids(buf, box).find((b) => b.type === type);

function parseInit(buf) {
  const tracks = {};
  const moov = mp4Boxes(buf).find((b) => b.type === 'moov');
  if (!moov) return { tracks };
  for (const trak of mp4Kids(buf, moov).filter((b) => b.type === 'trak')) {
    try {
      const tkhd = mp4Kid(buf, trak, 'tkhd');
      const mdhd = mp4Kid(buf, mp4Kid(buf, trak, 'mdia'), 'mdhd');
      if (!tkhd || !mdhd) continue;
      const tc = tkhd.start + tkhd.hdr, mc = mdhd.start + mdhd.hdr;
      const id = buf.readUInt32BE(tc + (buf[tc] === 1 ? 20 : 12));
      const timescale = buf.readUInt32BE(mc + (buf[mc] === 1 ? 20 : 12));
      tracks[id] = { timescale, defDur: 0 };
    } catch {}
  }
  const mvex = mp4Kid(buf, moov, 'mvex');
  for (const trex of mvex ? mp4Kids(buf, mvex).filter((b) => b.type === 'trex') : []) {
    const c0 = trex.start + trex.hdr;
    const id = buf.readUInt32BE(c0 + 4);
    if (tracks[id]) tracks[id].defDur = buf.readUInt32BE(c0 + 12);
  }
  return { tracks };
}

// Début et durée (en secondes) d'un ou plusieurs fragments moof+mdat.
function fragTiming(buf, init) {
  let start = null, dur = 0;
  for (const moof of mp4Boxes(buf).filter((b) => b.type === 'moof')) {
    let fragDur = 0, fragStart = null;
    for (const traf of mp4Kids(buf, moof).filter((b) => b.type === 'traf')) {
      try {
        const tfhd = mp4Kid(buf, traf, 'tfhd');
        if (!tfhd) continue;
        const hc = tfhd.start + tfhd.hdr;
        const hflags = buf.readUInt32BE(hc) & 0xffffff;
        const id = buf.readUInt32BE(hc + 4);
        const track = (init && init.tracks[id]) || { timescale: 90000, defDur: 0 };
        let hp = hc + 8;
        if (hflags & 0x1) hp += 8;
        if (hflags & 0x2) hp += 4;
        let defDur = track.defDur;
        if (hflags & 0x8) defDur = buf.readUInt32BE(hp);
        const tfdt = mp4Kid(buf, traf, 'tfdt');
        let base = null;
        if (tfdt) {
          const dc = tfdt.start + tfdt.hdr;
          base = buf[dc] === 1 ? Number(buf.readBigUInt64BE(dc + 4)) : buf.readUInt32BE(dc + 4);
        }
        let total = 0;
        for (const trun of mp4Kids(buf, traf).filter((b) => b.type === 'trun')) {
          const rc = trun.start + trun.hdr;
          const rflags = buf.readUInt32BE(rc) & 0xffffff;
          const count = buf.readUInt32BE(rc + 4);
          let rp = rc + 8;
          if (rflags & 0x1) rp += 4;
          if (rflags & 0x4) rp += 4;
          for (let i = 0; i < count; i++) {
            if (rflags & 0x100) { total += buf.readUInt32BE(rp); rp += 4; } else total += defDur;
            if (rflags & 0x200) rp += 4;
            if (rflags & 0x400) rp += 4;
            if (rflags & 0x800) rp += 4;
          }
        }
        const secs = total / track.timescale;
        if (secs > fragDur) fragDur = secs;
        if (base != null && fragStart == null) fragStart = base / track.timescale;
      } catch {}
    }
    if (start == null && fragStart != null) start = fragStart;
    dur += fragDur;
  }
  return { start, dur };
}

function onMse(c, sbId, mime, buf) {
  const m = c.mse || (c.mse = { sbs: new Map(), tl: { video: [], audio: [] }, count: 0, step: 0, last: 0 });
  let sb = m.sbs.get(sbId);
  if (!sb) {
    sb = { id: sbId, mime: '', pending: Buffer.alloc(0), init: null, initN: 0, parsed: null, n: 0, lastEnd: -Infinity };
    m.sbs.set(sbId, sb);
    while (m.sbs.size > 20) m.sbs.delete(m.sbs.keys().next().value);
  }
  if (mime) sb.mime = mime;
  sb.role = /^audio\//i.test(sb.mime) ? 'audio' : 'video';
  sb.codecs = (sb.mime.match(/codecs\s*=\s*"?([^";]+)/i) || [])[1] || '';
  sb.pending = sb.pending.length ? Buffer.concat([sb.pending, buf]) : buf;
  if (sb.pending.length > 64 * 1024 * 1024) sb.pending = Buffer.alloc(0); // données illisibles : on repart de zéro

  const boxes = mp4Boxes(sb.pending);
  let used = 0, initParts = [], media = [], group = [];
  for (const b of boxes) {
    const bytes = sb.pending.subarray(b.start, b.end);
    if (b.type === 'ftyp' || b.type === 'moov') {
      initParts.push(bytes);
      if (b.type === 'moov') { setInit(c, sb, Buffer.concat(initParts)); initParts = []; }
      used = b.end;
    } else if (b.type === 'moof') {
      group = [bytes];
    } else if (b.type === 'mdat') {
      if (group.length) { group.push(bytes); media.push(...group); group = []; }
      used = b.end;
    } else if (group.length) group.push(bytes);
    else { media.push(bytes); used = b.end; } // styp, sidx, prft, emsg… : gardés avec les morceaux
  }
  sb.pending = Buffer.from(sb.pending.subarray(used));
  if (!media.some((x) => x.toString('latin1', 4, 8) === 'moof') || !sb.init) return;
  const seg = Buffer.concat(media);
  const { start, dur } = fragTiming(seg, sb.parsed);
  if (!(dur > 0)) return;
  // Morceau déjà vu (le lecteur recharge une partie, ou change de qualité en recouvrant) : ignoré.
  if (start != null && start < sb.lastEnd - 0.5) return;
  if (start != null) sb.lastEnd = start + dur;
  sb.n++;
  const url = `mse://${sb.id}/${sb.n}.m4s`;
  storeFile(c, url, seg);
  // Numéros alignés sur le temps de la vidéo : image et son d'un même moment ont le même numéro
  // (Stream Relay les réunit d'après ce numéro).
  const tl = m.tl[sb.role];
  const prev = tl[tl.length - 1];
  if (!m.step) m.step = Math.max(0.5, Math.round(dur * 10) / 10);
  const n = prev ? prev.n + 1 : (start != null ? Math.round(start / m.step) : 0);
  const track = `${sb.id}#${sb.initN}`;
  const disc = !!prev && prev.track !== track;
  const dseq = (prev ? prev.dseq : 0) + (disc ? 1 : 0);
  tl.push({ n, url, dur, map: sb.initUrl, key: null, track, disc, dseq, at: now(), size: seg.length, codecs: sb.codecs });
  while (tl.length > 60) tl.shift();
  m.count++;
  m.secs = m.secs || { video: 0, audio: 0 };
  m.secs[sb.role] += dur;
  m.last = now();
  if (m.count === 1) log(`[${c.name}] données reçues à l'entrée du lecteur (${sb.role === 'audio' ? 'son' : 'image'} : ${sb.mime})`);
}

function setInit(c, sb, buf) {
  if (sb.init && sb.init.equals(buf)) return;
  sb.init = buf;
  sb.initN++;
  sb.parsed = parseInit(buf);
  sb.initUrl = `mse://${sb.id}/init${sb.initN}.mp4`;
  c.keep.add(sb.initUrl);
  c.kinds.set(sb.initUrl, 'init');
  storeFile(c, sb.initUrl, buf);
}

// Playlists servies : liens classiques tant qu'ils marchent, sinon entrée du lecteur (sans retour arrière).
function activeSet(c) {
  const m = c.mse;
  const lastHls = c.tl.video[c.tl.video.length - 1];
  const patience = Math.max(MSE_SWITCH_MS, lastHls ? lastHls.dur * 2500 : 0); // morceaux longs : on attend plus
  if (c.mode !== 'mse' && m && m.count && now() - (c.lastHls || 0) > patience && now() - m.last < MSE_SWITCH_MS) {
    c.mode = 'mse';
    log(`[${c.name}] les liens classiques ne passent plus (partage entre spectateurs ?) : relais depuis l'entrée du lecteur`);
  }
  return c.mode === 'mse' ? m.tl : c.tl;
}

// ---------- Ce qu'on sert ----------
function fileId(c, url) {
  let id = c.ids.get(url);
  if (!id) {
    const kind = c.kinds.get(url);
    const ext0 = strip(url).split('/').pop().split('.').pop().toLowerCase();
    const ext = kind === 'key' ? 'key' : SEG_EXTS.has(ext0) ? ext0 : kind === 'init' ? 'mp4' : 'ts';
    id = (++c.idn).toString(36) + '.' + ext;
    c.ids.set(url, id); c.urls.set(id, url);
  }
  return `/f/${c.name}/${id}`;
}

function mediaPlaylist(c, role) {
  const tl = activeSet(c)[role];
  if (!tl.length) return null;
  const win = tl.slice(-WINDOW);
  const target = Math.max(1, Math.ceil(Math.max(...win.map((e) => e.dur))));
  const out = ['#EXTM3U', '#EXT-X-VERSION:6', `#EXT-X-TARGETDURATION:${target}`, `#EXT-X-MEDIA-SEQUENCE:${win[0].n}`];
  out.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${win[0].dseq}`);
  let curMap = null, curKey = null;
  win.forEach((e, i) => {
    if (e.disc && i > 0) out.push('#EXT-X-DISCONTINUITY');
    const k = e.key ? e.key.line : null;
    if (k !== curKey) {
      if (e.key) out.push(e.key.uri ? e.key.line.replace(/URI="[^"]*"/, `URI="${fileId(c, e.key.uri)}"`) : e.key.line);
      else out.push('#EXT-X-KEY:METHOD=NONE');
      curKey = k;
    }
    if (e.map && (e.map !== curMap || (e.disc && i > 0))) { out.push(`#EXT-X-MAP:URI="${fileId(c, e.map)}"`); curMap = e.map; }
    out.push(`#EXTINF:${e.dur.toFixed(3)},`, fileId(c, e.url));
  });
  return out.join('\n') + '\n';
}

function livePlaylist(c) {
  const set = activeSet(c);
  const v = set.video, a = set.audio;
  const audioActive = v.length && a.length && now() - a[a.length - 1].at < 60000;
  if (!audioActive) return mediaPlaylist(c, v.length ? 'video' : 'audio');
  let info = c.variants.get(v[v.length - 1].track) || {};
  if (c.mode === 'mse') {
    const win = [...v.slice(-WINDOW), ...a.slice(-WINDOW)];
    const secs = v.slice(-WINDOW).reduce((t, e) => t + e.dur, 0) || 1;
    const codecs = [v[v.length - 1].codecs, a[a.length - 1].codecs].filter(Boolean).join(',');
    info = { bw: Math.round((win.reduce((t, e) => t + e.size, 0) * 8 / secs) * 1.2), codecs };
  }
  const inf = [`BANDWIDTH=${info.bw || 3000000}`];
  if (info.res) inf.push(`RESOLUTION=${info.res}`);
  if (info.codecs) inf.push(`CODECS="${info.codecs}"`);
  inf.push('AUDIO="aud"');
  return ['#EXTM3U', '#EXT-X-VERSION:6',
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="/live/${c.name}/audio.m3u8"`,
    `#EXT-X-STREAM-INF:${inf.join(',')}`, `/live/${c.name}/video.m3u8`].join('\n') + '\n';
}

function waitFile(c, url, ms) {
  const f = c.files.get(url);
  if (f) return Promise.resolve(f);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); resolve(c.files.get(url) || null); };
    const timer = setTimeout(() => {
      const list = c.waiters.get(url) || [];
      const i = list.indexOf(done);
      if (i >= 0) list.splice(i, 1);
      resolve(null);
    }, ms);
    if (!c.waiters.has(url)) c.waiters.set(url, []);
    c.waiters.get(url).push(done);
  });
}

function secondsOf(c) {
  const sx = (c.mode === 'mse' ? c.mse && c.mse.secs : c.secs) || { video: 0, audio: 0 };
  return sx.video || sx.audio || 0;
}

function info() {
  return {
    port: PORT, ips: lanIps(),
    channels: [...channels.values()].map((c) => ({
      name: c.name, segments: c.appended + (c.mse ? c.mse.count : 0), mode: (activeSet(c), c.mode === 'mse' ? 'lecteur' : 'liens'),
      seconds: Math.round(secondsOf(c)),
      age: c.lastFile ? Math.round((now() - c.lastFile) / 1000) : null,
      tracks: c.tracks.size, audio: activeSet(c).audio.length > 0,
    })),
  };
}

// Page d'état (http://localhost:8787/) : se met à jour toute seule via /info.
function statusPage() {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Relais PC</title>
<style>
:root{--bg:#0f1117;--panel:#171a23;--line:#2a2f3e;--text:#e8eaf0;--muted:#8b92a5;--accent:#7c3aed;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444;--link:#a5b4fc}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,"Segoe UI",sans-serif}
.wrap{max-width:880px;margin:0 auto;padding:28px 20px}
h1{margin:0;font-size:22px}.sub{color:var(--muted);margin:4px 0 22px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:12px}
.head{display:flex;align-items:center;gap:12px}.name{font-weight:700;font-size:16px;flex:1;word-break:break-all}
.dot{width:12px;height:12px;border-radius:50%;flex:0 0 auto}.ok{background:var(--ok);box-shadow:0 0 0 4px rgba(34,197,94,.18)}
.warn{background:var(--warn);box-shadow:0 0 0 4px rgba(245,158,11,.18)}.bad{background:var(--bad);box-shadow:0 0 0 4px rgba(239,68,68,.18)}
.state{font-weight:600}.state.ok,.state.warn,.state.bad{background:none;box-shadow:none}.state.ok{color:var(--ok)}.state.warn{color:var(--warn)}.state.bad{color:var(--bad)}
.stats{display:flex;gap:22px;flex-wrap:wrap;color:var(--muted);margin:10px 0 12px}.stats b{color:var(--text);font-weight:600}
.link{display:flex;gap:8px;align-items:center}.link code{flex:1;font:13px Consolas,monospace;color:var(--link);background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:9px 11px;word-break:break-all}
button{font:inherit;font-weight:600;cursor:pointer;border:0;border-radius:9px;padding:9px 14px;background:var(--accent);color:#fff}button:hover{filter:brightness(1.15)}
.empty{text-align:center;color:var(--muted);padding:34px 20px}.empty b{display:block;color:var(--text);font-size:16px;margin-bottom:6px}
ol{color:var(--muted);text-align:left;display:inline-block;margin:10px 0 0}ol b{color:var(--text)}
.foot{color:var(--muted);font-size:12.5px;margin-top:18px}
#toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:var(--ok);color:#052e16;padding:8px 16px;border-radius:9px;font-weight:700;opacity:0;transition:.2s}#toast.show{opacity:1}
</style></head><body><div class="wrap">
<h1>📡 Relais PC</h1><div class="sub">Les vidéos lues dans le navigateur de ce PC, renvoyées sur ton réseau pour Stream Relay.</div>
<div id="list"></div>
<div class="foot">Laisse la fenêtre noire du relais ouverte. Cette page se met à jour toute seule.</div>
</div><div id="toast"></div>
<script>
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const dur=s=>{s=Math.round(s||0);const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;return h?h+' h '+String(m).padStart(2,'0'):m?m+' min '+String(x).padStart(2,'0'):x+' s'};
const ago=s=>s==null?'—':s<60?'il y a '+s+' s':'il y a '+Math.round(s/60)+' min';
function toast(t){const e=document.getElementById('toast');e.textContent=t;e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),1500)}
function copy(t){const done=()=>toast('Lien copié : colle-le dans Stream Relay');if(navigator.clipboard&&isSecureContext)navigator.clipboard.writeText(t).then(done);else{const a=document.createElement('textarea');a.value=t;document.body.appendChild(a);a.select();document.execCommand('copy');a.remove();done()}}
function state(c){if(!c.segments)return['warn','En attente de la vidéo'];if(c.age>30)return['bad','Plus rien depuis '+dur(c.age)];return['ok','Ça marche']}
async function refresh(){
  let info;try{info=await (await fetch('/info',{cache:'no-store'})).json()}catch{return}
  const host=(location.hostname==='localhost'||location.hostname==='127.0.0.1')?(info.ips[0]||location.hostname):location.hostname;
  const L=document.getElementById('list');
  if(!info.channels.length){L.innerHTML='<div class="card empty"><b>Aucune chaîne relayée pour l’instant</b>Pour en ajouter une :<br><ol><li>Ouvre la page de la chaîne dans le navigateur et <b>lance la vidéo</b>.</li><li>Clique sur l’extension <b>M3U8 Sniffer</b> → onglet <b>Relais</b>.</li><li>Clique sur <b>Démarrer le relais</b>, puis <b>Copier le lien</b>.</li><li>Colle ce lien dans <b>Stream Relay</b> comme un lien M3U.</li></ol></div>';return}
  L.innerHTML=info.channels.map(c=>{const[cls,txt]=state(c);const link='http://'+host+':'+info.port+'/live/'+c.name+'.m3u8';
    return '<div class="card"><div class="head"><span class="dot '+cls+'"></span><span class="name">'+esc(c.name)+'</span><span class="state '+cls+'">'+txt+'</span></div>'+
    '<div class="stats"><span>Relayé : <b>'+dur(c.seconds)+'</b></span><span>Dernier morceau : <b>'+ago(c.age)+'</b></span><span>Source : <b>'+(c.mode==='lecteur'?'lecteur de la page':'liens du site')+'</b></span>'+(c.audio?'<span>Image et son <b>séparés</b></span>':'')+'</div>'+
    '<div class="link"><code>'+esc(link)+'</code><button data-link="'+esc(link)+'">Copier</button></div></div>'}).join('');
}
document.addEventListener('click',e=>{const b=e.target.closest('button[data-link]');if(b)copy(b.dataset.link)});
refresh();setInterval(refresh,2000);
</script></body></html>`;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// ---------- Serveur HTTP ----------
function readBody(req, max = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (d) => { size += d.length; if (size > max) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const validName = (n) => /^[a-z0-9][a-z0-9_-]{0,59}$/.test(n);

function send(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-cache, no-store', 'access-control-allow-origin': '*' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);

    // Envois de l'extension : seulement depuis ce PC.
    if (req.method === 'POST' && p[0] === 'push') {
      if (!isLocal(req)) return send(res, 403, 'interdit\n');
      const [, name, kind] = p;
      if (!validName(name || '')) return send(res, 400, 'nom invalide\n');
      const body = await readBody(req);
      if (kind === 'reset') {
        channels.set(name, newChannel(name));
        log(`[${name}] relais démarré`);
        return send(res, 200, 'ok\n');
      }
      const src = u.searchParams.get('u');
      if (kind === 'mse') {
        if (!src || !/^[a-z0-9]{1,40}$/i.test(src)) return send(res, 400, 'lecteur inconnu\n');
        onMse(channel(name), src, u.searchParams.get('m') || '', body);
        return send(res, 200, 'ok\n');
      }
      if (!src || !/^https?:\/\//i.test(src)) return send(res, 400, 'adresse manquante\n');
      const c = channel(name);
      if (kind === 'playlist') onPlaylist(c, src, body.toString('utf8'));
      else if (kind === 'file') onFile(c, src, body);
      else return send(res, 404, 'inconnu\n');
      return send(res, 200, 'ok\n');
    }

    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'méthode refusée\n');
    if (!p.length) return send(res, 200, statusPage(), 'text/html; charset=utf-8');
    if (p[0] === 'info') return send(res, 200, JSON.stringify(info()), 'application/json');

    // /live/<nom>.m3u8, /live/<nom>/video.m3u8, /live/<nom>/audio.m3u8
    if (p[0] === 'live') {
      const name = (p[1] || '').replace(/\.m3u8$/, '');
      const c = channels.get(name);
      if (!c) return send(res, 404, `Chaîne « ${name} » inconnue : lance le relais depuis l'extension.\n`);
      let text;
      if (p.length === 2) text = livePlaylist(c);
      else if (p[2] === 'video.m3u8') text = mediaPlaylist(c, 'video');
      else if (p[2] === 'audio.m3u8') text = mediaPlaylist(c, 'audio');
      if (!text) return send(res, 503, 'Pas encore de vidéo reçue : lance la lecture dans l’onglet Chrome.\n');
      return send(res, 200, text, 'application/vnd.apple.mpegurl');
    }

    // /f/<nom>/<id>.<ext> : un morceau (attendu jusqu'à 20 s s'il n'est pas encore arrivé)
    if (p[0] === 'f' && p.length === 3) {
      const c = channels.get(p[1]);
      const src = c && c.urls.get(p[2]);
      if (!src) return send(res, 404, 'morceau inconnu\n');
      const f = await waitFile(c, src, WAIT_FILE_MS);
      if (!f) return send(res, 404, 'morceau pas reçu\n');
      const ext = p[2].split('.').pop();
      res.writeHead(200, { 'content-type': MIME[ext] || 'video/mp2t', 'content-length': f.buf.length, 'cache-control': 'max-age=60', 'access-control-allow-origin': '*' });
      return res.end(req.method === 'HEAD' ? undefined : f.buf);
    }
    send(res, 404, 'introuvable\n');
  } catch (err) {
    if (!res.headersSent) send(res, 500, `erreur : ${err.message}\n`);
  }
});

setInterval(() => {
  for (const [name, c] of channels) {
    if (now() - Math.max(c.created, c.updated, c.lastFile) > CHANNEL_TTL_MS) { channels.delete(name); log(`[${name}] oubliée (plus rien reçu depuis 1 h)`); }
  }
}, 60000).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Le port ${PORT} est déjà pris : le relais tourne peut-être déjà dans une autre fenêtre.`);
  else console.error('Erreur du serveur :', err.message);
  process.exit(1);
});

server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
  const ip = lanIps()[0] || 'IP-DU-PC';
  console.log('==============================================================');
  console.log(' 📡 Relais PC démarré : laisse cette fenêtre ouverte.');
  console.log(`   Page d'état : http://localhost:${PORT}/`);
  console.log(`   Liens pour Stream Relay : http://${ip}:${PORT}/live/<nom>.m3u8`);
  console.log(' Si Windows demande l’accès au réseau : coche « Réseaux privés » et Autoriser.');
  console.log('==============================================================');
});

// M3U8 Sniffer - script injecté dans le contexte de la page (MAIN world)
// Intercepte fetch / XHR / blobs / <video>.src / Performance API et scanne le DOM.
(() => {
  if (window.__m3u8SnifferInjected) return;
  try { Object.defineProperty(window, '__m3u8SnifferInjected', { value: true }); } catch { window.__m3u8SnifferInjected = true; }

  const EVT = '__m3u8_sniffer_evt__';
  const MAX_SCAN = 2 * 1024 * 1024;
  const URL_HINT = /\.m3u8(?:$|[?#&;\/])|[?&](?:format|type|ext|fmt)=m3u8/i;
  const CT_HINT = /mpegurl/i;
  const MEDIA_CT = /^(video|audio|image|font)\//i;
  const TEXTY_CT = /json|text|javascript|xml|octet-stream|mpegurl|^$/i;
  const ABS_RE = /https?:\/\/[^\s"'<>`\\^{}|]{1,1500}?\.m3u8(?:[?#][^\s"'<>`\\^{}|]{0,2000})?/gi;
  const REL_RE = /["'(=\s]((?:\.{1,2}\/|\/)?[\w\-.~%!$&*+,;:@\/]{0,1500}?[\w\-]\.m3u8(?:\?[^"'\s<>)\\]{0,2000})?)(?=["'\s)<>\\]|$)/gi;

  const seen = new Set();
  const isPlaylist = t => typeof t === 'string' && /^\uFEFF?\s*#EXTM3U/.test(t);
  const abs = (u, base) => { try { return new URL(u, base || location.href).href; } catch { return null; } };

  function report(url, source, extra) {
    if (!url) return;
    url = String(url);
    const a = /^(blob|data):/i.test(url) ? url : abs(url);
    if (!a || /^data:/i.test(a)) return;
    const key = source + '|' + a + (extra && extra.body ? '|b' : '');
    if (seen.has(key)) return;
    seen.add(key);
    const payload = Object.assign({ url: a, source, frameUrl: location.href }, extra || {});
    try { window.dispatchEvent(new CustomEvent(EVT, { detail: JSON.stringify(payload) })); } catch {}
  }

  // ---------- Relais vers le PC : on recopie ce que le lecteur de la page reçoit ----------
  const CTL = '__m3u8_sniffer_ctl__';
  let relayOn = false;
  const recentPlaylists = new Map();  // dernières playlists vues (pour démarrer le relais à tout moment)
  const wanted = new Map();           // URL exacte -> 'seg' | 'init' | 'key'
  const wantedLoose = new Map();      // URL sans paramètres -> URL exacte
  const smallCache = new Map();       // segments d'initialisation et clés, toujours gardés (petits)
  const stripQ = u => String(u).split('#')[0].split('?')[0];
  const trimMap = (m, n) => { while (m.size > n) m.delete(m.keys().next().value); };
  function want(u, kind) {
    wanted.delete(u); wanted.set(u, kind); wantedLoose.set(stripQ(u), u);
    trimMap(wanted, 4000); trimMap(wantedLoose, 4000);
  }
  function relayPost(kind, url, data, mime) {
    try { window.postMessage({ __m3u8relay: true, kind, url, data, mime }, '*'); } catch {}
  }
  function notePlaylist(url, text) {
    if (!isPlaylist(text) || !/^https?:/i.test(url)) return;
    recentPlaylists.delete(url); recentPlaylists.set(url, text); trimMap(recentPlaylists, 12);
    const media = /#EXTINF/.test(text);
    for (const raw of text.split(/\r?\n/)) {
      const l = raw.trim();
      if (!l) continue;
      if (l.startsWith('#EXT-X-MAP:') || l.startsWith('#EXT-X-KEY:')) {
        const m = l.match(/URI="([^"]+)"/);
        if (m && !/^(skd|data):/i.test(m[1])) { const u = abs(m[1], url); if (u) want(u, l.startsWith('#EXT-X-MAP') ? 'init' : 'key'); }
      } else if (media && !l.startsWith('#')) { const u = abs(l, url); if (u) want(u, 'seg'); }
    }
    if (relayOn) relayPost('playlist', url, text);
  }
  function keyOf(...urls) {
    for (const u of urls) {
      if (!u) continue;
      const a = abs(u);
      if (!a) continue;
      if (wanted.has(a)) return a;
      const l = wantedLoose.get(stripQ(a));
      if (l) return l;
    }
    return null;
  }
  function gotBytes(key, buf) {
    if (wanted.get(key) !== 'seg') { smallCache.delete(key); smallCache.set(key, buf); trimMap(smallCache, 40); }
    if (relayOn) relayPost('file', key, buf);
  }
  window.addEventListener(CTL, e => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (!d) return;
    const was = relayOn;
    relayOn = !!d.relay;
    if (relayOn && !was) {
      for (const [u, t] of recentPlaylists) relayPost('playlist', u, t);
      for (const [u, b] of smallCache) relayPost('file', u, b);
      // Lecteurs déjà démarrés : leur segment d'initialisation, sans lequel le reste est illisible.
      for (const sb of sourceBuffers) if (sb.__m3u8Init) relayPost('mse', sb.__m3u8Id, sb.__m3u8Init, sb.__m3u8Mime);
    }
  });
  function captureFetch(res, reqUrl) {
    try {
      if (!res || !res.ok || res.status === 206) return;
      const key = keyOf(reqUrl, res.url);
      if (!key || (!relayOn && wanted.get(key) === 'seg')) return;
      res.clone().arrayBuffer().then(b => gotBytes(key, b)).catch(() => {});
    } catch {}
  }

  const clean = u => u.replace(/&amp;/g, '&').replace(/&quot;.*$/, '').replace(/[),.;]+$/, '');

  // Scanne un texte (HTML, JSON d'API, script) à la recherche de liens m3u8,
  // y compris échappés (\/ , /), encodés (%2F) ou en base64 (aHR0c...).
  function scanText(text, base, source) {
    if (!text || typeof text !== 'string' || !/m3u8|aHR0c/i.test(text)) return;
    const variants = new Set([text]);
    const un = text.replace(/\\u002[fF]/g, '/').replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
    variants.add(un);
    if (/%2F/i.test(un)) variants.add(un.replace(/%3A/gi, ':').replace(/%2F/gi, '/').replace(/%3F/gi, '?').replace(/%3D/gi, '=').replace(/%26/gi, '&'));
    const b64 = un.match(/aHR0c[A-Za-z0-9+\/_-]{8,}={0,2}/g);
    if (b64) for (const s of b64.slice(0, 300)) {
      try {
        let x = s.replace(/-/g, '+').replace(/_/g, '/');
        while (x.length % 4) x += '=';
        const d = atob(x);
        if (/m3u8/i.test(d)) variants.add(' "' + d + '" ');
      } catch {}
    }
    for (const v of variants) {
      if (!/m3u8/i.test(v)) continue;
      for (const m of v.matchAll(ABS_RE)) report(clean(m[0]), source);
      for (const m of v.matchAll(REL_RE)) {
        const r = m[1];
        if (/^https?:/i.test(r) || /^[a-z]+:/i.test(r) && !r.startsWith('//')) continue;
        report(abs(clean(r), base), source);
      }
    }
  }

  // Lit une copie de la réponse sans gêner la page, en abandonnant vite si ce n'est pas du texte utile
  async function readClone(res, mustBePlaylist) {
    let c;
    try { c = res.clone(); } catch { return null; }
    try {
      if (!c.body) { const t = await c.text(); return t.length > MAX_SCAN ? null : t; }
      const reader = c.body.getReader(); const dec = new TextDecoder(); let out = ''; let checked = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        out += dec.decode(value, { stream: true });
        if (!checked && out.length >= 16) {
          checked = true;
          if (mustBePlaylist && !isPlaylist(out)) { reader.cancel().catch(() => {}); return null; }
        }
        if (out.length > MAX_SCAN) { reader.cancel().catch(() => {}); return null; }
      }
      return out + dec.decode();
    } catch { return null; }
  }

  // ---------- fetch ----------
  async function inspectResponse(res, reqUrl) {
    if (!res || res.type === 'opaque') return;
    const url = res.url || reqUrl;
    if (!url) return;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const len = +res.headers.get('content-length') || 0;
    if (CT_HINT.test(ct) || URL_HINT.test(url)) {
      const t = await readClone(res, false);
      if (isPlaylist(t)) notePlaylist(url, t);
      if (isPlaylist(t)) report(url, 'fetch', { body: t.slice(0, 300000), status: res.status });
      else report(url, 'fetch', { status: res.status });
      return;
    }
    if (MEDIA_CT.test(ct) || len > MAX_SCAN || !TEXTY_CT.test(ct)) return;
    const binaryish = /octet-stream/.test(ct) || ct === '';
    const t = await readClone(res, binaryish);
    if (t == null) return;
    if (isPlaylist(t)) { notePlaylist(url, t); report(url, 'fetch-sniff', { body: t.slice(0, 300000), status: res.status }); }
    else scanText(t, url, 'fetch-json');
  }

  const ofetch = window.fetch;
  if (typeof ofetch === 'function') {
    const wrapped = function (input) {
      let reqUrl;
      try { reqUrl = typeof input === 'string' ? input : (input instanceof URL ? input.href : input && input.url); } catch {}
      const p = ofetch.apply(this, arguments);
      try { p.then(r => { inspectResponse(r, reqUrl).catch(() => {}); captureFetch(r, reqUrl); }, () => {}); } catch {}
      return p;
    };
    try { Object.defineProperty(wrapped, 'toString', { value: () => ofetch.toString() }); } catch {}
    window.fetch = wrapped;
  }

  // ---------- XMLHttpRequest ----------
  const XP = XMLHttpRequest.prototype;
  const xOpen = XP.open, xSend = XP.send;
  XP.open = function (m, u) { try { this.__m3u8Url = String(u); } catch {} return xOpen.apply(this, arguments); };
  XP.send = function () { try { this.addEventListener('load', onXhrLoad); } catch {} return xSend.apply(this, arguments); };
  function onXhrLoad() {
    try {
      const url = this.responseURL || this.__m3u8Url;
      if (!url) return;
      const ct = (this.getResponseHeader('content-type') || '').toLowerCase();
      const hint = CT_HINT.test(ct) || URL_HINT.test(url);
      const rt = this.responseType;
      let text = null;
      if (rt === '' || rt === 'text') text = this.responseText;
      else if (rt === 'json') { try { text = JSON.stringify(this.response); } catch {} }
      else if (rt === 'arraybuffer' && this.response && this.response.byteLength < MAX_SCAN) {
        const head = new TextDecoder().decode(new Uint8Array(this.response, 0, Math.min(16, this.response.byteLength)));
        if (isPlaylist(head)) text = new TextDecoder().decode(this.response);
      }
      if (text && text.length > MAX_SCAN) text = hint ? text.slice(0, MAX_SCAN) : null;
      if (isPlaylist(text)) { notePlaylist(url, text); return report(url, hint ? 'xhr' : 'xhr-sniff', { body: text.slice(0, 300000), status: this.status }); }
      if (hint) return report(url, 'xhr', { status: this.status });
      if (text && !MEDIA_CT.test(ct)) scanText(text, url, 'xhr-json');
    } catch {}
  }

  // Morceaux binaires lus par le lecteur (hls.js, video.js…) : copiés au moment où il lit xhr.response,
  // avant qu'il ne les transfère à son worker (après, ils ne sont plus lisibles).
  const respDesc = Object.getOwnPropertyDescriptor(XP, 'response');
  if (respDesc && respDesc.get) {
    try {
      Object.defineProperty(XP, 'response', {
        configurable: true, enumerable: respDesc.enumerable,
        get() {
          const r = respDesc.get.call(this);
          try {
            if (!this.__m3u8Grabbed && r instanceof ArrayBuffer && this.readyState === 4 && this.status >= 200 && this.status < 300 && this.status !== 206) {
              const key = keyOf(this.__m3u8Url, this.responseURL);
              if (key) {
                this.__m3u8Grabbed = true;
                if (relayOn || wanted.get(key) !== 'seg') gotBytes(key, r.slice(0));
              }
            }
          } catch {}
          return r;
        }
      });
    } catch {}
  }

  // ---------- Capture à l'entrée du lecteur (MediaSource) ----------
  // Quoi que fasse le site (partage entre spectateurs, adresses qui changent, worker…), la vidéo finit
  // toujours dans le lecteur via SourceBuffer.appendBuffer : on en garde une copie à cet endroit.
  const sourceBuffers = [];
  const MSP = window.MediaSource && MediaSource.prototype;
  const SBP = window.SourceBuffer && SourceBuffer.prototype;
  if (MSP && SBP && MSP.addSourceBuffer && SBP.appendBuffer) {
    const oAdd = MSP.addSourceBuffer;
    MSP.addSourceBuffer = function (mime) {
      const sb = oAdd.apply(this, arguments);
      try {
        sb.__m3u8Id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        sb.__m3u8Mime = String(mime);
        sourceBuffers.push(sb);
        if (sourceBuffers.length > 12) sourceBuffers.shift();
      } catch {}
      return sb;
    };
    if (SBP.changeType) {
      const oChange = SBP.changeType;
      SBP.changeType = function (mime) { try { this.__m3u8Mime = String(mime); } catch {} return oChange.apply(this, arguments); };
    }
    const oAppend = SBP.appendBuffer;
    const isInit = u8 => u8.length >= 8 && /^(ftyp|moov)$/.test(String.fromCharCode(u8[4], u8[5], u8[6], u8[7]));
    SBP.appendBuffer = function (data) {
      try {
        if (this.__m3u8Id && data) {
          const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          const init = isInit(u8);
          if (init || relayOn) {
            const copy = u8.slice().buffer;
            if (init) this.__m3u8Init = copy;
            if (relayOn) relayPost('mse', this.__m3u8Id, copy, this.__m3u8Mime);
          }
        }
      } catch {}
      return oAppend.apply(this, arguments);
    };
  }

  // ---------- Playlists construites en mémoire (blob:) ----------
  const oCOU = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    const u = oCOU.apply(this, arguments);
    try {
      if (obj instanceof Blob && obj.size > 0 && obj.size < MAX_SCAN && !/^(video|audio|image)\//i.test(obj.type)) {
        obj.slice(0, 32).text().then(h => {
          if (isPlaylist(h)) obj.text().then(t => report(u, 'blob', { body: t.slice(0, 300000) })).catch(() => {});
        }).catch(() => {});
      }
    } catch {}
    return u;
  };

  // ---------- <video>.src / <source>.src ----------
  for (const proto of [window.HTMLMediaElement && HTMLMediaElement.prototype, window.HTMLSourceElement && HTMLSourceElement.prototype]) {
    if (!proto) continue;
    const d = Object.getOwnPropertyDescriptor(proto, 'src');
    if (!d || !d.set) continue;
    try {
      Object.defineProperty(proto, 'src', {
        get: d.get, enumerable: d.enumerable, configurable: true,
        set(v) { try { if (URL_HINT.test(String(v))) report(String(v), 'video-src'); } catch {} return d.set.call(this, v); }
      });
    } catch {}
  }

  // ---------- Performance API (requêtes faites avant/à côté de nos hooks) ----------
  function checkEntries(list) { for (const e of list) if (URL_HINT.test(e.name)) report(e.name, 'perf'); }
  try { checkEntries(performance.getEntriesByType('resource')); } catch {}
  try { new PerformanceObserver(l => checkEntries(l.getEntries())).observe({ type: 'resource', buffered: true }); } catch {}

  // ---------- Scan du DOM ----------
  function scanMedia() {
    try {
      document.querySelectorAll('video,audio,source').forEach(el => {
        const s = el.currentSrc || el.src || el.getAttribute('src');
        if (s && URL_HINT.test(s)) report(s, 'video-src');
      });
    } catch {}
  }
  function fullScan() {
    scanMedia();
    try {
      const html = document.documentElement ? document.documentElement.outerHTML : '';
      if (html.length < 8e6) scanText(html, location.href, 'page');
    } catch {}
  }
  const pending = new Set(); let timer = null;
  function flush() {
    timer = null;
    for (const n of pending) { try { const h = n.outerHTML; if (h && h.length < 4e6) scanText(h, location.href, 'page'); } catch {} }
    pending.clear();
    scanMedia();
  }
  try {
    new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'attributes') {
          if (m.attributeName === 'class' || m.attributeName === 'style') continue;
          const v = m.target.getAttribute && m.target.getAttribute(m.attributeName);
          if (v && v.length < 20000 && /m3u8|aHR0c/i.test(v)) scanText(' "' + v + '" ', location.href, 'page');
        } else {
          for (const n of m.addedNodes) {
            if (n.nodeType === 1) pending.add(n);
            else if (n.nodeType === 3 && n.parentNode && n.parentNode.nodeType === 1) pending.add(n.parentNode);
          }
        }
      }
      if (pending.size && !timer) timer = setTimeout(flush, 800);
    }).observe(document, { childList: true, subtree: true, attributes: true });
  } catch {}

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fullScan, { once: true });
  else fullScan();
  window.addEventListener('load', () => setTimeout(fullScan, 1500), { once: true });
})();

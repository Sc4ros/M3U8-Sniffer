// M3U8 Sniffer - service worker
const PLAYLIST_CT = /mpegurl|vnd\.apple\.mpegurl/i;
const URL_HINT = /\.m3u8(?:$|[?#&;\/])|[?&](?:format|type|ext|fmt)=m3u8/i;
const KEEP_HEADERS = ['referer', 'origin', 'user-agent', 'cookie', 'authorization'];
const MAX_ITEMS_PER_TAB = 300;

// ---------- État persistant (le service worker peut être tué à tout moment) ----------
let state = {}; // tabId -> { items: { url: item } }
const ready = chrome.storage.session.get('state').then(r => { state = r.state || {}; }).catch(() => {});
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.session.set({ state }).catch(() => {}), 300);
}
function notify(tabId) {
  chrome.runtime.sendMessage({ type: 'updated', tabId }).catch(() => {});
}
// Badge : nombre de liens (violet), ou vert quand l'onglet est relayé vers le PC.
function updateBadge(tabId) {
  if (tabId < 0) return;
  const n = Object.keys(state[tabId]?.items || {}).length;
  const relayed = typeof relays !== 'undefined' && relays[tabId];
  chrome.action.setBadgeText({ tabId, text: relayed ? 'ON' : n ? String(n) : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: relayed ? '#16a34a' : '#7c3aed' }).catch(() => {});
}

// ---------- Mémoire des headers envoyés (Referer, Cookie, UA...) ----------
const reqHeaders = new Map();
function rememberHeaders(url, h) {
  reqHeaders.delete(url);
  reqHeaders.set(url, h);
  if (reqHeaders.size > 500) reqHeaders.delete(reqHeaders.keys().next().value);
}
const fromExtension = d => (d.initiator || '').startsWith('chrome-extension://');

// ---------- Parsing de playlist ----------
function parsePlaylist(text, base) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines[0] || !lines[0].startsWith('#EXTM3U')) return { valid: false };
  const info = { valid: true, type: 'media', variants: [], audio: [], subs: [], segments: 0, duration: 0, live: true, encryption: null, drm: false, fmp4: false, iframes: 0 };
  const resolve = u => { try { return new URL(u, base).href; } catch { return u; } };
  const attrs = s => {
    const o = {};
    s.replace(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g, (_, k, q, v) => { o[k] = q !== undefined ? q : v; return ''; });
    return o;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      info.type = 'master';
      const a = attrs(l.slice(18));
      let j = i + 1;
      while (j < lines.length && lines[j].startsWith('#')) j++;
      if (lines[j]) info.variants.push({ url: resolve(lines[j]), bandwidth: +a.BANDWIDTH || +a['AVERAGE-BANDWIDTH'] || 0, resolution: a.RESOLUTION || '', codecs: a.CODECS || '', fps: a['FRAME-RATE'] || '' });
      i = j;
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      info.type = 'master';
      const a = attrs(l.slice(13));
      const e = { name: a.NAME || a.LANGUAGE || '?', lang: a.LANGUAGE || '', url: a.URI ? resolve(a.URI) : null };
      if (a.TYPE === 'AUDIO') info.audio.push(e);
      else if (a.TYPE === 'SUBTITLES') info.subs.push(e);
    } else if (l.startsWith('#EXT-X-I-FRAME-STREAM-INF')) info.iframes++;
    else if (l.startsWith('#EXTINF:')) { info.segments++; info.duration += parseFloat(l.slice(8)) || 0; }
    else if (l.startsWith('#EXT-X-ENDLIST') || l.startsWith('#EXT-X-PLAYLIST-TYPE:VOD')) info.live = false;
    else if (l.startsWith('#EXT-X-MAP:')) info.fmp4 = true;
    else if (l.startsWith('#EXT-X-KEY:') || l.startsWith('#EXT-X-SESSION-KEY:')) {
      const a = attrs(l.slice(l.indexOf(':') + 1));
      if (a.METHOD && a.METHOD !== 'NONE') {
        info.encryption = a.METHOD;
        const kf = (a.KEYFORMAT || '').toLowerCase();
        if (a.METHOD !== 'AES-128' || (kf && kf !== 'identity') || /^skd:/i.test(a.URI || '')) info.drm = true;
        if (a.URI && !info.keyUrl) info.keyUrl = resolve(a.URI);
      }
    }
  }
  if (info.type === 'master') { info.live = null; info.variants.sort((a, b) => b.bandwidth - a.bandwidth); }
  return info;
}

async function readLimited(res, max) {
  if (!res.body) { const t = await res.text(); return t.length > max ? null : t; }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let out = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
    if (out.length > 64 && !/^\uFEFF?\s*#EXTM3U/.test(out)) { reader.cancel().catch(() => {}); return out; }
    if (out.length > max) { reader.cancel().catch(() => {}); return null; }
  }
  return out + dec.decode();
}

// Si on n'a pas le contenu (vu seulement sur le réseau), on va le lire nous-mêmes
function probe(tabId, url) {
  setTimeout(async () => {
    await ready;
    const it = state[tabId]?.items[url];
    if (!it || it.info) return;
    try {
      const r = await fetch(url, { credentials: 'include', cache: 'no-store' });
      if (it.status == null) it.status = r.status;
      if (!r.ok) it.probeError = 'HTTP ' + r.status + ' (protégé par Referer/token ? la commande inclut les headers)';
      else {
        const t = await readLimited(r, 3e6);
        if (t != null) {
          it.info = parsePlaylist(t, r.url || url);
          if (it.info.valid && t.length < 60000) it.body = t;
        }
      }
    } catch (e) { it.probeError = String(e && e.message || e); }
    save(); notify(tabId);
  }, 2000);
}

// ---------- Ajout d'un lien ----------
async function addItem(tabId, d) {
  await ready;
  if (!d.url || d.url.startsWith('chrome-extension:') || d.url.startsWith('data:')) return;
  const key = String(tabId);
  const tab = state[key] || (state[key] = { items: {} });
  let it = tab.items[d.url];
  const isNew = !it;
  if (isNew) {
    if (Object.keys(tab.items).length >= MAX_ITEMS_PER_TAB) return;
    it = tab.items[d.url] = { url: d.url, sources: [], time: Date.now(), headers: {} };
  }
  if (d.source && !it.sources.includes(d.source)) it.sources.push(d.source);
  const h = d.headers || reqHeaders.get(d.url);
  if (h) it.headers = { ...h, ...it.headers, ...(d.headers || {}) };
  if (d.frameUrl && !it.frameUrl) it.frameUrl = d.frameUrl;
  if (d.initiator && !it.initiator) it.initiator = d.initiator;
  if (d.contentType) it.contentType = d.contentType;
  if (d.status != null) it.status = d.status;
  if (d.body && (!it.info || !it.info.valid)) {
    it.info = parsePlaylist(d.body, d.url.startsWith('blob:') ? (it.frameUrl || d.url) : d.url);
    if (d.source === 'blob' || d.body.length < 60000) it.body = d.body.slice(0, 300000);
  }
  if (isNew) {
    updateBadge(tabId);
    if (!it.info && !d.url.startsWith('blob:')) probe(key, d.url);
  }
  save(); notify(tabId);
}

// ---------- Écoute réseau ----------
chrome.webRequest.onBeforeSendHeaders.addListener(d => {
  if (fromExtension(d) || d.type === 'image' || d.type === 'stylesheet' || d.type === 'font') return;
  const h = {};
  for (const x of d.requestHeaders || []) {
    const n = x.name.toLowerCase();
    if (KEEP_HEADERS.includes(n)) h[n] = x.value;
  }
  rememberHeaders(d.url, h);
  if (URL_HINT.test(d.url)) addItem(d.tabId, { url: d.url, source: 'network', headers: h, initiator: d.initiator, frameUrl: d.documentUrl || d.initiator });
}, { urls: ['<all_urls>'] }, ['requestHeaders', 'extraHeaders']);

chrome.webRequest.onHeadersReceived.addListener(d => {
  if (fromExtension(d)) return;
  const ct = (d.responseHeaders || []).find(h => h.name.toLowerCase() === 'content-type')?.value || '';
  const byCt = PLAYLIST_CT.test(ct);
  if (byCt || URL_HINT.test(d.url)) {
    addItem(d.tabId, { url: d.url, source: byCt ? 'network-ct' : 'network', status: d.statusCode, contentType: ct, initiator: d.initiator, frameUrl: d.documentUrl || d.initiator });
  }
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

// ---------- Relais vers le PC (programme relais-pc/relais.js) ----------
const RELAY = 'http://127.0.0.1:8787';
let relays = {}; // tabId -> { name }
const relayQueue = {};
const relaysReady = chrome.storage.session.get('relays').then(r => { relays = r.relays || {}; }).catch(() => {});
const saveRelays = () => chrome.storage.session.set({ relays }).catch(() => {});
const slugName = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chaine';

async function relayPush(name, path, body) {
  try {
    const r = await fetch(`${RELAY}/push/${encodeURIComponent(name)}/${path}`, { method: 'POST', body });
    return r.ok;
  } catch { return false; }
}
function b64ToBytes(b64) {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}
// Chaque onglet relayé envoie ses playlists et ses morceaux par ce canal (garde aussi le service worker éveillé).
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'relay') return;
  const tabId = port.sender && port.sender.tab && port.sender.tab.id;
  port.onMessage.addListener(async m => {
    await relaysReady;
    const r = relays[tabId];
    if (!r || !m || typeof m.url !== 'string') return;
    const q = '?u=' + encodeURIComponent(m.url);
    let job = null;
    if (m.kind === 'playlist' && typeof m.text === 'string') job = () => relayPush(r.name, 'playlist' + q, m.text);
    else if (m.kind === 'file' && typeof m.b64 === 'string') { const bytes = b64ToBytes(m.b64); job = () => relayPush(r.name, 'file' + q, bytes); }
    else if (m.kind === 'mse' && typeof m.b64 === 'string') { const bytes = b64ToBytes(m.b64); job = () => relayPush(r.name, 'mse' + q + '&m=' + encodeURIComponent(m.mime || ''), bytes); }
    // Envois dans l'ordre d'arrivée : le relais range les morceaux par numéro.
    if (job) relayQueue[tabId] = (relayQueue[tabId] || Promise.resolve()).then(job);
  });
});

// ---------- Messages ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'relayStart') {
    relaysReady.then(async () => {
      const name = slugName(msg.name);
      relays[msg.tabId] = { name };
      saveRelays();
      const ok = await relayPush(name, 'reset', '');
      chrome.tabs.sendMessage(msg.tabId, { type: 'relay', on: true }).catch(() => {});
      updateBadge(msg.tabId);
      sendResponse({ ok, name });
    });
    return true;
  }
  if (msg.type === 'relayStop') {
    relaysReady.then(() => {
      delete relays[msg.tabId];
      saveRelays();
      chrome.tabs.sendMessage(msg.tabId, { type: 'relay', on: false }).catch(() => {});
      updateBadge(msg.tabId);
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'relayList') {
    relaysReady.then(() => sendResponse(Object.entries(relays).map(([tabId, r]) => ({ tabId: Number(tabId), name: r.name }))));
    return true;
  }
  if (msg.type === 'relayGet') {
    relaysReady.then(() => sendResponse(relays[msg.tabId] || null));
    return true;
  }
  if (msg.type === 'relayState') {
    relaysReady.then(() => sendResponse({ on: !!(sender.tab && relays[sender.tab.id]) }));
    return true;
  }
  if (msg.type === 'found') {
    const tabId = sender.tab ? sender.tab.id : -1;
    addItem(tabId, { url: msg.url, source: msg.source, frameUrl: msg.frameUrl, body: msg.body, status: msg.status, initiator: msg.frameUrl ? safeOrigin(msg.frameUrl) : undefined });
    return;
  }
  if (msg.type === 'get') {
    ready.then(() => {
      const own = Object.values(state[msg.tabId]?.items || {});
      const origin = safeOrigin(msg.url);
      const orphans = Object.values(state['-1']?.items || {}).filter(i => origin && i.initiator === origin);
      sendResponse({ items: [...own, ...orphans] });
    });
    return true;
  }
  if (msg.type === 'clear') {
    ready.then(() => {
      delete state[msg.tabId];
      save(); updateBadge(msg.tabId);
      sendResponse({ ok: true });
    });
    return true;
  }
});
function safeOrigin(u) { try { return new URL(u).origin; } catch { return ''; } }

// ---------- Nettoyage par navigation ----------
chrome.webNavigation.onCommitted.addListener(async d => {
  if (d.frameId !== 0) return;
  await ready;
  const tab = state[d.tabId];
  if (tab) {
    for (const u of Object.keys(tab.items)) if (u !== d.url) delete tab.items[u];
    save();
  }
  updateBadge(d.tabId);
  notify(d.tabId);
});
chrome.tabs.onRemoved.addListener(async tabId => {
  await ready; delete state[tabId]; save();
  await relaysReady; if (relays[tabId]) { delete relays[tabId]; saveRelays(); }
});

// ---------- Injection dans les onglets déjà ouverts à l'installation ----------
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  for (const t of tabs) {
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] }).catch(() => {});
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['inject.js'], world: 'MAIN' }).catch(() => {});
  }
});

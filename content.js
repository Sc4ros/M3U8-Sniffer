// M3U8 Sniffer - pont entre la page (inject.js) et le service worker
(() => {
  if (window.__m3u8SnifferBridge) return;
  window.__m3u8SnifferBridge = true;

  // Liens détectés
  window.addEventListener('__m3u8_sniffer_evt__', e => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    if (!d || typeof d.url !== 'string') return;
    try {
      chrome.runtime.sendMessage({
        type: 'found',
        url: d.url,
        source: d.source,
        frameUrl: d.frameUrl,
        body: typeof d.body === 'string' ? d.body : undefined,
        status: d.status
      }).catch(() => {});
    } catch { /* extension rechargée : contexte invalide */ }
  });

  // ---------- Relais vers le PC ----------
  const setRelay = on => window.dispatchEvent(new CustomEvent('__m3u8_sniffer_ctl__', { detail: JSON.stringify({ relay: !!on }) }));
  let port = null;
  function getPort() {
    if (port) return port;
    try {
      port = chrome.runtime.connect({ name: 'relay' });
      port.onDisconnect.addListener(() => { port = null; });
    } catch { port = null; }
    return port;
  }
  function toB64(buf) {
    const u = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function sendRelay(msg) {
    for (let i = 0; i < 2; i++) {
      const p = getPort();
      if (!p) return;
      try { p.postMessage(msg); return; } catch { port = null; }
    }
  }
  window.addEventListener('message', e => {
    if (e.source !== window || !e.data || e.data.__m3u8relay !== true) return;
    const d = e.data;
    if (typeof d.url !== 'string') return;
    if (d.kind === 'playlist' && typeof d.data === 'string') sendRelay({ kind: 'playlist', url: d.url, text: d.data });
    else if (d.kind === 'file' && d.data instanceof ArrayBuffer) sendRelay({ kind: 'file', url: d.url, b64: toB64(d.data) });
    else if (d.kind === 'mse' && d.data instanceof ArrayBuffer) sendRelay({ kind: 'mse', url: d.url, mime: String(d.mime || ''), b64: toB64(d.data) });
  });
  try {
    chrome.runtime.onMessage.addListener(m => { if (m && m.type === 'relay') setRelay(m.on); });
    chrome.runtime.sendMessage({ type: 'relayState' }).then(r => { if (r && r.on) setRelay(true); }).catch(() => {});
  } catch {}
})();

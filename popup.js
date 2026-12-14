// M3U8 Sniffer - popup
const $ = s => document.querySelector(s);
const RELAY = 'http://127.0.0.1:8787';
let tab = null, items = [], settings = { shell: 'ps', cookies: false, lastTab: 'relay' };
let relayDraft = null, showInvalid = false;
const opened = new Set(); // cartes dont « Plus » est ouvert (gardé entre deux mises à jour)

const SRC_LABEL = {
  'network': 'réseau', 'network-ct': 'réseau (type de fichier)', 'fetch': 'fetch', 'fetch-sniff': 'fetch (contenu)',
  'fetch-json': 'réponse API', 'xhr': 'XHR', 'xhr-sniff': 'XHR (contenu)', 'xhr-json': 'réponse API',
  'blob': 'mémoire du lecteur', 'page': 'code de la page', 'video-src': 'balise vidéo', 'perf': 'performance'
};

// ---------- Utilitaires ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function btn(label, onClick, cls, title) {
  const b = el('button', cls, label);
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1600);
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = el('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  toast(msg || 'Copié !');
}
function download(name, text, type) {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const send = m => chrome.runtime.sendMessage(m).catch(() => null);
const fmtDur = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h} h ${String(m).padStart(2, '0')}` : m ? `${m} min ${String(x).padStart(2, '0')}` : `${x} s`; };
const fmtAgo = s => s == null ? '' : s < 60 ? `il y a ${s} s` : `il y a ${Math.round(s / 60)} min`;
const fmtBw = b => b >= 1e6 ? (b / 1e6).toFixed(1) + ' Mb/s' : Math.round(b / 1e3) + ' kb/s';
const slug = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chaine';
function baseName() {
  const t = (tab && tab.title || 'video').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return t || 'video';
}
function reloadTab(id) { chrome.tabs.reload(id != null ? id : tab.id); toast('Page rechargée : relance la vidéo si besoin'); }

// ---------- Onglets ----------
function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  settings.lastTab = name;
  chrome.storage.local.set({ lastTab: name });
  if (name === 'relay') renderRelay(true);
}

// ---------- Commandes (onglet Liens → Plus) ----------
function q(s) {
  s = String(s);
  return settings.shell === 'ps' ? "'" + s.replace(/'/g, "''") + "'" : "'" + s.replace(/'/g, "'\\''") + "'";
}
function crlfHeaders(lines) { // pour ffmpeg -headers (CRLF obligatoires entre headers)
  if (settings.shell === 'ps') return '"' + lines.map(l => l.replace(/[`"$]/g, m => '`' + m)).join('`r`n') + '`r`n"';
  return "$'" + lines.map(l => l.replace(/\\/g, '\\\\').replace(/'/g, "\\'")).join('\\r\\n') + "\\r\\n'";
}
function headersFor(it) {
  const h = it.headers || {};
  const out = [];
  let ref = h.referer || it.frameUrl || (tab && tab.url);
  if (ref && !/^(https?:)/i.test(ref)) ref = tab && tab.url;
  if (ref && /^https?:/i.test(ref)) out.push(['Referer', ref]);
  if (h.origin && h.origin !== 'null') out.push(['Origin', h.origin]);
  out.push(['User-Agent', h['user-agent'] || navigator.userAgent]);
  if (settings.cookies) {
    if (h.cookie) out.push(['Cookie', h.cookie]);
    if (h.authorization) out.push(['Authorization', h.authorization]);
  }
  return out;
}
function cmdYtdlp(url, H) {
  return ['yt-dlp', ...H.map(([k, v]) => '--add-header ' + q(k + ':' + v)), '-o', q(baseName() + '.%(ext)s'), q(url)].join(' ');
}
function cmdFfmpeg(url, H, local) {
  const ua = H.find(x => x[0] === 'User-Agent'), ref = H.find(x => x[0] === 'Referer');
  const rest = H.filter(x => x[0] !== 'User-Agent' && x[0] !== 'Referer');
  const p = ['ffmpeg'];
  if (local) p.push('-protocol_whitelist', 'file,http,https,tcp,tls,crypto');
  if (ua) p.push('-user_agent', q(ua[1]));
  if (ref) p.push('-referer', q(ref[1]));
  if (rest.length) p.push('-headers', crlfHeaders(rest.map(([k, v]) => k + ': ' + v)));
  p.push('-allowed_extensions', 'ALL', '-i', q(url), '-c', 'copy', q(baseName() + '.mp4'));
  return p.join(' ');
}
function cmdNm3u8(url, H) {
  return ['N_m3u8DL-RE', q(url), ...H.map(([k, v]) => '-H ' + q(k + ': ' + v)), '--save-name', q(baseName())].join(' ');
}
// Réécrit les URI relatives en absolues pour qu'un .m3u8 sauvegardé fonctionne en local
function absolutize(text, base) {
  const r = u => { try { return new URL(u, base).href; } catch { return u; } };
  return text.split(/\r?\n/).map(l => {
    const t = l.trim();
    if (!t) return l;
    if (t.startsWith('#')) return l.replace(/URI="([^"]+)"/g, (_, u) => 'URI="' + r(u) + '"');
    return r(t);
  }).join('\n');
}
async function savePlaylist(it) {
  let text = it.body;
  const base = it.url.startsWith('blob:') ? (it.frameUrl || tab.url) : it.url;
  if (!text) {
    try {
      const res = await fetch(it.url, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) return toast('Échec : le site répond ' + res.status);
      text = await res.text();
    } catch { return toast('Impossible de lire ce lien'); }
  }
  download(baseName() + '.m3u8', absolutize(text, base), 'application/vnd.apple.mpegurl');
}

// ================= Onglet RELAIS =================
async function relayInfo() {
  try {
    const r = await fetch(RELAY + '/info', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
// État d'une chaîne relayée : ok / warn (rien encore) / bad (plus rien)
function chState(ch) {
  if (!ch || !ch.segments) return { cls: 'warn', title: 'En attente de la vidéo', pill: 'En attente' };
  if (ch.age > 30) return { cls: 'bad', title: `Plus rien ne passe depuis ${fmtDur(ch.age)}`, pill: 'Coupé' };
  return { cls: 'ok', title: 'Ça marche', pill: 'Relais actif' };
}
function linkOf(info, name) {
  return `http://${(info.ips || [])[0] || 'IP-DU-PC'}:${info.port}/live/${name}.m3u8`;
}
function setPill(cls, text) {
  const p = $('#pill');
  p.className = 'pill ' + (cls || '') + (text ? '' : ' hidden');
  p.textContent = text ? '● ' + text : '';
}
function hero(cls, title, sub) {
  const h = el('div', 'hero');
  const txt = el('div');
  txt.append(el('div', 'hero-title', title));
  if (sub) txt.append(el('div', 'hero-sub', sub));
  h.append(el('span', 'dot ' + cls), txt);
  return h;
}
function steps(list) {
  const ol = el('ol', 'steps');
  for (const s of list) {
    const li = el('li');
    // **gras** dans le texte
    s.split(/\*\*/).forEach((part, i) => li.append(i % 2 ? el('b', null, part) : document.createTextNode(part)));
    ol.append(li);
  }
  return ol;
}

let relayBusy = false;
async function renderRelay(force) {
  if (!tab || relayBusy) return;
  if (!force && document.activeElement && document.activeElement.id === 'relayName') return; // ne pas gêner la saisie
  relayBusy = true;
  try {
    const [info, st, all] = await Promise.all([relayInfo(), send({ type: 'relayGet', tabId: tab.id }), send({ type: 'relayList' })]);
    const pane = $('#tab-relay');
    const frag = document.createDocumentFragment();
    const name = st && st.name;

    if (!info) {
      setPill(name ? 'bad' : '', name ? 'Relais éteint' : '');
      const c = el('div', 'card');
      c.append(hero('off', 'Le programme relais est éteint', 'Il doit tourner sur ce PC pour envoyer la vidéo à Stream Relay.'),
        steps(['Ouvre le dossier de l\'extension, puis **relais-pc**.', 'Double-clique sur **Lancer le relais.bat**.', 'Laisse la fenêtre noire ouverte. Cette page se met à jour toute seule.']));
      frag.append(c);
    } else if (!name) {
      setPill('', '');
      frag.append(startCard());
    } else {
      const ch = (info.channels || []).find(c => c.name === name);
      const s = chState(ch);
      setPill(s.cls, s.pill);
      frag.append(activeCard(info, name, ch, s));
    }

    const others = (all || []).filter(r => r.tabId !== tab.id);
    if (info && others.length) frag.append(othersCard(info, others));
    if (info) frag.append(btn('Page d\'état du relais ↗', () => chrome.tabs.create({ url: RELAY + '/' }), 'ghost footer-link'));

    pane.textContent = '';
    pane.append(frag);
    const input = $('#relayName');
    if (input && force && !relayDraft) input.select();
  } finally { relayBusy = false; }
}

function startCard() {
  const c = el('div', 'card');
  const video = items.some(i => i.info && i.info.valid);
  c.append(hero('off', 'Envoyer cette vidéo à Stream Relay', 'Ton PC lit la vidéo et la renvoie sur ton réseau.'));
  c.append(el('div', 'hint ' + (video ? 'ok' : 'warn'), video ? '✓ Vidéo détectée sur cette page.' : 'Aucune vidéo détectée pour l\'instant : lance la lecture dans cette page.'));

  const label = el('label', 'field', 'Nom de la chaîne');
  const input = el('input');
  input.id = 'relayName';
  input.value = relayDraft != null ? relayDraft : slug(tab.title);
  input.placeholder = 'ex : bein-sports-1';
  input.addEventListener('input', () => { relayDraft = input.value; });
  label.append(input);
  const start = async () => {
    const r = await send({ type: 'relayStart', tabId: tab.id, name: slug(input.value) });
    relayDraft = null;
    input.blur();
    toast(r && r.ok ? 'Relais démarré' : 'Le programme relais ne répond pas');
    renderRelay(true);
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') start(); });
  c.append(label, el('div', 'muted small', 'Garde toujours le même nom pour une chaîne : son lien ne changera pas.'));
  const go = btn('▶  Démarrer le relais', start, 'primary big');
  go.style.marginTop = '10px';
  c.append(go);
  c.append(steps(['La vidéo doit **tourner dans cet onglet**.', 'Pour ne pas l\'entendre : clic droit sur l\'onglet → **Couper le son du site**.', 'Ne mets pas la vidéo en pause et ne ferme pas l\'onglet.']));
  return c;
}

function activeCard(info, name, ch, s) {
  const c = el('div', 'card');
  let sub;
  if (s.cls === 'ok') sub = `${ch.seconds ? fmtDur(ch.seconds) + ' de vidéo relayée · ' : ''}dernier morceau ${fmtAgo(ch.age)}`;
  else if (s.cls === 'warn') sub = 'Lance la lecture de la vidéo dans cet onglet.';
  else sub = 'La vidéo est peut-être en pause, figée ou l\'onglet a changé de page.';
  c.append(hero(s.cls, s.title, sub));

  if (s.cls !== 'ok') {
    c.append(el('div', 'hint ' + s.cls, s.cls === 'warn'
      ? 'Si rien n\'arrive après avoir lancé la vidéo, recharge la page puis relance la lecture.'
      : 'Va sur l\'onglet et vérifie que la vidéo tourne. Sinon, recharge la page et relance la lecture.'));
  }

  const box = el('div', 'linkbox');
  const link = linkOf(info, name);
  box.append(el('label', null, `Lien de « ${name} » à coller dans Stream Relay`), el('div', 'link', link));
  const copyBtn = btn('📋  Copier le lien', () => copy(link, 'Lien copié : colle-le dans Stream Relay'), 'primary big');
  copyBtn.style.marginTop = '8px';
  box.append(copyBtn, el('div', 'muted small', 'Dans Stream Relay, ajoute-le comme un lien M3U. Tu ne le fais qu\'une fois.'));
  c.append(box);

  const row = el('div', 'row');
  row.style.marginTop = '12px';
  row.append(btn('↻ Recharger la page', () => reloadTab(), 'secondary grow'),
    btn('■ Arrêter', async () => { await send({ type: 'relayStop', tabId: tab.id }); toast('Relais arrêté'); renderRelay(true); }, 'danger'));
  c.append(row);
  return c;
}

function othersCard(info, others) {
  const c = el('div', 'card others');
  c.append(el('h3', null, 'Autres chaînes relayées'));
  for (const r of others) {
    const ch = (info.channels || []).find(x => x.name === r.name);
    const s = chState(ch);
    const row = el('div', 'orow');
    const nm = el('span', 'oname', r.name);
    nm.title = s.title;
    row.append(el('span', 'dot ' + s.cls), nm,
      btn('Copier', () => copy(linkOf(info, r.name), 'Lien copié'), 'ghost'),
      btn('Voir', async () => {
        try {
          const t = await chrome.tabs.update(r.tabId, { active: true });
          if (t) chrome.windows.update(t.windowId, { focused: true });
        } catch { toast('Onglet introuvable'); }
      }, 'ghost'));
    c.append(row);
  }
  return c;
}

// ================= Onglet LIENS =================
function friendly(it) {
  const i = it.info;
  if (it.url.startsWith('blob:')) return { cls: 'ok', title: 'Playlist créée par le lecteur', sub: 'À enregistrer en fichier .m3u8' };
  if (i && i.valid && i.type === 'master') {
    const best = i.variants[0];
    return { cls: 'ok', title: 'Vidéo · plusieurs qualités', sub: `${i.variants.length} qualité(s)${best && best.resolution ? ' · jusqu\'à ' + best.resolution.split('x')[1] + 'p' : ''}` };
  }
  if (i && i.valid) return { cls: 'ok', title: i.live ? 'Vidéo en direct' : 'Vidéo', sub: i.live ? 'Direct' : (i.duration ? 'Durée ' + fmtDur(i.duration) : `${i.segments} morceaux`) };
  if (i && i.valid === false) return { cls: 'off', title: 'Pas une vidéo', sub: 'Lien trouvé dans la page' };
  if (it.status >= 400) return { cls: 'bad', title: 'Lien refusé', sub: `Le site répond ${it.status}` };
  return { cls: 'warn', title: 'Lien vidéo', sub: it.probeError ? 'Pas pu être vérifié (protégé ?)' : 'Vérification…' };
}
function score(it) {
  if (it.info && it.info.valid) return it.info.type === 'master' ? 0 : 1;
  if (it.info && it.info.valid === false) return 9;
  if (it.sources.some(s => s.startsWith('network') || s.startsWith('fetch') || s.startsWith('xhr') || s === 'blob')) return 2;
  return 3;
}

function render() {
  const list = $('#list');
  list.textContent = '';
  const valid = items.filter(i => !(i.info && i.info.valid === false));
  const invalid = items.length - valid.length;
  const cnt = $('#count');
  cnt.textContent = valid.length;
  cnt.classList.toggle('hidden', !valid.length);
  $('#linksSummary').textContent = valid.length ? `${valid.length} lien${valid.length > 1 ? 's' : ''} vidéo` : '';

  if (!valid.length && (!invalid || !showInvalid)) {
    const e = el('div', 'empty');
    e.append(el('div', 'big', '🎬'), el('b', null, 'Aucune vidéo trouvée sur cette page'),
      el('div', null, 'Lance la lecture : la liste se remplit toute seule.'),
      el('div', 'small', 'Page ouverte avant l\'installation de l\'extension ? Recharge-la.'));
    const r = btn('↻ Recharger la page', () => reloadTab(), 'secondary');
    r.style.marginTop = '12px';
    e.append(r);
    list.append(e);
  }

  const masterVariants = new Set();
  for (const it of items) if (it.info && it.info.variants) it.info.variants.forEach(v => masterVariants.add(v.url));
  const shown = (showInvalid ? items : valid).slice().sort((a, b) => score(a) - score(b) || a.time - b.time);
  for (const it of shown) list.append(itemCard(it, masterVariants));

  if (invalid) list.append(btn(showInvalid ? 'Masquer les liens qui ne sont pas des vidéos' : `Afficher ${invalid} lien${invalid > 1 ? 's' : ''} qui ne ${invalid > 1 ? 'sont' : 'est'} pas des vidéos`,
    () => { showInvalid = !showInvalid; render(); }, 'ghost showmore'));
}

function itemCard(it, masterVariants) {
  const info = it.info;
  const isBlob = it.url.startsWith('blob:');
  const f = friendly(it);
  const card = el('div', 'item');
  const head = el('div', 'head');
  const txt = el('div');
  txt.style.flex = '1';
  txt.style.minWidth = '0';
  txt.append(el('div', 'title', f.title));
  const subs = [f.sub];
  if (masterVariants.has(it.url)) subs.push('une des qualités');
  txt.append(el('div', 'sub', subs.filter(Boolean).join(' · ')));
  const url = el('div', 'url', it.url);
  url.title = 'Cliquer pour tout afficher';
  url.addEventListener('click', () => url.classList.toggle('open'));
  txt.append(url);
  head.append(el('span', 'dot ' + f.cls), txt);
  card.append(head);

  if (info && info.drm) card.append(el('div', 'hint bad', '🔒 Protégée par DRM : cette vidéo ne pourra pas être lue ailleurs.'));

  const H = headersFor(it);
  const actions = el('div', 'actions');
  if (isBlob) actions.append(btn('⬇ Enregistrer le .m3u8', () => savePlaylist(it), 'primary'));
  else actions.append(btn('📋 Copier le lien', () => copy(it.url, 'Lien copié'), 'primary'), btn('⬇ .m3u8', () => savePlaylist(it), 'secondary', 'Enregistre la playlist (liens complets)'));
  const key = it.url;
  const more = btn(opened.has(key) ? 'Moins ▴' : 'Plus ▾', () => {
    if (opened.has(key)) opened.delete(key); else opened.add(key);
    render();
  }, 'ghost');
  actions.append(more);
  card.append(actions);

  if (opened.has(key)) card.append(advanced(it, H, isBlob));
  return card;
}

function advanced(it, H, isBlob) {
  const info = it.info;
  const adv = el('div', 'adv');
  const a = el('div', 'actions');
  if (isBlob) a.append(btn('ffmpeg (fichier local)', () => copy(cmdFfmpeg(baseName() + '.m3u8', H, true), 'Commande ffmpeg copiée'), 'secondary', 'À lancer dans le dossier du .m3u8 enregistré'));
  else a.append(
    btn('yt-dlp', () => copy(cmdYtdlp(it.url, H), 'Commande yt-dlp copiée'), 'secondary'),
    btn('ffmpeg', () => copy(cmdFfmpeg(it.url, H), 'Commande ffmpeg copiée'), 'secondary'),
    btn('N_m3u8DL-RE', () => copy(cmdNm3u8(it.url, H), 'Commande copiée'), 'secondary'),
    btn('Headers', () => copy(H.map(([k, v]) => k + ': ' + v).join('\n'), 'Headers copiés'), 'secondary', 'Referer, Origin, User-Agent…'));
  adv.append(a);

  if (info && info.valid && info.type === 'master') {
    for (const v of info.variants) {
      const row = el('div', 'vrow');
      const lbl = [v.resolution ? v.resolution.split('x')[1] + 'p' : '?', v.bandwidth ? fmtBw(v.bandwidth) : '', v.fps ? Math.round(v.fps) + ' i/s' : ''].filter(Boolean).join(' · ');
      row.append(el('span', 'lbl', lbl), btn('Copier', () => copy(v.url, 'Lien de la qualité copié'), 'ghost'), btn('ffmpeg', () => copy(cmdFfmpeg(v.url, H), 'Commande ffmpeg copiée'), 'ghost'));
      adv.append(row);
    }
    for (const [list, kind] of [[info.audio, 'Son'], [info.subs, 'Sous-titres']]) {
      for (const x of list || []) {
        if (!x.url) continue;
        const row = el('div', 'vrow');
        row.append(el('span', 'lbl', `${kind} : ${x.name}${x.lang ? ' (' + x.lang + ')' : ''}`), btn('Copier', () => copy(x.url), 'ghost'));
        adv.append(row);
      }
    }
  }
  const meta = [];
  if (info && info.encryption && !info.drm) meta.push(`Chiffrée en ${info.encryption} (les outils la déchiffrent seuls)`);
  if (info && info.fmp4) meta.push('format MP4 fragmenté');
  meta.push('Trouvé via : ' + it.sources.map(s => SRC_LABEL[s] || s).join(', '));
  if (settings.cookies && !(it.headers && (it.headers.cookie || it.headers.authorization)) && !isBlob) meta.push('Aucun cookie capturé pour ce lien');
  for (const m of meta) adv.append(el('div', 'meta', m));
  return adv;
}

function exportText() {
  return items.map(it => {
    const H = headersFor(it);
    const out = ['# ' + it.url, 'Sources : ' + it.sources.map(s => SRC_LABEL[s] || s).join(', ')];
    if (it.info && it.info.valid) out.push('Type : ' + it.info.type + (it.info.encryption ? ' | chiffrement ' + it.info.encryption : ''));
    out.push('Headers :', ...H.map(([k, v]) => '  ' + k + ': ' + v));
    if (!it.url.startsWith('blob:')) out.push('yt-dlp : ' + cmdYtdlp(it.url, H), 'ffmpeg : ' + cmdFfmpeg(it.url, H), 'N_m3u8DL-RE : ' + cmdNm3u8(it.url, H));
    if (it.info && it.info.variants) for (const v of it.info.variants) out.push('  [' + (v.resolution || '?') + ' ' + (v.bandwidth ? fmtBw(v.bandwidth) : '') + '] ' + v.url);
    return out.join('\n');
  }).join('\n\n');
}

// ---------- Données ----------
async function load() {
  const r = await send({ type: 'get', tabId: tab.id, url: tab.url });
  items = (r && r.items) || [];
  render();
}
let reloadTimer = null;
chrome.runtime.onMessage.addListener(m => {
  if (m && m.type === 'updated' && tab && [String(tab.id), '-1'].includes(String(m.tabId))) {
    clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 250);
  }
});

(async function init() {
  Object.assign(settings, await chrome.storage.local.get(['shell', 'cookies', 'lastTab']));
  $('#version').textContent = 'M3U8 Sniffer ' + chrome.runtime.getManifest().version;
  $('#shell').value = settings.shell;
  $('#cookies').checked = !!settings.cookies;
  $('#shell').addEventListener('change', e => { settings.shell = e.target.value; chrome.storage.local.set({ shell: settings.shell }); });
  $('#cookies').addEventListener('change', e => { settings.cookies = e.target.checked; chrome.storage.local.set({ cookies: settings.cookies }); render(); });
  $('#openStatus').addEventListener('click', () => chrome.tabs.create({ url: RELAY + '/' }));
  $('#copyAll').addEventListener('click', () => {
    const urls = items.filter(i => !i.url.startsWith('blob:') && !(i.info && i.info.valid === false)).map(i => i.url);
    if (!urls.length) return toast('Rien à copier');
    copy(urls.join('\n'), urls.length + ' lien(s) copié(s)');
  });
  $('#export').addEventListener('click', () => { if (!items.length) return toast('Rien à exporter'); download(baseName() + ' - liens video.txt', exportText()); });
  $('#clear').addEventListener('click', async () => { await send({ type: 'clear', tabId: tab.id }); items = []; render(); });
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));

  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  await load();
  showTab(['relay', 'links', 'settings'].includes(settings.lastTab) ? settings.lastTab : 'relay');
  setInterval(() => { if (settings.lastTab === 'relay') renderRelay(false); }, 2000);
})();

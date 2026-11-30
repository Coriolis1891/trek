/* Sentiers à Pied — découvrir des tracés faits par d'autres :
 *  - 🚩 sentiers balisés connus : itinéraires OpenStreetMap (GR, GR de Pays, PR, parcours de trail…) ;
 *  - 👥 communauté : parcours publiés depuis l'application (fichier community/parcours.json du dépôt GitHub,
 *       alimenté par les « issues » et une GitHub Action, voir scripts/community-add.mjs) ;
 *  - 🛰️ traces GPS publiques déposées sur OpenStreetMap par des coureurs et randonneurs.
 * Un tracé choisi s'ouvre comme un parcours : difficulté, durée, guidage, GPX, enregistrement.
 * S'appuie sur les variables et fonctions globales de app.js, extras.js et rides.js.
 */
'use strict';

const REPO = 'Coriolis1891/trek';
const COMMUNITY_URLS = [`https://raw.githubusercontent.com/${REPO}/main/community/parcours.json`, 'community/parcours.json'];
const OSM_API = 'https://api.openstreetmap.org/api/0.6';
const ALTI_IGN = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';
const ALTI_WORLD = 'https://api.open-meteo.com/v1/elevation';

const discLayer = L.layerGroup().addTo(map);
const disc = { src: 'known', act: 'all', len: 'all', items: [], community: null, searched: {} };
const ACT_COLOR = { course: '#e0662b', rando: '#1d6b52', trek: '#7b4bb7', other: '#6c757d', unknown: '#8a63d2' };

/* ------------------------------------------------------------------ */
/* Calque « sentiers balisés » (Waymarked Trails)                      */
/* ------------------------------------------------------------------ */
const wmtLayer = L.tileLayer('https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png', {
  maxZoom: 18, opacity: 0.85, attribution: 'Sentiers balisés © <a href="https://hiking.waymarkedtrails.org">Waymarked Trails</a> (OpenStreetMap)',
});
if (typeof layersCtl !== 'undefined') layersCtl.addOverlay(wmtLayer, 'Sentiers balisés (GR, PR…)');
function setWmt(on) {
  if (on && !map.hasLayer(wmtLayer)) wmtLayer.addTo(map);
  if (!on && map.hasLayer(wmtLayer)) map.removeLayer(wmtLayer);
  $('#wmtOverlay').checked = on; store.set('wmt', on);
}
$('#wmtOverlay').addEventListener('change', (e) => setWmt(e.target.checked));
map.on('overlayadd overlayremove', (e) => { if (e.layer === wmtLayer) { $('#wmtOverlay').checked = e.type === 'overlayadd'; store.set('wmt', e.type === 'overlayadd'); } });
if (store.get('wmt', false)) setWmt(true);

/* ------------------------------------------------------------------ */
/* Tracé compact (polyligne encodée : latitude, longitude, altitude)   */
/* ------------------------------------------------------------------ */
function encodeLine(coords) {
  const enc = (v) => {
    let x = v < 0 ? ~(v << 1) : v << 1, s = '';
    while (x >= 0x20) { s += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>>= 5; }
    return s + String.fromCharCode(x + 63);
  };
  let out = '', prev = [0, 0, 0];
  for (const c of coords) {
    const cur = [Math.round(c[1] * 1e5), Math.round(c[0] * 1e5), c[2] == null ? prev[2] : Math.round(c[2])];
    out += enc(cur[0] - prev[0]) + enc(cur[1] - prev[1]) + enc(cur[2] - prev[2]);
    prev = cur;
  }
  return out;
}
/** Polyligne encodée -> [[lon, lat, alt|null]]. */
function decodeLine(str, withEle = true) {
  const out = [], v = [0, 0, 0];
  let i = 0;
  while (i < str.length) {
    for (let k = 0; k < 3; k++) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      v[k] += res & 1 ? ~(res >> 1) : res >> 1;
    }
    out.push([v[1] / 1e5, v[0] / 1e5, withEle ? v[2] : null]);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Altitudes : IGN (France, précis) puis Open-Meteo (monde)            */
/* ------------------------------------------------------------------ */
async function fetchElevations(pts, signal) {
  const ele = new Array(pts.length).fill(null);
  const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, k) => arr.slice(k * n, k * n + n));
  for (const part of chunks(pts.map((p, i) => [p, i]), 100)) {
    try {
      const url = `${ALTI_IGN}?lon=${part.map(([p]) => p.lng.toFixed(5)).join('|')}&lat=${part.map(([p]) => p.lat.toFixed(5)).join('|')}&resource=ign_rge_alti_wld&zonly=true`;
      const j = await (await fetchT(url, { signal }, 12000)).json();
      (j.elevations || []).forEach((z, k) => { if (z > -1000) ele[part[k][1]] = z; });
    } catch (e) { if (signal?.aborted) throw e; }
  }
  const missing = pts.map((p, i) => [p, i]).filter(([, i]) => ele[i] == null);
  for (const part of chunks(missing, 100)) {
    try {
      const url = `${ALTI_WORLD}?latitude=${part.map(([p]) => p.lat.toFixed(5)).join(',')}&longitude=${part.map(([p]) => p.lng.toFixed(5)).join(',')}`;
      const j = await (await fetchT(url, { signal }, 12000)).json();
      (j.elevation || []).forEach((z, k) => { if (Number.isFinite(z)) ele[part[k][1]] = z; });
    } catch (e) { if (signal?.aborted) throw e; }
  }
  return ele;
}

/** Transforme une trace [[lon, lat, alt?]] en parcours complet (altitudes ajoutées si absentes, dénivelé, pentes). */
async function buildTrackRoute(coords, signal) {
  let c = coords.map((p) => [+(+p[0]).toFixed(6), +(+p[1]).toFixed(6), p[2] == null ? null : Math.round(p[2])]);
  if (c.length > 4000) c = simplifyTrack(c, 3);
  const cum = [0];
  for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + hav(cll(c[i - 1]), cll(c[i])));
  if (c.filter((p) => p[2] != null).length < c.length * 0.5) {
    busy(true, 'Calcul du profil altimétrique…');
    const total = cum[cum.length - 1], n = Math.min(300, Math.max(2, Math.round(total / 40)));
    const idx = [];
    for (let k = 0, j = 0; k < n; k++) { const d = total * k / (n - 1); while (j < c.length - 1 && cum[j] < d) j++; idx.push(j); }
    const ele = await fetchElevations(idx.map((i) => cll(c[i])), signal);
    const known = idx.map((i, k) => [cum[i], ele[k]]).filter((x) => x[1] != null);
    if (known.length >= 2) {
      let k = 0;
      c = c.map((p, i) => {
        while (k < known.length - 2 && known[k + 1][0] < cum[i]) k++;
        const [d0, z0] = known[k], [d1, z1] = known[k + 1], t = d1 > d0 ? Math.min(1, Math.max(0, (cum[i] - d0) / (d1 - d0))) : 0;
        return [p[0], p[1], Math.round(z0 + (z1 - z0) * t)];
      });
    }
  }
  const r = trackToRoute(c, 0);
  let up = 0, ref = null;
  for (const p of c) { if (p[2] == null) continue; if (ref == null || p[2] < ref) ref = p[2]; else if (p[2] - ref > 4) { up += p[2] - ref; ref = p[2]; } }
  r.ascend = Math.round(up);
  Object.assign(r, slopeStats(r.coords, r.cum));
  return r;
}

/** Ouvre une trace comme parcours courant (même chemin qu'un import GPX). */
function openTrack({ route, name, badge, note, activity, loop }) {
  if (nav.on) stopNav();
  const c = route.coords;
  route.title = name;
  const isLoop = loop ?? hav(cll(c[0]), cll(c[c.length - 1])) < 300;
  if (activity && ACTIVITIES[activity] && activity !== settings.activity) { settings.activity = activity; applySettingsToUI(); }
  setMode(isLoop ? 'loop' : 'ab');
  state.start = { lat: c[0][1], lng: c[0][0], label: `${name} (départ)` };
  state.end = isLoop ? null : { lat: c[c.length - 1][1], lng: c[c.length - 1][0], label: `${name} (arrivée)` };
  state.vias = [];
  state.route = route; if (!tmp.set('route', route)) tmp.set('route', null);
  renderPoints(); saveSession(); showTab('route'); showRoute(route, true);
  if (badge) $('#resPrio').textContent = badge;
  $('#routeNote').textContent = note || '';
  $('#tab-route').scrollTop = 0;
}

/* ------------------------------------------------------------------ */
/* Interface de l'onglet                                               */
/* ------------------------------------------------------------------ */
const segBtns = (sel, key, after) => document.querySelectorAll(sel + ' button').forEach((b) => b.addEventListener('click', () => {
  disc[key] = b.dataset.src || b.dataset.f;
  document.querySelectorAll(sel + ' button').forEach((x) => x.classList.toggle('active', x === b));
  after?.();
}));
segBtns('#discSeg', 'src', () => { discLayer.clearLayers(); disc.items = disc.searched[disc.src] || []; renderDisc(); discHint(); if (disc.src === 'community') searchDiscover(); });
segBtns('#discAct', 'act', () => renderDisc());
segBtns('#discLen', 'len', () => renderDisc());
$('#btnDiscover').addEventListener('click', () => searchDiscover());
$('#pseudo').value = store.get('pseudo', '');
$('#pseudo').addEventListener('change', (e) => store.set('pseudo', e.target.value.trim().slice(0, 30)));
document.querySelector('.tabs button[data-tab=discover]').addEventListener('click', () => { discHint(); if (disc.src === 'community' && !disc.community) searchDiscover(); });

function discHint() {
  const txt = {
    known: 'Itinéraires balisés d’OpenStreetMap (GR, GR de Pays, PR, sentiers de trail, parcours sportifs) dans la zone visible.',
    community: 'Parcours publiés par les utilisateurs de l’application, dans la zone visible (ou les plus proches).',
    gps: 'Traces GPS publiques déposées sur OpenStreetMap par d’autres coureurs et randonneurs (zoomez sur un secteur). Les traces trop rapides (vélo, voiture) sont écartées.',
  }[disc.src];
  if (!disc.items.length) $('#discInfo').textContent = txt;
}

const LEN_F = { all: [0, 1e9], s: [0, 10], m: [10, 25], l: [25, 1e9] };
const NET_FR = { iwn: 'International', nwn: 'GR · national', rwn: 'GR de Pays · régional', lwn: 'PR · local' };
const COLOR_FR = { red: 'rouge', white: 'blanc', yellow: 'jaune', blue: 'bleu', green: 'vert', orange: 'orange', black: 'noir', purple: 'violet', brown: 'marron', gray: 'gris', grey: 'gris' };
const cssColor = (c) => (/^(red|white|yellow|blue|green|orange|black|purple|brown|gray|grey)$/.test(c) ? { red: '#d22', yellow: '#f2c200', green: '#2a9d4b', blue: '#2563c9', orange: '#f08a00' }[c] || c : null);
/** Petit dessin du balisage (osmc:symbol « couleur:fond:motif ») */
function osmcBadge(t) {
  const [, bgRaw = '', fgRaw = ''] = (t['osmc:symbol'] || '').split(':');
  const bg = cssColor(bgRaw.split('_')[0]), [fgC, shape = 'bar'] = fgRaw.split('_'), fg = cssColor(fgC);
  if (!bg && !fg) { const col = cssColor((t.colour || '').toLowerCase()); return col ? `<span class="osmc" style="background:${col}"></span>` : ''; }
  return `<span class="osmc" style="background:${bg || '#fff'}" title="Balisage ${[COLOR_FR[fgC], COLOR_FR[bgRaw.split('_')[0]] && 'sur ' + COLOR_FR[bgRaw.split('_')[0]]].filter(Boolean).join(' ')}">${fg ? `<i class="${/dot|circle/.test(shape) ? 'dot' : 'bar'}" style="background:${fg}"></i>` : ''}</span>`;
}
const itemKm = (it) => it.km || it.estKm || 0;

function renderDisc() {
  const ul = $('#discList');
  const list = disc.items.filter((it) => {
    const [a, b] = LEN_F[disc.len], km = itemKm(it);
    const actOk = disc.act === 'all' || it.acts?.includes(disc.act);
    return actOk && (!km || (km >= a && km < b));
  });
  ul.innerHTML = list.length ? '' : (disc.items.length ? '<li class="empty">Aucun tracé ne correspond à ces filtres.</li>' : '');
  discLayer.clearLayers();
  list.slice(0, 120).forEach((it) => {
    const li = document.createElement('li');
    const df = it.route || it.up != null ? difficulty({ length: itemKm(it) * 1000, ascend: it.up || 0 }, it.activity || settings.activity) : null;
    li.innerHTML = `<span class="disc-ico">${it.emoji}</span><span class="grow"><b>${it.badge || ''}${esc(it.name)}</b><small>${esc(it.sub)}</small></span>${df ? `<span class="lvl ${df.cls}" title="${df.name}"></span>` : ''}`;
    li.querySelector('.grow').addEventListener('click', () => openItem(it));
    ul.append(li);
    if (it.coords) { // aperçu sur la carte (communauté, traces GPS)
      const line = L.polyline(it.coords.map((c) => [c[1], c[0]]), { color: ACT_COLOR[it.activity] || ACT_COLOR.unknown, weight: it.src === 'gps' ? 3 : 4, opacity: 0.75 }).addTo(discLayer);
      line.bindTooltip(esc(it.name), { sticky: true });
      line.on('click', (e) => { L.DomEvent.stop(e); openItem(it); });
      if (it.src === 'community') L.marker([it.coords[0][1], it.coords[0][0]], { icon: pin(it.emoji, 'disc') }).addTo(discLayer).on('click', () => openItem(it));
    }
  });
}

async function openItem(it) {
  const signal = startOp('Chargement du tracé…');
  try {
    let route = it.route, note = it.note;
    if (it.src === 'known') {
      const res = await loadRelation(it, signal);
      if (signal.aborted) return;
      route = await buildTrackRoute(res.coords, signal);
      note = `Sentier balisé OpenStreetMap${it.tags.ref ? ` (${it.tags.ref})` : ''}. ${res.partial ? 'Seule la partie autour de la zone visible est chargée (itinéraire très long). ' : ''}${res.gaps ? `Tracé reconstitué : ${res.gaps} petite(s) coupure(s) comblée(s). ` : ''}${res.pieces > 1 ? 'Le plus long tronçon continu est affiché. ' : ''}Le guidage suit le tracé ; suivez aussi le balisage sur le terrain.`;
    } else if (!route) {
      route = await buildTrackRoute(it.coords, signal);
    }
    if (signal.aborted) return;
    it.route = route;
    openTrack({ route, name: it.name, badge: it.badgeTxt, note, activity: it.src !== 'known' ? it.activity : null, loop: it.loop });
  } catch (e) {
    if (signal.aborted) return;
    console.error(e);
    toast(e.message && !/HTTP|fetch|network|délai/i.test(e.message) ? e.message : 'Tracé indisponible pour le moment. Réessayez dans une minute.', 5000);
  } finally { endOp(signal); }
}

async function searchDiscover() {
  if (disc.src !== 'community' && map.getZoom() < (disc.src === 'gps' ? 12 : 9)) {
    toast(disc.src === 'gps' ? 'Zoomez sur un secteur (quelques km) pour les traces GPS' : 'Zoomez sur une région pour chercher les sentiers balisés');
    return;
  }
  const signal = startOp({ known: 'Recherche des sentiers balisés…', community: 'Chargement des parcours de la communauté…', gps: 'Recherche des traces GPS…' }[disc.src]);
  try {
    const src = disc.src;
    const items = await { known: searchKnown, community: searchCommunity, gps: searchGps }[src](signal);
    if (signal.aborted || disc.src !== src) return;
    disc.items = items; disc.searched[src] = items;
    renderDisc();
    const shown = $('#discList').querySelectorAll('li:not(.empty)').length;
    $('#discInfo').textContent = items.info || (items.length ? `${items.length} tracé(s) trouvé(s)${shown < items.length ? ` (${shown} avec ces filtres)` : ''}. Touchez-en un pour l’ouvrir : difficulté, durée, guidage, GPX.` : {
      known: 'Aucun sentier balisé trouvé dans cette zone. Déplacez ou dézoomez la carte.',
      community: 'Pas encore de parcours publié. Soyez le premier : ouvrez un parcours puis « 👥 Publier » !',
      gps: 'Aucune trace GPS publique exploitable ici. Essayez un autre secteur.',
    }[src]);
    if (src === 'known' && items.length && !map.hasLayer(wmtLayer)) setWmt(true);
    if (!isDesktop() && items.length) { setSnap('half'); setTimeout(() => $('#discInfo').scrollIntoView({ block: 'start', behavior: 'smooth' }), 320); }
  } catch (e) {
    if (signal.aborted) return;
    console.warn(e);
    $('#discInfo').textContent = disc.src === 'community' ? 'Parcours de la communauté injoignables (connexion ?). Réessayez.' : 'Service momentanément saturé. Réessayez dans une minute.';
  } finally { endOp(signal); }
}

/* ------------------------------------------------------------------ */
/* 🚩 Sentiers balisés (relations OpenStreetMap)                       */
/* ------------------------------------------------------------------ */
const bboxStr = (b) => [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((v) => v.toFixed(5)).join(',');
async function searchKnown(signal) {
  const b = map.getBounds(), center = map.getCenter();
  const q = `[out:json][timeout:25];rel["type"="route"]["route"~"^(hiking|foot|walking|running|fitness_trail|nordic_walking)$"](${bboxStr(b)});out tags bb 400;`;
  const j = await overpass(q, signal);
  return j.elements.filter((el) => el.tags && el.bounds).map((el) => {
    const t = el.tags, bd = el.bounds;
    const diag = hav({ lat: bd.minlat, lng: bd.minlon }, { lat: bd.maxlat, lng: bd.maxlon });
    const km = parseFloat(String(t.distance || '').replace(',', '.')) || 0;
    const estKm = km || Math.round(diag * (t.roundtrip === 'yes' ? 2.6 : 1.5) / 1000);
    const run = /running|fitness_trail/.test(t.route);
    const acts = run ? ['course'] : ['rando', 'course'];
    if (/iwn|nwn/.test(t.network || '') || estKm > 40 || /^GR/i.test(t.ref || '')) acts.push('trek');
    const inView = { lat: Math.min(Math.max(center.lat, bd.minlat), bd.maxlat), lng: Math.min(Math.max(center.lng, bd.minlon), bd.maxlon) };
    const name = t['name:fr'] || t.name || t.ref || 'Sentier sans nom';
    return {
      src: 'known', osmId: el.id, tags: t, bounds: bd, diag, name, km, estKm, acts,
      emoji: run ? (t.route === 'fitness_trail' ? '💪' : '🏃') : t.route === 'nordic_walking' ? '🚶' : '🥾',
      badge: osmcBadge(t), badgeTxt: `🚩 ${t.ref || NET_FR[t.network] || 'Sentier balisé'}`,
      sub: [t.ref && t.ref !== name ? t.ref : '', NET_FR[t.network], km ? `${String(km).replace('.', ',')} km` : `≈ ${estKm} km`, t.roundtrip === 'yes' ? '↻ boucle' : '', t.from && t.to ? `${t.from} → ${t.to}` : ''].filter(Boolean).join(' · '),
      dist: hav(center, inView),
    };
  }).sort((a, b) => a.dist - b.dist || a.diag - b.diag);
}

/** Géométrie d'un itinéraire balisé : ways dans l'ordre de la relation (et de ses sous-relations), mis bout à bout. */
async function loadRelation(it, signal) {
  const q = `[out:json][timeout:60];rel(${it.osmId});out geom;rel(r);out geom;rel(r);out geom;`;
  const j = await hedged(OVERPASS, (url, sig) => fetchT(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: sig }, 60000)
    .then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status); const x = await r.json(); if (!Array.isArray(x.elements) || !x.elements.length) throw new Error('réponse vide'); return x; }),
  { stagger: 9000, total: 70000, signal });
  const rels = new Map(j.elements.filter((e) => e.type === 'relation').map((e) => [e.id, e]));
  const SIDE = /^(alternative|alternate|excursion|approach|connection|link|variant|detour)$/;
  const collect = (strict) => {
    const segs = [];
    const visit = (rel, depth, seen) => {
      for (const m of rel?.members || []) {
        if (strict && SIDE.test(m.role || '')) continue;
        if (m.type === 'way' && m.geometry?.length > 1) segs.push(m.geometry.filter(Boolean).map((g) => [g.lon, g.lat, null]));
        else if (m.type === 'relation' && depth < 3 && rels.has(m.ref) && !seen.has(m.ref)) visit(rels.get(m.ref), depth + 1, new Set([...seen, m.ref]));
      }
    };
    visit(rels.get(it.osmId), 0, new Set([it.osmId]));
    return segs;
  };
  let segs = collect(true);
  if (!segs.length) segs = collect(false);
  if (!segs.length) throw new Error('Ce sentier n’a pas de tracé exploitable dans OpenStreetMap.');
  // Très long itinéraire (GR) : on ne garde que la partie autour de la zone visible
  let partial = false;
  if (it.diag > 150000) {
    const view = map.getBounds().pad(0.5);
    const near = segs.filter((s) => s.some((p) => view.contains([p[1], p[0]])));
    if (near.length) { partial = near.length < segs.length; segs = near; }
  }
  return { ...chainWays(segs), partial };
}

/** Met bout à bout des segments (retournés si besoin) ; comble les petites coupures, sépare les grandes. */
function chainWays(segs) {
  const d = (a, b) => hav(cll(a), cll(b));
  const pieces = [];
  let cur = null, nWays = 0, gaps = 0;
  for (const s0 of segs) {
    const s = s0.slice();
    if (!cur) { cur = s; nWays = 1; continue; }
    const end = cur[cur.length - 1], start = cur[0];
    const opts = [[d(end, s[0]), false, false], [d(end, s[s.length - 1]), false, true]];
    if (nWays === 1) opts.push([d(start, s[0]), true, false], [d(start, s[s.length - 1]), true, true]);
    const [gap, flipCur, flipS] = opts.reduce((a, b) => (b[0] < a[0] ? b : a));
    if (gap > 1500) { pieces.push(cur); cur = s; nWays = 1; continue; }
    if (flipCur) cur.reverse();
    if (flipS) s.reverse();
    if (gap > 40) gaps++;
    cur.push(...(gap < 2 ? s.slice(1) : s)); nWays++;
  }
  if (cur) pieces.push(cur);
  const len = (p) => p.reduce((acc, q, i) => (i ? acc + d(p[i - 1], q) : 0), 0);
  const best = pieces.reduce((a, b) => (len(b) > len(a) ? b : a));
  return { coords: best, pieces: pieces.length, gaps };
}

/* ------------------------------------------------------------------ */
/* 👥 Parcours de la communauté                                        */
/* ------------------------------------------------------------------ */
async function loadCommunity(signal) {
  let lastErr;
  for (const url of COMMUNITY_URLS) {
    try {
      const r = await fetchT(url, { signal, cache: 'no-cache' }, 10000);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!Array.isArray(j.parcours)) throw new Error('format');
      store.set('communityCache', j);
      return j;
    } catch (e) { if (signal?.aborted) throw e; lastErr = e; }
  }
  const cached = store.get('communityCache', null);
  if (cached) return cached;
  throw lastErr;
}
async function searchCommunity(signal) {
  disc.community = await loadCommunity(signal);
  const b = map.getBounds(), center = map.getCenter();
  const all = disc.community.parcours.filter((p) => p && p.line && ACTIVITIES[p.activity]).map((p) => {
    const coords = decodeLine(p.line, p.ele !== 0);
    const A = ACTIVITIES[p.activity];
    const near = Math.min(...coords.filter((_, i) => i % 10 === 0).map((c) => hav(center, cll(c))));
    return {
      src: 'community', id: p.id, name: p.name, activity: p.activity, acts: [p.activity], coords, km: p.km, up: p.up, loop: !!p.loop,
      emoji: A.emoji, badgeTxt: `👥 ${p.author || 'Communauté'}`,
      sub: [`par ${p.author || 'anonyme'}`, `${String(p.km).replace('.', ',')} km`, `${p.up} m D+`, p.loop ? '↻ boucle' : '', p.date ? new Date(p.date).toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' }) : ''].filter(Boolean).join(' · '),
      note: `${A.emoji} Parcours publié par ${p.author || 'un membre de la communauté'}${p.date ? ` le ${new Date(p.date).toLocaleDateString('fr-FR')}` : ''}.${p.desc ? ' « ' + p.desc + ' »' : ''} Le guidage suit le tracé.${p.issue ? ` Un souci avec ce tracé ? github.com/${REPO}/issues/${p.issue}` : ''}`,
      inView: coords.some((c) => b.contains([c[1], c[0]])), dist: near,
    };
  }).sort((a, b2) => a.dist - b2.dist);
  const inView = all.filter((x) => x.inView);
  const out = inView.length ? inView : all.slice(0, 30);
  if (!inView.length && all.length) out.info = `Aucun parcours publié dans cette zone : voici les ${out.length} plus proches (${all.length} au total). Touchez-en un pour l’ouvrir.`;
  return out;
}

/* ------------------------------------------------------------------ */
/* 🛰️ Traces GPS publiques (OpenStreetMap)                            */
/* ------------------------------------------------------------------ */
async function searchGps(signal) {
  const b = map.getBounds(), c = map.getCenter();
  // L'API limite la zone à 0,25 degré carré
  let dLat = (b.getNorth() - b.getSouth()) / 2, dLng = (b.getEast() - b.getWest()) / 2;
  const k = Math.min(1, Math.sqrt(0.24 / (4 * dLat * dLng)));
  dLat *= k; dLng *= k;
  const box = [c.lng - dLng, c.lat - dLat, c.lng + dLng, c.lat + dLat].map((v) => v.toFixed(5)).join(',');
  const tracks = [];
  for (let page = 0; page < 3; page++) {
    busy(true, `Recherche des traces GPS… (page ${page + 1})`);
    const r = await fetchT(`${OSM_API}/trackpoints?bbox=${box}&page=${page}`, { signal }, 25000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const doc = new DOMParser().parseFromString(await r.text(), 'application/xml');
    let n = 0;
    for (const trk of doc.getElementsByTagName('trk')) {
      const meta = { name: trk.getElementsByTagName('name')[0]?.textContent?.trim(), url: trk.getElementsByTagName('url')[0]?.textContent?.trim() };
      for (const seg of trk.getElementsByTagName('trkseg')) {
        const pts = [...seg.getElementsByTagName('trkpt')].map((p) => {
          const tm = p.getElementsByTagName('time')[0]?.textContent;
          return [+p.getAttribute('lon'), +p.getAttribute('lat'), null, tm ? Date.parse(tm) : null];
        });
        n += pts.length;
        tracks.push(...splitTrack(pts).map((piece) => ({ ...meta, pts: piece })));
      }
    }
    if (n < 5000) break;
  }
  let fast = 0;
  const items = tracks.map((t, i) => {
    const coords = t.pts.map((p) => [p[0], p[1], null]);
    let len = 0, moving = 0;
    for (let j = 1; j < t.pts.length; j++) {
      const dd = hav(cll(t.pts[j - 1]), cll(t.pts[j])); len += dd;
      const dt = (t.pts[j][3] - t.pts[j - 1][3]) / 1000;
      if (dt > 0 && dt < 120) moving += dt;
    }
    const kmh = moving > 60 ? len / 1000 / (moving / 3600) : null;
    const activity = kmh == null ? 'unknown' : kmh < 7.2 ? 'rando' : kmh < 16.5 ? 'course' : 'other';
    if (activity === 'other') { fast++; return null; }
    const acts = activity === 'unknown' ? [] : activity === 'rando' ? ['rando', 'trek'] : ['course'];
    const user = /\/user\/([^/]+)\//.exec(t.url || '')?.[1];
    const name = t.name ? t.name.replace(/\.gpx$/i, '') : `Trace anonyme ${i + 1}`;
    return {
      src: 'gps', name, activity, acts, coords, km: Math.round(len / 100) / 10,
      emoji: activity === 'course' ? '🏃' : activity === 'rando' ? '🥾' : '🛰️', badgeTxt: '🛰️ Trace GPS publique',
      sub: [user ? `par ${decodeURIComponent(user)}` : 'auteur anonyme', fmtKm(len), kmh ? `${activity === 'course' ? fmtPace(kmh) : kmh.toFixed(1).replace('.', ',') + ' km/h'}` : 'sans horaires'].join(' · '),
      note: `Trace GPS publique d’OpenStreetMap${user ? ` (${decodeURIComponent(user)})` : ''}, limitée à la zone recherchée. Vérifiez qu’elle suit bien des chemins ouverts au public.`,
      len,
    };
  }).filter(Boolean).sort((a, b2) => b2.len - a.len).slice(0, 80);
  if (fast) items.info = `${items.length} trace(s) à pied trouvée(s) (${fast} trace(s) de vélo ou de voiture écartée(s)). Touchez-en une pour l’ouvrir.`;
  return items;
}
/** Coupe une trace aux sauts (points anonymes non ordonnés, coupures) et garde les morceaux utiles. */
function splitTrack(pts) {
  const out = [];
  let cur = [];
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (cur.length && hav(cll(cur[cur.length - 1]), cll(p)) > 120) { out.push(cur); cur = []; }
    cur.push(p);
  }
  out.push(cur);
  return out.filter((s) => s.length >= 20 && hav(cll(s[0]), cll(s[s.length - 1])) + s.length * 5 > 600);
}

/* ------------------------------------------------------------------ */
/* Publier un parcours pour la communauté (via une « issue » GitHub)  */
/* ------------------------------------------------------------------ */
const pubDialog = $('#publishDialog'), pubForm = $('#publishForm');
$('#btnPublish').addEventListener('click', () => {
  const r = state.route;
  if (!r) return;
  if (r.length < 500) { toast('Parcours trop court pour être publié'); return; }
  pubForm.name.value = r.title || routeName();
  pubForm.activity.value = settings.activity;
  pubForm.desc.value = '';
  pubForm.author.value = store.get('pseudo', '');
  const isLoop = hav(cll(r.coords[0]), cll(r.coords[r.coords.length - 1])) < 300;
  $('#publishInfo').textContent = `${fmtKm(r.length)} · ${r.ascend} m D+ · ${isLoop ? '↻ boucle' : '→ aller simple'}`;
  pubDialog.showModal();
});
pubDialog.addEventListener('close', async () => {
  if (pubDialog.returnValue !== 'send' || !state.route) return;
  const r = state.route;
  const name = pubForm.name.value.trim().slice(0, 80) || routeName();
  const author = pubForm.author.value.trim().slice(0, 30);
  if (author) { store.set('pseudo', author); $('#pseudo').value = author; }
  const activity = pubForm.activity.value, desc = pubForm.desc.value.trim().slice(0, 400);
  const isLoop = hav(cll(r.coords[0]), cll(r.coords[r.coords.length - 1])) < 300;
  const hasEle = r.coords.filter((c) => c[2] != null).length > r.coords.length / 2;
  const A = ACTIVITIES[activity];
  let url, code;
  // Tracé simplifié jusqu'à tenir dans l'adresse de la page GitHub (≈ 8 000 caractères)
  for (const tol of [2, 4, 7, 12, 20, 35, 60, 100]) {
    const c = simplifyTrack(r.coords, tol);
    if (c.length > 900) continue;
    code = 'trek1:' + await packShare({ v: 1, n: name, a: activity, d: desc, au: author, k: isLoop ? 1 : 0, e: hasEle ? 1 : 0, l: encodeLine(c) });
    const body = `Nouveau parcours proposé depuis l'application **Sentiers à Pied**.\n\n**${name}** — ${A.emoji} ${A.label} · ${fmtKm(r.length)} · ${r.ascend} m D+${isLoop ? ' · boucle' : ''}\n\n${desc}\n\n<!-- Ne modifiez pas le bloc ci-dessous : il contient le tracé. -->\n\`\`\`parcours\n${code}\n\`\`\`\n`;
    url = `https://github.com/${REPO}/issues/new?labels=parcours&title=${encodeURIComponent('Parcours : ' + name)}&body=${encodeURIComponent(body)}`;
    if (url.length < 7800) break;
    url = null;
  }
  if (!url) { toast('Tracé trop complexe pour être publié'); return; }
  try { await navigator.clipboard?.writeText(code); } catch { /* facultatif */ }
  const w = window.open(url, '_blank', 'noopener');
  if (!w && !NATIVE) location.href = url;
  toast('Page GitHub ouverte : appuyez sur « Submit new issue » pour envoyer votre parcours.', 7000);
});

/* ------------------------------------------------------------------ */
/* Démarrage                                                           */
/* ------------------------------------------------------------------ */
discHint();

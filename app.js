/* Sentiers à Pied — course à pied, randonnée et trek sur les sentiers, avec difficulté et durée.
 * Services utilisés (gratuits, sans clé) :
 *  - BRouter (brouter.de)        : calcul d'itinéraire (profil « pied » personnalisé)
 *  - Photon (photon.komoot.io)   : recherche d'adresses
 *  - Overpass API                : points d'intérêt OpenStreetMap
 *  - Tuiles IGN / OSM / OpenTopoMap
 */
'use strict';

const BROUTER = 'https://brouter.de/brouter';
const PHOTON = 'https://photon.komoot.io';
const GEOPF = 'https://data.geopf.fr/geocodage'; // Géoplateforme IGN (France) : rapide et fiable
const WIKI = 'https://fr.wikipedia.org/w/api.php';
// Plusieurs serveurs Overpass : souvent saturés, on les essaie en cascade
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

/** fetch avec délai maximum (et annulation optionnelle). */
function fetchT(url, opts = {}, ms = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), ms);
  const outer = opts.signal;
  if (outer) { if (outer.aborted) ctrl.abort(); else outer.addEventListener('abort', () => ctrl.abort(), { once: true }); }
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}
const isCancel = (e) => e?.name === 'AbortError' && currentOp?.signal.aborted;

/**
 * Requête « en cascade » : lance le 1er serveur, puis le suivant si le précédent échoue
 * ou n'a pas répondu après `stagger` ms. Le premier qui répond gagne, les autres sont annulés.
 */
function hedged(urls, makeReq, { stagger = 6000, total = 40000, signal } = {}) {
  return new Promise((resolve, reject) => {
    let next = 0, failed = 0, done = false, staggerT, lastErr;
    const ctrls = [];
    const finish = (v, e) => {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(staggerT); ctrls.forEach((c) => c.abort());
      e ? reject(e) : resolve(v);
    };
    const timer = setTimeout(() => finish(null, lastErr || new Error('délai dépassé')), total);
    signal?.addEventListener('abort', () => finish(null, new DOMException('annulé', 'AbortError')), { once: true });
    const launch = () => {
      if (done || next >= urls.length) return;
      const c = new AbortController(); ctrls.push(c);
      makeReq(urls[next++], c.signal).then((v) => finish(v), (e) => {
        lastErr = e; failed++;
        if (failed >= urls.length) finish(null, e); else launch();
      });
      clearTimeout(staggerT); staggerT = setTimeout(launch, stagger);
    };
    launch();
  });
}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
/* Mémoire de la session en cours : effacée quand on ferme l'application,
   mais conservée si le téléphone recharge la page en arrière-plan (pendant une sortie). */
const tmp = {
  get(k, d) { try { const v = sessionStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

/* ------------------------------------------------------------------ */
/* Catégories                                                          */
/* ------------------------------------------------------------------ */
const MY_CATS = {
  fav: ['⭐', 'Coup de cœur'], view: ['🔭', 'Point de vue'], nature: ['🌲', 'Nature'], summit: ['⛰️', 'Sommet / col'],
  heritage: ['🏰', 'Patrimoine'], pause: ['🧺', 'Pause / pique-nique'], water: ['🚰', 'Eau potable'],
  shelter: ['🛖', 'Refuge / abri'], camp: ['⛺', 'Bivouac / camping'], parking: ['🅿️', 'Parking'],
  food: ['☕', 'Café / resto'], photo: ['📷', 'Photo'], warn: ['⚠️', 'Attention'], other: ['📍', 'Autre'],
};

const SUGG_CATS = {
  shared: { emoji: '👥', label: 'Partagé', hidden: true, q: [], m: () => false },
  water: { emoji: '🚰', label: 'Eau potable & sources', on: true,
    q: ['node["amenity"~"^(drinking_water|water_point)$"]', 'node["natural"="spring"]["drinking_water"!="no"]', 'node["man_made"="water_tap"]["drinking_water"!="no"]', 'node["amenity"="fountain"]["drinking_water"="yes"]'],
    m: (t) => /drinking_water|water_point/.test(t.amenity || '') || t.natural === 'spring' || t.man_made === 'water_tap' || (t.amenity === 'fountain' && t.drinking_water === 'yes') },
  shelter: { emoji: '🛖', label: 'Refuges & abris', on: true,
    q: ['nwr["tourism"~"^(alpine_hut|wilderness_hut)$"]', 'nwr["amenity"="shelter"]["shelter_type"!~"^(public_transport|bicycle_parking|field_shelter)$"]'],
    m: (t) => /alpine_hut|wilderness_hut/.test(t.tourism || '') || t.amenity === 'shelter' },
  sleep: { emoji: '⛺', label: 'Camping & gîtes', on: false,
    q: ['nwr["tourism"~"^(camp_site|guest_house|hostel|chalet)$"]', 'nwr["tourism"="camp_pitch"]', 'nwr["leisure"="firepit"]'],
    m: (t) => /camp_site|camp_pitch|guest_house|hostel|chalet/.test(t.tourism || '') || t.leisure === 'firepit' },
  wiki: { emoji: '📖', label: 'Lieux Wikipédia', on: true, wiki: true, q: [], m: () => false },
  view: { emoji: '🔭', label: 'Points de vue', on: true, q: ['node["tourism"="viewpoint"]'], m: (t) => t.tourism === 'viewpoint' },
  nature: { emoji: '⛰️', label: 'Sommets, cols & nature', on: true,
    q: ['node["natural"~"^(peak|saddle|waterfall|cave_entrance|rock|tree|arch)$"]["name"]', 'node["mountain_pass"="yes"]["name"]', 'nwr["waterway"="waterfall"]', 'nwr["natural"="water"]["water"="lake"]["name"]', 'nwr["leisure"="nature_reserve"]["name"]'],
    m: (t) => !!(t.natural || t.waterway === 'waterfall' || t.leisure === 'nature_reserve' || t.mountain_pass) },
  heritage: { emoji: '🏰', label: 'Patrimoine', on: true,
    q: ['nwr["historic"~"^(castle|ruins|monument|archaeological_site|manor|fort|tower|city_gate|monastery|church|chapel|mill|bridge|aqueduct|wayside_cross|wayside_shrine)$"]["name"]', 'nwr["tourism"~"^(attraction|museum|artwork)$"]["name"]'],
    m: (t) => !!(t.historic || /attraction|museum|artwork/.test(t.tourism || '')) },
  picnic: { emoji: '🧺', label: 'Pique-nique', on: true, q: ['nwr["tourism"="picnic_site"]', 'node["leisure"="picnic_table"]'],
    m: (t) => t.tourism === 'picnic_site' || t.leisure === 'picnic_table' },
  toilets: { emoji: '🚻', label: 'Toilettes', on: false, q: ['node["amenity"="toilets"]'], m: (t) => t.amenity === 'toilets' },
  food: { emoji: '☕', label: 'Cafés & restos', on: false, q: ['nwr["amenity"~"^(cafe|restaurant|pub|bar|ice_cream)$"]'],
    m: (t) => /cafe|restaurant|pub|bar|ice_cream/.test(t.amenity || '') },
  shop: { emoji: '🛒', label: 'Ravitaillement', on: false, q: ['nwr["shop"~"^(supermarket|convenience|bakery|outdoor|sports)$"]'],
    m: (t) => /supermarket|convenience|bakery|outdoor|sports/.test(t.shop || '') },
  transport: { emoji: '🚌', label: 'Gares & bus', on: false, q: ['node["railway"~"^(station|halt)$"]', 'node["highway"="bus_stop"]["name"]'],
    m: (t) => /station|halt/.test(t.railway || '') || t.highway === 'bus_stop' },
  health: { emoji: '🩺', label: 'Pharmacie & secours', on: false, q: ['nwr["amenity"~"^(pharmacy|doctors|hospital)$"]', 'node["emergency"~"^(defibrillator|phone)$"]'],
    m: (t) => /pharmacy|doctors|hospital/.test(t.amenity || '') || /defibrillator|phone/.test(t.emergency || '') },
};

const KIND_FR = {
  viewpoint: 'Point de vue', peak: 'Sommet', saddle: 'Col', waterfall: 'Cascade', cave_entrance: 'Grotte', spring: 'Source', rock: 'Rocher', tree: 'Arbre remarquable', arch: 'Arche naturelle',
  water: 'Lac', nature_reserve: 'Réserve naturelle', castle: 'Château', ruins: 'Ruines', monument: 'Monument', archaeological_site: 'Site archéologique', manor: 'Manoir',
  fort: 'Fort', tower: 'Tour', city_gate: 'Porte de ville', monastery: 'Abbaye / monastère', church: 'Église', chapel: 'Chapelle', mill: 'Moulin',
  bridge: 'Pont historique', aqueduct: 'Aqueduc', wayside_cross: 'Croix', wayside_shrine: 'Oratoire', attraction: 'Attraction', museum: 'Musée', artwork: "Œuvre d'art", picnic_site: 'Aire de pique-nique',
  picnic_table: 'Table de pique-nique', drinking_water: 'Eau potable', water_point: "Point d'eau", water_tap: "Robinet d'eau", fountain: 'Fontaine',
  alpine_hut: 'Refuge gardé', wilderness_hut: 'Refuge non gardé / cabane', shelter: 'Abri', camp_site: 'Camping', camp_pitch: 'Emplacement de bivouac', firepit: 'Foyer',
  guest_house: "Chambre d'hôtes", hostel: 'Gîte d’étape / auberge', chalet: 'Gîte', toilets: 'Toilettes',
  cafe: 'Café', restaurant: 'Restaurant', pub: 'Pub', bar: 'Bar', ice_cream: 'Glacier', supermarket: 'Supermarché', convenience: 'Épicerie', bakery: 'Boulangerie',
  outdoor: 'Magasin de montagne', sports: 'Magasin de sport', station: 'Gare', halt: 'Halte ferroviaire', bus_stop: 'Arrêt de bus',
  pharmacy: 'Pharmacie', doctors: 'Médecin', hospital: 'Hôpital', defibrillator: 'Défibrillateur', phone: "Téléphone d'urgence",
};

/* Réglages :
   - ACTIVITIES : course à pied, randonnée ou trek (sac chargé, plusieurs jours) ;
   - LEVELS     : niveau (sentiers de montagne acceptés, échelle SAC) ;
   - RHYTHMS    : rythme, qui fixe les vitesses de l'activité ;
   - AVOID      : à quel point on évite les routes. */
const AVOID = { 1: 'Faible', 2: 'Moyen', 3: 'Fort' };
const LEVELS = {
  1: { label: '🌱 Débutant', short: 'débutant', sac: 2, hint: 'Sentiers faciles et bien tracés (T1–T2), pentes modérées.' },
  2: { label: '🥾 Confirmé', short: 'confirmé', sac: 3, hint: 'Accepte les sentiers de montagne exigeants (jusqu’à T3, pied sûr).' },
  3: { label: '🏔️ Expert', short: 'expert', sac: 5, hint: 'Autorise les itinéraires alpins (T4–T5) : expérience de la montagne indispensable.' },
};
/* Vitesses : flat = km/h sur le plat (bon chemin) ; up / down = mètres de dénivelé par heure (randonnée et trek, norme DIN 33466) ;
   pour la course, on raisonne en « km-effort » (1 km = 100 m de montée). */
const ACTIVITIES = {
  course: { label: 'Course à pied', short: 'course', emoji: '🏃', verb: 'de course', model: 'effort',
    rhythms: { cool: { flat: 8.5, label: 'Footing' }, normal: { flat: 10, label: 'Endurance' }, fast: { flat: 12, label: 'Rapide' } } },
  rando: { label: 'Randonnée', short: 'rando', emoji: '🥾', verb: 'de marche', model: 'din',
    rhythms: { cool: { flat: 3.5, up: 250, down: 400, label: 'Tranquille' }, normal: { flat: 4, up: 300, down: 500, label: 'Normal' }, fast: { flat: 5, up: 400, down: 650, label: 'Rapide' } } },
  trek: { label: 'Trek', short: 'trek', emoji: '🎒', verb: 'de marche', model: 'din',
    rhythms: { cool: { flat: 3, up: 200, down: 350, label: 'Tranquille' }, normal: { flat: 3.5, up: 250, down: 450, label: 'Normal' }, fast: { flat: 4.2, up: 320, down: 550, label: 'Rapide' } } },
};
const RHYTHM_EMOJI = { cool: '🐢', normal: '🚶', fast: '⚡' };
const fmtPace = (kmh) => { const s = Math.round(3600 / kmh); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} /km`; };
const rhythmOf = (a = settings.activity, p = settings.pace) => { const A = ACTIVITIES[a] || ACTIVITIES.rando; return A.rhythms[p] || A.rhythms.normal; };
function rhythmHint(a = settings.activity, p = settings.pace) {
  const R = rhythmOf(a, p);
  if (a === 'course') return `${R.label} : ≈ ${fmtPace(R.flat)} sur le plat (${String(R.flat).replace('.', ',')} km/h), 100 m de montée comptent comme 1 km.`;
  return `${R.label} : ≈ ${String(R.flat).replace('.', ',')} km/h sur le plat, ${R.up} m de montée et ${R.down} m de descente par heure${a === 'trek' ? ' (sac chargé)' : ''}.`;
}
const avoidHint = { 1: 'Évite surtout les grands axes.', 2: 'Évite aussi les routes secondaires et le bruit.', 3: 'Évite toutes les routes autant que possible, même les petites.' };
const prioLabel = () => `${ACTIVITIES[settings.activity].emoji} ${ACTIVITIES[settings.activity].label} · ${LEVELS[settings.level].short} · ${rhythmOf().label.toLowerCase()}`;
/** Vitesse moyenne « globale » (terrain un peu vallonné), pour l'heure d'arrivée et les boucles en durée. */
const paceSpeed = (pace = settings.pace, activity = settings.activity) => rhythmOf(activity, pace).flat * (activity === 'course' ? 0.88 : 0.85);

/**
 * Durée estimée : temps en mouvement (plat + montées + descentes + passages techniques) et pauses conseillées.
 * `opt` : { pace, activity } (par défaut : réglages actuels) — ou une chaîne (ancien format : allure seule).
 */
function rideTime(r, opt = {}) {
  if (typeof opt === 'string') opt = { pace: opt };
  const activity = ACTIVITIES[opt.activity] ? opt.activity : settings.activity, A = ACTIVITIES[activity];
  const R = rhythmOf(activity, opt.pace || settings.pace);
  const km = (r.length || 0) / 1000, techKm = Math.min(r.tech || 0, r.length || 0) / 1000;
  const up = r.ascend || 0, down = r.descend ?? up;
  let h;
  if (A.model === 'effort') {
    // Course : km-effort = km + D+/100 (+ un peu pour les descentes raides et les passages techniques)
    h = (km + up / 100 + down / 400 + techKm * 0.8) / R.flat;
  } else {
    // Randonnée / trek (DIN 33466) : max(horizontal, vertical) + moitié du plus petit
    const th = km / R.flat + techKm / R.flat * 0.6, tv = up / R.up + down / R.down;
    h = Math.max(th, tv) + Math.min(th, tv) / 2;
  }
  let pauses = 0;
  if (activity === 'rando') pauses = (Math.floor(h / 2) * 10 + (h > 4 ? 45 : 0)) / 60; // 10 min toutes les 2 h, + repas
  if (activity === 'trek') {
    const days = Math.max(1, Math.ceil(h / settings.dayH - 0.08));
    pauses = days * (Math.floor(Math.min(h / days, settings.dayH) / 2) * 10 + (h / days > 4 ? 45 : 0)) / 60;
  }
  return { ride: h, pauses, total: h + pauses };
}

/* Niveaux de difficulté (code couleur des pistes : vert, bleu, rouge, noir) */
const DIFF = [
  { name: 'Facile', emoji: '🟢', cls: 'd0', who: { course: 'Accessible aux coureurs débutants.', rando: 'Accessible à tous, même peu entraînés et en famille.', trek: 'Étapes courtes, accessibles à tout marcheur régulier.' } },
  { name: 'Moyen', emoji: '🔵', cls: 'd1', who: { course: 'Coureur régulier, habitué aux sentiers.', rando: 'Marcheur régulier en bonne condition physique.', trek: 'Bonne condition physique, habitude de la marche avec sac.' } },
  { name: 'Difficile', emoji: '🔴', cls: 'd2', who: { course: 'Traileur entraîné, à l’aise en dénivelé.', rando: 'Randonneur sportif, au pied sûr.', trek: 'Trekkeur entraîné, longues journées avec dénivelé.' } },
  { name: 'Très difficile', emoji: '⚫', cls: 'd3', who: { course: 'Traileur confirmé, ultra-endurance ou terrain technique.', rando: 'Très bonne condition et expérience de la montagne.', trek: 'Très bonne condition et solide expérience de la montagne.' } },
];
const SAC_T = { hiking: 1, yes: 1, 'T1-hiking': 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };
function difficulty(r, activity = settings.activity) {
  if (!ACTIVITIES[activity]) activity = 'rando';
  const km = (r.length || 0) / 1000, up = r.ascend || 0, slope = r.maxSlope || 0, tech = (r.tech || 0) / 1000;
  const sc = (v, t) => (v < t[0] ? 0 : v < t[1] ? 1 : v < t[2] ? 2 : 3);
  let effort = km + up / 100, days = 1;
  if (activity === 'trek') { days = Math.max(1, Math.ceil(rideTime(r, { activity: 'trek', pace: 'normal' }).ride / settings.dayH - 0.08)); effort /= days; }
  const effT = { course: [12, 25, 45], rando: [10, 18, 27], trek: [12, 20, 28] }[activity];
  const parts = [sc(effort, effT), sc(up / days, [400, 900, 1500]), sc(slope, [18, 30, 45]), sc(tech, [0.3, 1.5, 4])];
  const mx = Math.max(...parts), avg = parts.reduce((a, b) => a + b, 0) / parts.length;
  let level = Math.min(3, Math.round(0.6 * mx + 0.4 * avg + ((r.busy || 0) > 1500 ? 0.25 : 0)));
  const sac = r.sac || 0;
  level = Math.max(level, sac >= 5 ? 3 : sac >= 3 ? 2 : sac >= 2 ? 1 : 0); // la cotation SAC impose un minimum
  const why = [`📏 ${fmtKm(r.length)}`, `⛰️ ${up} m D+`];
  if (activity === 'course') why.push(`💪 ${Math.round(km + up / 100)} km-effort`);
  if (activity === 'trek' && days > 1) why.push(`🏕️ ${days} jours (≈ ${Math.round(effort)} km-effort/jour)`);
  if (slope) why.push(`📐 pente max ${Math.round(slope)} %`);
  if (sac >= 2) why.push(`🧗 sentier T${sac} (${['', 'randonnée', 'montagne', 'montagne exigeant', 'alpin', 'alpin exigeant', 'alpin difficile'][sac]})`);
  else if (tech >= 0.1) why.push(`🪨 ${fmtKm(r.tech)} techniques`);
  if ((r.marked || 0) >= 500) why.push(`🚩 ${Math.round(100 * r.marked / r.length)} % balisé`);
  if ((r.paved || 0) >= 300) why.push(`🛣️ ${fmtKm(r.paved)} de bitume`);
  if ((r.busy || 0) >= 200) why.push(`🚗 ${fmtKm(r.busy)} de routes fréquentées`);
  return { level, ...DIFF[level], who: DIFF[level].who[activity], why, days };
}

/* Lever et coucher du soleil (formule NOAA simplifiée, précision ~2 min) */
function sunTimes(day, lat, lng) {
  const y = day.getFullYear(), mo = day.getMonth(), d = day.getDate();
  const n = Math.round((Date.UTC(y, mo, d) - Date.UTC(y, 0, 0)) / 864e5);
  const g = 2 * Math.PI / 365 * (n - 0.5);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const φ = lat * Math.PI / 180;
  const cosH = Math.cos(90.833 * Math.PI / 180) / (Math.cos(φ) * Math.cos(decl)) - Math.tan(φ) * Math.tan(decl);
  if (cosH < -1 || cosH > 1) return null;
  const H = Math.acos(cosH) * 180 / Math.PI, base = Date.UTC(y, mo, d);
  return { rise: new Date(base + (720 - 4 * (lng + H) - eqt) * 60e3), set: new Date(base + (720 - 4 * (lng - H) - eqt) * 60e3) };
}
const hhmm = (dt) => dt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/* ------------------------------------------------------------------ */
/* État                                                                */
/* ------------------------------------------------------------------ */
// Préférences durables (réglages, position de la carte) ; le trajet en cours ne vit que le temps de la session.
const oldSession = store.get('session', null); // ancienne version : tout était gardé
const prefs = oldSession ? { settings: oldSession.settings, view: oldSession.view } : store.get('prefs', {});
try { localStorage.removeItem('session'); localStorage.removeItem('lastRoute'); } catch { /* */ }
const saved = { ...tmp.get('trip', {}), settings: prefs.settings, view: prefs.view };
const state = {
  mode: saved.mode || 'ab',
  start: saved.start || null,
  end: saved.end || null,
  vias: saved.vias || [],
  route: tmp.get('route', null),
  loopSeed: Math.random() * 360,
  myPois: store.get('myPois', []),
  suggested: [],
  follow: false,
};

/* ------------------------------------------------------------------ */
/* Carte                                                               */
/* ------------------------------------------------------------------ */
const map = L.map('map', { zoomControl: false, attributionControl: true })
  .setView(saved.view?.c || [46.6, 2.4], saved.view?.z || 6);

const IGN_TILE = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/png';
const ignLayer = L.tileLayer(IGN_TILE, { maxZoom: 19, maxNativeZoom: 18, minZoom: 2, attribution: '© <a href="https://www.ign.fr">IGN</a> – Géoplateforme' });
const baseLayers = {
  'Plan IGN (France, hors ligne)': ignLayer,
  'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }),
  'Topographique': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17, subdomains: 'abc', attribution: '© OpenStreetMap · © OpenTopoMap (CC-BY-SA)' }),
  'Photos aériennes (IGN)': L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg', {
    maxZoom: 19, minZoom: 2, attribution: '© <a href="https://www.ign.fr">IGN</a> – Géoplateforme' }),
};
const savedLayer = store.get('layer', 'Plan IGN (France, hors ligne)');
(baseLayers[savedLayer] || ignLayer).addTo(map);
const layersCtl = L.control.layers(baseLayers, null, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: false, position: 'topright' }).addTo(map);
map.on('baselayerchange', (e) => store.set('layer', e.name));
map.on('moveend', () => saveSession());

map.attributionControl.setPrefix('Powered by <b>F.CHAZE</b> · <a href="https://leafletjs.com">Leaflet</a>');
const routeLayer = L.layerGroup().addTo(map);
const pointLayer = L.layerGroup().addTo(map);
const myPoiLayer = L.layerGroup().addTo(map);
const suggLayer = L.layerGroup().addTo(map);
let hoverMarker = null;

const pin = (txt, cls) => L.divIcon({ className: 'pin ' + cls, html: `<span><b>${txt}</b></span>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] });

/* ------------------------------------------------------------------ */
/* Utilitaires géo                                                     */
/* ------------------------------------------------------------------ */
const R_EARTH = 6371e3, rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
function hav(a, b) { // a, b : {lat, lng}
  const dφ = rad(b.lat - a.lat), dλ = rad(b.lng - a.lng);
  const h = Math.sin(dφ / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dλ / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}
const cll = (c) => ({ lat: c[1], lng: c[0] }); // coordonnée [lon, lat, ele] -> {lat, lng}
function destination(p, bearing, dist) {
  const δ = dist / R_EARTH, θ = rad(bearing), φ1 = rad(p.lat), λ1 = rad(p.lng);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: deg(φ2), lng: ((deg(λ2) + 540) % 360) - 180 };
}
const fmtKm = (m) => (m >= 10000 ? (m / 1000).toFixed(0) : (m / 1000).toFixed(1)).replace('.', ',') + ' km';
const fmtDur = (h) => { const m = Math.round(h * 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

/* ------------------------------------------------------------------ */
/* Interface : toasts, panneau, onglets                                */
/* ------------------------------------------------------------------ */
let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
/* Opération longue en cours (calcul, recherche de POI) : annulable par l'utilisateur */
let currentOp = null;
function busy(on, text = 'Calcul de l’itinéraire…') { $('#busy').hidden = !on; $('#busyText').textContent = text; }
function startOp(text) { currentOp?.abort(); currentOp = new AbortController(); busy(true, text); return currentOp.signal; }
function endOp(signal) { if (currentOp?.signal === signal) { currentOp = null; busy(false); } }
$('#btnCancel').addEventListener('click', () => { currentOp?.abort(); currentOp = null; busy(false); toast('Annulé'); });

const sheet = $('#sheet');
const isDesktop = () => matchMedia('(min-width: 820px)').matches;

/* Panneau du bas : 3 positions (réduit / moitié / plein écran), à faire glisser au doigt */
function snapHeights() {
  const H = innerHeight;
  const head = $('#sheetHead').offsetHeight, foot = $('#sheetFoot').hidden ? 0 : $('#sheetFoot').offsetHeight;
  return { peek: head + foot, half: Math.round(Math.max(H * 0.52, head + foot + 200)), full: H - 64 };
}
function setSnap(name) {
  sheet.dataset.snap = name;
  if (isDesktop()) { sheet.style.height = ''; return; }
  sheet.style.transition = '';
  sheet.style.height = snapHeights()[name] + 'px';
  setTimeout(() => { map.invalidateSize(); if (state.route && name !== 'peek') drawElevation(state.route); }, 300);
}
(() => {
  const head = $('#sheetHead');
  let drag = null, justDragged = false;
  head.addEventListener('pointerdown', (e) => {
    if (isDesktop()) return;
    drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, moved: false, t: Date.now() };
  });
  addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (!drag.moved && Math.abs(dy) < 8) return;
    drag.moved = true;
    const sh = snapHeights();
    sheet.style.transition = 'none';
    sheet.style.height = Math.min(sh.full, Math.max(sh.peek, drag.h + dy)) + 'px';
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.moved) {
      if (e.target.closest?.('.grab, .mini')) setSnap({ peek: 'half', half: 'full', full: 'peek' }[sheet.dataset.snap] || 'half');
      return;
    }
    justDragged = true; setTimeout(() => { justDragged = false; }, 50);
    const sh = snapHeights(), h = sheet.getBoundingClientRect().height;
    const v = (d.y - e.clientY) / Math.max(1, Date.now() - d.t); // vitesse (px/ms), > 0 vers le haut
    let target;
    if (Math.abs(v) > 0.6) target = v > 0 ? (h > sh.half ? 'full' : 'half') : (h < sh.half ? 'peek' : 'half');
    else target = ['peek', 'half', 'full'].reduce((a, b) => (Math.abs(sh[b] - h) < Math.abs(sh[a] - h) ? b : a));
    setSnap(target);
  };
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
  head.addEventListener('click', (e) => { if (justDragged) { e.stopPropagation(); e.preventDefault(); } }, true);
  addEventListener('resize', () => setSnap(sheet.dataset.snap || 'half'));
  // Clavier : on agrandit le panneau pour que la saisie reste visible
  ['#inStart', '#inEnd'].forEach((sel) => $(sel).addEventListener('focus', () => { if (!isDesktop()) setSnap('full'); }));
})();
function mapPadding() {
  return isDesktop() ? { paddingTopLeft: [410, 30], paddingBottomRight: [30, 30] }
    : { paddingTopLeft: [30, 70], paddingBottomRight: [30, Math.min(innerHeight * 0.6, snapHeights()[sheet.dataset.snap || 'half'] || 300) + 20] };
}

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = t.id !== 'tab-' + name; });
  $('#sheetFoot').hidden = name !== 'route';
  if (sheet.dataset.snap === 'peek') setSnap('half'); else setSnap(sheet.dataset.snap || 'half');
  if (name === 'route' && state.route) requestAnimationFrame(() => drawElevation(state.route));
  if (name === 'saved') renderSaved();
}

/* ------------------------------------------------------------------ */
/* Réglages                                                            */
/* ------------------------------------------------------------------ */
const settings = Object.assign({ activity: 'rando', avoid: 2, level: 2, pace: 'normal', asphalt: false, marked: true, hills: 'any', forest: false, shortest: false,
  loopBy: 'h', loopKm: 10, loopH: 2, loopDir: 'auto', dayH: 6 }, saved.settings || {});
function normalizeSettings(st) {
  st.avoid = +st.avoid; st.level = +st.level;
  if (!ACTIVITIES[st.activity]) st.activity = 'rando';
  if (!AVOID[st.avoid]) st.avoid = 2;
  if (!LEVELS[st.level]) st.level = 2;
  if (!RHYTHM_EMOJI[st.pace]) st.pace = 'normal';
  if (st.loopBy !== 'km' && st.loopBy !== 'h') st.loopBy = 'h';
  st.loopKm = Math.min(60, Math.max(2, +st.loopKm || 10)); st.loopH = Math.min(10, Math.max(0.5, +st.loopH || 2));
  st.dayH = Math.min(10, Math.max(3, +st.dayH || 6));
  if (st.asphalt == null) st.asphalt = false;
  if (st.marked == null) st.marked = true;
}
normalizeSettings(settings);
const fmtH = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${Math.floor(h)} h${h % 1 ? ' ' + String(Math.round((h % 1) * 60)).padStart(2, '0') : ''}`);
/** Distance visée pour une boucle (en mètres) : choisie directement, ou déduite de la durée et de l'allure. */
const loopTarget = () => (settings.loopBy === 'h' ? settings.loopH * paceSpeed() * 1000 : settings.loopKm * 1000);
/** Libellés qui dépendent de l'activité (course, randonnée, trek). */
function applyActivityLabels() {
  const A = ACTIVITIES[settings.activity];
  document.querySelectorAll('#activitySeg button').forEach((b) => b.classList.toggle('active', b.dataset.activity === settings.activity));
  document.querySelectorAll('#paceSeg button').forEach((b) => {
    const R = A.rhythms[b.dataset.pace];
    b.innerHTML = `<span>${RHYTHM_EMOJI[b.dataset.pace]}</span>${R.label}<small>${settings.activity === 'course' ? fmtPace(R.flat) : String(R.flat).replace('.', ',') + ' km/h'}</small>`;
  });
  $('#stTimeLbl').textContent = A.verb;
  $('#fieldDayH').hidden = settings.activity !== 'trek';
  $('#loopHLbl').textContent = settings.activity === 'course' ? 'Durée de la sortie' : 'Durée de marche';
  document.querySelectorAll('.act-emoji').forEach((e) => { e.textContent = A.emoji; });
  document.documentElement.dataset.activity = settings.activity;
}
const loopLabel = () => (settings.loopBy === 'h' ? `${fmtH(settings.loopH)} (≈ ${fmtKm(loopTarget())})` : `${settings.loopKm} km`);

/** Recopie les réglages dans l'interface (après chargement d'un parcours, d'un lien partagé…). */
function applySettingsToUI() {
  normalizeSettings(settings);
  document.querySelectorAll('#avoidSeg button').forEach((b) => b.classList.toggle('active', +b.dataset.avoid === settings.avoid));
  document.querySelectorAll('#levelSeg button').forEach((b) => b.classList.toggle('active', +b.dataset.level === settings.level));
  document.querySelectorAll('#paceSeg button').forEach((b) => b.classList.toggle('active', b.dataset.pace === settings.pace));
  applyActivityLabels();
  document.querySelectorAll('#loopBySeg button').forEach((b) => b.classList.toggle('active', b.dataset.by === settings.loopBy));
  $('#asphalt').checked = !!settings.asphalt; $('#marked').checked = !!settings.marked; $('#dayH').value = settings.dayH; $('#hills').value = settings.hills; $('#forest').checked = !!settings.forest; $('#shortest').checked = !!settings.shortest;
  $('#loopKm').value = settings.loopKm; $('#loopH').value = settings.loopH; $('#loopDir').value = settings.loopDir;
  readSettings();
}
function readSettings() {
  settings.asphalt = $('#asphalt').checked; settings.marked = $('#marked').checked; settings.dayH = +$('#dayH').value; settings.hills = $('#hills').value; settings.shortest = $('#shortest').checked;
  $('#dayHOut').textContent = fmtH(settings.dayH) + ' / jour';
  settings.forest = $('#forest').checked; settings.loopKm = +$('#loopKm').value; settings.loopH = +$('#loopH').value; settings.loopDir = $('#loopDir').value;
  $('#loopKmOut').textContent = settings.loopKm + ' km';
  $('#loopHOut').textContent = fmtH(settings.loopH);
  $('#loopHInfo').textContent = `≈ ${fmtKm(loopTarget())} sur le plat au rythme « ${rhythmOf().label.toLowerCase()} » : la boucle est ajustée au dénivelé réel (pauses non comprises).`;
  $('#fieldLoopKm').hidden = settings.loopBy !== 'km'; $('#fieldLoopH').hidden = settings.loopBy !== 'h';
  $('#prioHint').textContent = `${LEVELS[settings.level].hint} ${rhythmHint()}`;
  $('#avoidHint').textContent = avoidHint[settings.avoid];
  $('#moreSummary').textContent = [settings.marked && 'balisé', settings.asphalt && 'sans bitume', settings.hills === 'avoid' && 'sans côtes', settings.forest && 'forêts', settings.shortest && 'direct'].filter(Boolean).join(' · ');
}
const segSetting = (sel, key, conv) => document.querySelectorAll(sel + ' button').forEach((b) => b.addEventListener('click', () => {
  const v = conv(b.dataset[Object.keys(b.dataset)[0]]);
  if (settings[key] === v) return;
  settings[key] = v; applySettingsToUI(); saveSession();
  // Le rythme ne change que la durée (pas le tracé), sauf pour une boucle définie en durée
  if (key === 'pace' && state.route && !(state.mode === 'loop' && settings.loopBy === 'h')) showRoute(state.route, false);
  else markDirty();
}));
segSetting('#avoidSeg', 'avoid', Number);
segSetting('#activitySeg', 'activity', String);
segSetting('#levelSeg', 'level', Number);
segSetting('#paceSeg', 'pace', String);
segSetting('#loopBySeg', 'loopBy', String);
['#asphalt', '#marked', '#hills', '#forest', '#shortest', '#loopKm', '#loopH', '#loopDir'].forEach((s) => $(s).addEventListener('change', () => {
  readSettings(); saveSession(); markDirty();
}));
// Heures de marche par jour (trek) : ne change que le découpage en étapes, pas le tracé
$('#dayH').addEventListener('input', readSettings);
$('#dayH').addEventListener('change', () => { readSettings(); saveSession(); if (state.route && !state.dirty) showRoute(state.route, false); });
$('#loopKm').addEventListener('input', readSettings);
$('#loopH').addEventListener('input', readSettings);

/* Le tracé n'est (re)calculé que sur demande : on signale qu'il n'est plus à jour */
function markDirty() {
  if (state.route) {
    state.dirty = true;
    $('#dirtyNote').hidden = false; $('#result').classList.add('stale');
    routeLayer.eachLayer((l) => l.setStyle?.({ opacity: 0.35 }));
  }
  updateRouteBtn();
}
function updateRouteBtn() {
  const again = state.route && state.dirty;
  $('#btnRoute').textContent = state.mode === 'loop'
    ? (again ? 'Recalculer la boucle' : 'Créer la boucle')
    : (again ? "Recalculer l'itinéraire" : "Calculer l'itinéraire");
  $('#btnRoute').classList.toggle('pulse', !!canRoute() && (!state.route || !!state.dirty));
  // Itinéraire à jour : le bouton principal devient « Démarrer le guidage »
  const ready = !!state.route && !state.dirty;
  $('#btnFootNav').hidden = !ready; $('#btnRoute').hidden = ready;
}

function saveSession() {
  const c = map.getCenter();
  store.set('prefs', { settings, view: { c: [c.lat, c.lng], z: map.getZoom() } });
  tmp.set('trip', { mode: state.mode, start: state.start, end: state.end, vias: state.vias });
}

/* Mode A→B / Boucle */
document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('#modeSeg button').forEach((x) => x.classList.toggle('active', x.dataset.mode === mode));
  $('#fieldEnd').hidden = mode !== 'ab';
  $('#fieldLoop').hidden = mode !== 'loop';
  $('#btnOtherLoop').hidden = true;
  renderPoints(); saveSession();
  if (state.route) markDirty(); else updateRouteBtn();
}

/* ------------------------------------------------------------------ */
/* Recherche d'adresse : Géoplateforme (IGN) + Photon en parallèle      */
/* ------------------------------------------------------------------ */
const first = (v) => (Array.isArray(v) ? v[0] : v);
function photonLabel(p) {
  const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ');
  const parts = [name, p.city || p.town || p.village || p.locality, p.county || p.state, p.country];
  return [...new Set(parts.filter(Boolean))].slice(0, 3).join(', ');
}
function geopfLabel(p) {
  if (p._type === 'poi') return [...new Set([first(p.name) || p.toponym, first(p.city)].filter(Boolean))].join(', ');
  return p.label || first(p.name);
}
const parseCoords = (q) => {
  const m = /^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/.exec(q);
  if (!m) return null;
  const lat = +m[1].replace(',', '.'), lng = +m[2].replace(',', '.');
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng, label: `${lat}, ${lng}` } : null;
};

/** Chaque fournisseur renvoie [{lat, lng, label}] ; onPartial est appelé dès qu'un fournisseur répond. */
async function geocode(q, signal, onPartial) {
  const c = map.getCenter();
  const ll = `lat=${c.lat.toFixed(4)}&lon=${c.lng.toFixed(4)}`;
  const enc = encodeURIComponent(q);
  const providers = [
    fetchT(`${GEOPF}/search?q=${enc}&limit=5&index=address,poi&${ll}`, { signal }, 7000)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('geopf ' + r.status))))
      .then((j) => j.features.map((f) => ({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: geopfLabel(f.properties) }))),
    fetchT(`${PHOTON}/api/?q=${enc}&limit=5&lang=fr&${ll}`, { signal }, 7000)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('photon ' + r.status))))
      .then((j) => j.features.map((f) => ({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: photonLabel(f.properties) }))),
  ];
  const lists = [[], []];
  const merge = () => {
    // Géoplateforme d'abord (meilleure en France), puis Photon (monde entier), sans doublons proches
    const out = [];
    for (const it of [...lists[0].slice(0, 4), ...lists[1], ...lists[0].slice(4)]) {
      if (!it.label || out.some((o) => o.label === it.label || hav(o, it) < 150)) continue;
      out.push(it);
      if (out.length >= 6) break;
    }
    return out;
  };
  const res = await Promise.allSettled(providers.map((p, i) => p.then((v) => { lists[i] = v; onPartial?.(merge()); })));
  if (res.every((r) => r.status === 'rejected')) throw res[0].reason;
  return merge();
}

function setupSearch(input, list, kind) {
  let timer, ctrl, items = [], itemsFor = '';
  const pick = (it) => { ctrl?.abort(); ctrl = null; clearTimeout(timer); items = []; list.innerHTML = ''; input.blur(); setPoint(kind, it, it.label); };
  const render = (arr, emptyMsg) => {
    items = arr; itemsFor = input.value.trim(); list.innerHTML = '';
    arr.forEach((it) => {
      const li = document.createElement('li');
      li.textContent = it.label;
      li.addEventListener('pointerdown', (e) => e.preventDefault()); // garde le focus (évite la fermeture)
      li.addEventListener('click', () => pick(it));
      list.append(li);
    });
    if (!arr.length && emptyMsg) list.innerHTML = `<li class="muted">${emptyMsg}</li>`;
  };
  const run = async (immediate) => {
    const q = input.value.trim();
    ctrl?.abort();
    if (q.length < 3) { list.innerHTML = ''; return; }
    const coords = parseCoords(q);
    if (coords) { render([coords]); if (immediate) pick(coords); return; }
    ctrl = new AbortController();
    const mine = ctrl;
    render([], 'Recherche…');
    try {
      const arr = await geocode(q, mine.signal, (partial) => { if (ctrl === mine && !mine.signal.aborted && partial.length) render(partial); });
      if (ctrl !== mine || mine.signal.aborted) return;
      render(arr, 'Aucun résultat. Essayez « ville » ou « rue, ville ».');
      if (immediate && arr[0]) pick(arr[0]);
    } catch (e) {
      if (ctrl !== mine || (e.name === 'AbortError' && mine.signal.aborted)) return;
      render([], 'Recherche indisponible pour le moment. Réessayez, ou touchez la carte.');
    }
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => run(false), 450); });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); clearTimeout(timer);
    if (items[0] && itemsFor === input.value.trim()) pick(items[0]); else run(true);
  });
  input.addEventListener('blur', () => setTimeout(() => { list.innerHTML = ''; }, 200));
}
setupSearch($('#inStart'), $('#sugStart'), 'start');
setupSearch($('#inEnd'), $('#sugEnd'), 'end');

async function reverseLabel(p) {
  try {
    const r = await fetchT(`${GEOPF}/reverse?lat=${p.lat}&lon=${p.lng}&limit=1`, {}, 5000);
    const j = await r.json();
    const f = j.features?.[0]; // hors de France, la Géoplateforme renvoie l'adresse française la plus proche : on l'ignore
    if (f && hav(p, { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }) < 1500) return geopfLabel(f.properties);
  } catch { /* on essaie Photon */ }
  try {
    const r = await fetchT(`${PHOTON}/reverse?lat=${p.lat}&lon=${p.lng}&lang=fr`, {}, 5000);
    const j = await r.json();
    if (j.features?.[0]) return photonLabel(j.features[0].properties);
  } catch { /* hors ligne */ }
  return `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
}

/* ------------------------------------------------------------------ */
/* Départ / arrivée / étapes                                           */
/* ------------------------------------------------------------------ */
function canRoute() { return state.start && (state.mode === 'loop' || state.end); }

function setPoint(kind, ll, label) {
  const p = { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6), label: label || 'Point sur la carte' };
  if (kind === 'via') insertVia(p); else state[kind] = p;
  if (!label) reverseLabel(p).then((l) => { p.label = l; renderPoints(); saveSession(); });
  renderPoints(); saveSession(); markDirty();
  if (canRoute() && (!state.route || kind === 'via')) toast(state.mode === 'loop' ? 'Prêt : choisissez la distance puis « Créer la boucle »' : 'Prêt : appuyez sur « Calculer l’itinéraire »');
}

/** Insère l'étape à l'endroit qui allonge le moins le trajet. */
function insertVia(p) {
  const last = state.mode === 'loop' ? state.start : state.end;
  const chain = [state.start, ...state.vias, last];
  if (!state.start || !last) { state.vias.push(p); return; }
  let best = 0, bestCost = Infinity;
  for (let i = 0; i < chain.length - 1; i++) {
    const cost = hav(chain[i], p) + hav(p, chain[i + 1]) - hav(chain[i], chain[i + 1]);
    if (cost < bestCost) { bestCost = cost; best = i; }
  }
  state.vias.splice(best, 0, p);
}

function renderPoints() {
  pointLayer.clearLayers();
  const mk = (p, txt, cls, onMove) => {
    const m = L.marker([p.lat, p.lng], { icon: pin(txt, cls), draggable: true, zIndexOffset: 500 }).addTo(pointLayer);
    m.on('dragend', () => { const ll = m.getLatLng(); onMove(ll); });
    m.bindTooltip(esc(p.label));
    return m;
  };
  const moved = (obj) => (ll) => {
    obj.lat = +ll.lat.toFixed(6); obj.lng = +ll.lng.toFixed(6); obj.label = 'Point sur la carte';
    reverseLabel(obj).then((l) => { obj.label = l; renderPoints(); saveSession(); });
    renderPoints(); saveSession(); markDirty();
  };
  if (state.start) mk(state.start, 'A', 'start', moved(state.start));
  if (state.end && state.mode === 'ab') mk(state.end, 'B', 'end', moved(state.end));
  state.vias.forEach((v, i) => mk(v, i + 1, 'via', moved(v)));

  $('#inStart').value = state.start?.label || '';
  $('#inEnd').value = state.end?.label || '';
  const ol = $('#viaList'); ol.innerHTML = '';
  $('#viaBox').hidden = !state.vias.length;
  state.vias.forEach((v, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="pin via" style="position:relative"><span style="width:22px;height:22px"><b style="font-size:11px">${i + 1}</b></span></span>
      <span class="grow">${esc(v.label)}</span><button aria-label="Retirer">✕</button>`;
    li.querySelector('.grow').addEventListener('click', () => map.setView([v.lat, v.lng], Math.max(map.getZoom(), 14)));
    li.querySelector('button').addEventListener('click', () => {
      state.vias.splice(i, 1); renderPoints(); saveSession(); markDirty();
    });
    ol.append(li);
  });
}

$('#btnSwap').addEventListener('click', () => {
  [state.start, state.end] = [state.end, state.start]; state.vias.reverse();
  renderPoints(); saveSession(); markDirty();
});
$('#btnClear').addEventListener('click', () => {
  state.start = state.end = null; state.vias = []; state.route = null;
  tmp.set('route', null); routeLayer.clearLayers(); $('#result').hidden = true; $('#btnOtherLoop').hidden = true;
  state.dirty = false; showPlan(true);
  renderPoints(); saveSession(); updateRouteBtn();
});

/* Clic sur la carte : menu contextuel */
map.on('click', (e) => {
  const ll = e.latlng;
  const div = document.createElement('div'); div.className = 'ctx';
  const items = [['🟢 Départ ici', () => setPoint('start', ll)]];
  if (state.mode === 'ab') items.push(['🏁 Arrivée ici', () => setPoint('end', ll)]);
  items.push(['➕ Passer par ici (étape)', () => setPoint('via', ll)]);
  items.push(["📍 Nouveau point d'intérêt", () => openPoiDialog({ lat: ll.lat, lng: ll.lng })]);
  if (typeof openReport === 'function') items.push(['⚠️ Signaler un problème ici', () => openReport(ll)]);
  items.forEach(([t, fn]) => {
    const b = document.createElement('button'); b.textContent = t;
    b.addEventListener('click', () => { map.closePopup(); fn(); });
    div.append(b);
  });
  const title = document.createElement('h4'); title.textContent = 'Que faire ici ?'; div.prepend(title);
  L.popup({ closeButton: true, className: 'ctx-popup' }).setLatLng(ll).setContent(div).openOn(map);
});

/* ------------------------------------------------------------------ */
/* Géolocalisation                                                     */
/* ------------------------------------------------------------------ */
let meMarker = null, meCircle = null, watchId = null, wakeLock = null;
function getPosition() {
  return new Promise((ok, ko) => {
    if (!navigator.geolocation) return ko(new Error('Géolocalisation non disponible'));
    navigator.geolocation.getCurrentPosition((p) => ok(p), ko, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  });
}
function showMe(pos) {
  const ll = [pos.coords.latitude, pos.coords.longitude];
  if (!meMarker) {
    meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
    meCircle = L.circle(ll, { radius: pos.coords.accuracy, weight: 1, color: '#2b6cb0', fillOpacity: 0.08, interactive: false }).addTo(map);
  } else { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(pos.coords.accuracy); }
  return ll;
}
$('#btnLocate').addEventListener('click', async () => {
  try { const p = await getPosition(); map.setView(showMe(p), Math.max(map.getZoom(), 14)); }
  catch { toast("Impossible d'obtenir votre position"); }
});
$('#btnStartGps').addEventListener('click', async () => {
  try { const p = await getPosition(); const ll = showMe(p); map.setView(ll, Math.max(map.getZoom(), 13)); setPoint('start', { lat: ll[0], lng: ll[1] }, 'Ma position'); }
  catch { toast("Impossible d'obtenir votre position"); }
});
$('#btnFollow').addEventListener('click', async () => {
  state.follow = !state.follow;
  $('#btnFollow').classList.toggle('on', state.follow);
  if (state.follow) {
    if (!navigator.geolocation) { toast('Géolocalisation non disponible'); return; }
    watchId = navigator.geolocation.watchPosition((p) => { const ll = showMe(p); map.panTo(ll); },
      () => toast('Position indisponible'), { enableHighAccuracy: true, maximumAge: 5000 });
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* non supporté */ }
    setSnap('peek');
    toast('Suivi activé : la carte suit votre position');
  } else {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null; wakeLock?.release?.(); wakeLock = null;
    toast('Suivi désactivé');
  }
});

/* ------------------------------------------------------------------ */
/* Profil BRouter « pied »                                             */
/* ------------------------------------------------------------------ */
let baseProfileText = null;
const profileIds = {}; // clé de réglages -> id de profil sur le serveur

function setGlobal(txt, name, val) {
  const re = new RegExp(`^assign ${name} \\S+`, 'm');
  if (!re.test(txt)) throw new Error('Paramètre de profil introuvable : ' + name);
  return txt.replace(re, `assign ${name} ${val}`);
}

/** Adapte le profil « pied » aux réglages (activité, niveau…). */
function buildProfile(base, s) {
  let t = base;
  t = setGlobal(t, 'activity', { course: 1, rando: 2, trek: 3 }[s.activity] || 2);
  t = setGlobal(t, 'walker_level', s.level);
  t = setGlobal(t, 'avoid_level', s.avoid);
  t = setGlobal(t, 'avoid_asphalt', !!s.asphalt);
  t = setGlobal(t, 'prefer_marked', !!s.marked);
  t = setGlobal(t, 'avoid_hills', s.hills === 'avoid');
  t = setGlobal(t, 'prefer_forests', !!s.forest);
  t = setGlobal(t, 'prefer_rivers', !!s.forest);
  t = setGlobal(t, 'shortest', !!s.shortest);
  return t;
}
const profileKey = (s) => `${s.activity}-${s.avoid}-${s.level}-${s.asphalt ? 1 : 0}-${s.marked ? 1 : 0}-${s.hills}-${s.forest ? 1 : 0}-${s.shortest ? 1 : 0}`;

async function getProfileId(force = false, signal) {
  const key = profileKey(settings);
  if (!force && profileIds[key]) return profileIds[key];
  if (!baseProfileText) baseProfileText = await (await fetch('profiles/pied.brf')).text();
  const body = buildProfile(baseProfileText, settings);
  const r = await fetchT(`${BROUTER}/profile`, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, signal }, 15000);
  const j = await r.json();
  if (!j.profileid) throw new Error(j.error || 'téléversement du profil refusé');
  profileIds[key] = j.profileid;
  return j.profileid;
}

class RouteError extends Error {}
function humanError(msg) {
  if (/not mapped|position/i.test(msg)) return "Un des points est trop loin d'un chemin praticable à pied. Déplacez-le un peu.";
  if (/no track found|target island|not found/i.test(msg)) return 'Aucun chemin praticable entre ces points (propriété privée, sentiers trop difficiles pour votre niveau…). Essayez le niveau « Expert » ou déplacez un point.';
  if (/island/i.test(msg)) return 'Point isolé (île, zone privée…) : déplacez-le.';
  if (msg === 'timeout') return 'Le serveur de calcul met trop de temps à répondre. Réessayez dans un instant, ou raccourcissez le trajet.';
  if (/retry later/i.test(msg)) return 'Le serveur de calcul est très sollicité. Réessayez dans une minute.';
  if (/killed|timeout|too long|watchdog/i.test(msg)) return 'Itinéraire trop long ou trop complexe : ajoutez une étape ou réduisez la distance.';
  if (/datafile|rd5/i.test(msg)) return 'Zone non couverte par le calculateur.';
  return 'Calcul impossible : ' + msg.slice(0, 120);
}

const sleep = (ms, signal) => new Promise((ok, ko) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); ko(new DOMException('annulé', 'AbortError')); }, { once: true });
});

/** nogos : zones pondérées « lon,lat,rayon,poids » que le calcul évite (sans les interdire). */
async function brouterRaw(points, profile, signal, nogos = []) {
  const lonlats = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join('|');
  const url = `${BROUTER}?lonlats=${lonlats}&profile=${encodeURIComponent(profile)}&alternativeidx=0&format=geojson&timode=2` + (nogos.length ? `&nogos=${nogos.join('|')}` : '');
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetchT(url, { signal }, 60000);
    } catch (e) {
      if (e.name === 'TimeoutError' || (e.name === 'AbortError' && !signal?.aborted)) throw new RouteError('timeout');
      throw e;
    }
    const t = await r.text();
    // Serveur public momentanément saturé : on patiente un peu puis on réessaie
    if ((/retry later/i.test(t) || r.status === 429 || r.status === 503) && attempt < 4) { await sleep(1500 * (attempt + 1), signal); continue; }
    if (!r.ok || t.trim()[0] !== '{') throw new RouteError(t.trim() || `HTTP ${r.status}`);
    return JSON.parse(t);
  }
}

/** Calcule l'itinéraire en contournant les zones interdites signalées (interdiction stricte,
    ou forte pénalité si aucun autre passage n'existe). */
async function brouter(points, signal, nogos = []) {
  const hard = typeof forbiddenNogos === 'function' ? forbiddenNogos(points) : [];
  if (!hard.length) return brouterCore(points, signal, nogos);
  try {
    return await brouterCore(points, signal, nogos.concat(hard));
  } catch (e) {
    if (signal?.aborted || !(e instanceof RouteError) || /timeout|retry/i.test(e.message)) throw e;
    // Aucun passage sans traverser la zone : forte pénalité au lieu d'une interdiction
    // (le message sous le résultat indique si le tracé passe effectivement par la zone)
    return brouterCore(points, signal, nogos.concat(forbiddenNogos(points, 200)));
  }
}

/** Calcule l'itinéraire passant par `points` avec le profil personnalisé, avec repli sur « randonnée ». */
async function brouterCore(points, signal, nogos = []) {
  let profile, note = '';
  try { profile = await getProfileId(false, signal); }
  catch (e) {
    if (signal?.aborted) throw e;
    console.warn('Profil personnalisé indisponible', e); profile = 'hiking-mountain'; note = 'Profil standard « randonnée » utilisé (profil personnalisé indisponible).';
  }
  try {
    return { gj: await brouterRaw(points, profile, signal, nogos), note };
  } catch (e) {
    if (signal?.aborted || !(e instanceof RouteError) || /not mapped|position|island|timeout|retry/i.test(e.message) || profile === 'hiking-mountain') throw e;
    // Le profil a pu expirer sur le serveur : on le renvoie une fois, sinon repli
    try { profile = await getProfileId(true, signal); return { gj: await brouterRaw(points, profile, signal, nogos), note }; }
    catch (e2) { if (signal?.aborted) throw e2; return { gj: await brouterRaw(points, 'hiking-mountain', signal, nogos), note: 'Profil standard « randonnée » utilisé.' }; }
  }
}

/* ------------------------------------------------------------------ */
/* Analyse du tracé                                                    */
/* ------------------------------------------------------------------ */
function classify(tags) {
  const h = (/(?:^| )highway=([^ ]+)/.exec(tags) || [])[1] || '';
  if (/^(cycleway|track|path|bridleway|footway|pedestrian|steps)$/.test(h)) return 'off';
  if (!h && /route=ferry/.test(tags)) return 'calm';
  if (/^(residential|service|living_street|unclassified|road)$/.test(h)) return 'calm';
  if (/(?:^| )cycleway=track/.test(tags) || /bicycle_road=yes/.test(tags)) return 'calm';
  return h ? 'road' : 'calm';
}

function analyze(gj) {
  const f = gj.features[0];
  const c = f.geometry.coordinates.map(([lo, la, e]) => [+(+lo).toFixed(6), +(+la).toFixed(6), e == null ? null : Math.round(e)]);
  const cum = [0];
  for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + hav(cll(c[i - 1]), cll(c[i])));
  const msgs = f.properties.messages || [];
  const hdr = msgs[0] || [];
  const iLon = hdr.indexOf('Longitude'), iLat = hdr.indexOf('Latitude'), iDist = hdr.indexOf('Distance'), iTags = hdr.indexOf('WayTags');
  const dist = { off: 0, calm: 0, road: 0 };
  let tech = 0, paved = 0, busyRoad = 0, marked = 0, sac = 0;
  const segs = [];
  let from = 0, lastCat = 'calm';
  for (let k = 1; k < msgs.length; k++) {
    const m = msgs[k];
    const tg = iTags >= 0 ? String(m[iTags] || '') : '';
    const cat = classify(tg), dd = +m[iDist] || 0;
    dist[cat] += dd;
    if (/sac_scale=(demanding|alpine)|trail_visibility=(bad|horrible|no)|smoothness=(horrible|very_horrible)|surface=(rock|stone|scree)/.test(tg)) tech += dd;
    const sm = /sac_scale=([a-zA-Z0-9_-]+)/.exec(tg);
    if (sm && dd > 20) sac = Math.max(sac, SAC_T[sm[1]] || 0);
    if (/route_(hiking|foot)_[a-z]*=yes/.test(tg)) marked += dd;
    if (/surface=(asphalt|concrete|paved|paving_stones|sett|cobblestone)|tracktype=grade1/.test(tg)
      || (/highway=(primary|secondary|tertiary|unclassified|residential|living_street|road)/.test(tg) && !/surface=/.test(tg))) paved += dd;
    if (/highway=(primary|secondary|tertiary)/.test(tg)) busyRoad += dd;
    lastCat = cat;
    const lon = +m[iLon] / 1e6, lat = +m[iLat] / 1e6;
    let j = from;
    while (j < c.length && !(Math.abs(c[j][0] - lon) < 3e-6 && Math.abs(c[j][1] - lat) < 3e-6)) j++;
    if (j >= c.length) continue; // point non retrouvé : la ligne suivante couvrira ce tronçon
    if (j > from) {
      const prev = segs[segs.length - 1];
      if (prev && prev.cat === cat) prev.to = j; else segs.push({ cat, from, to: j });
      from = j;
    }
  }
  if (from < c.length - 1) segs.push({ cat: lastCat, from, to: c.length - 1 });
  if (segs.length) {
    dist.off = dist.calm = dist.road = 0;
    segs.forEach((sg) => { dist[sg.cat] += cum[sg.to] - cum[sg.from]; });
  }
  const totalMsg = dist.off + dist.calm + dist.road;
  const length = +f.properties['track-length'] || cum[cum.length - 1];
  if (!totalMsg) dist.calm = length;
  let ascend = +f.properties['filtered ascend'];
  if (!Number.isFinite(ascend)) {
    ascend = 0;
    for (let i = 1; i < c.length; i++) if (c[i][2] != null && c[i - 1][2] != null && c[i][2] > c[i - 1][2]) ascend += c[i][2] - c[i - 1][2];
  }
  // Instructions de guidage BRouter : [index du point, commande, n° de sortie, …]
  const hints = (f.properties.voicehints || []).map((h) => [+h[0], +h[1], +h[2] || 0]).filter((h) => h[0] < c.length);
  const { descend, maxSlope } = slopeStats(c, cum);
  return { coords: c, cum, segs, dist, length, ascend: Math.round(ascend), descend, maxSlope, tech: Math.round(tech), paved: Math.round(paved), busy: Math.round(busyRoad), marked: Math.round(marked), sac, hints };
}

/** Descente cumulée (filtrée) et pente maximale sur 200 m glissants. */
function slopeStats(c, cum) {
  let descend = 0, ref = null, maxSlope = 0, j = 0;
  for (let i = 0; i < c.length; i++) {
    const e = c[i][2]; if (e == null) continue;
    if (ref == null) ref = e; else if (ref - e > 4) { descend += ref - e; ref = e; } else if (e - ref > 4) ref = e;
    while (j < i && cum[i] - cum[j] > 200) j++;
    if (j > 0 && c[j - 1][2] != null && cum[i] - cum[j - 1] >= 150) maxSlope = Math.max(maxSlope, Math.abs(e - c[j - 1][2]) / (cum[i] - cum[j - 1]) * 100);
  }
  return { descend: Math.round(descend), maxSlope: Math.round(maxSlope * 10) / 10 };
}

/* ------------------------------------------------------------------ */
/* Calcul A→B et boucle                                                */
/* ------------------------------------------------------------------ */
$('#btnRoute').addEventListener('click', () => computeRoute());
$('#btnOtherLoop').addEventListener('click', () => { state.loopSeed += 70 + Math.random() * 80; computeRoute(); });

/* ------------------------------------------------------------------ */
/* Boucles sans aller-retour                                           */
/*  - la boucle est calculée tronçon par tronçon ;                     */
/*  - chaque tronçon évite (pénalité) les chemins déjà parcourus ;     */
/*  - les culs-de-sac aux points de passage sont supprimés ;           */
/*  - plusieurs directions sont essayées, la meilleure est gardée.     */
/* ------------------------------------------------------------------ */
const sameNode = (a, b) => Math.abs(a[0] - b[0]) < 2e-6 && Math.abs(a[1] - b[1]) < 2e-6;
/** Nombre de points du cul-de-sac : fin de A et début de B empruntent le même chemin à rebours. */
function spurLen(A, B) {
  let m = 0;
  while (m + 1 < A.length && m + 1 < B.length && sameNode(A[A.length - 2 - m], B[m + 1])) m++;
  return m;
}
/** Zones pondérées le long des chemins déjà parcourus (sauf autour des points de jonction). */
function nogosAlong(coords, keepClear, spacing = 140, radius = 70, weight = 3) {
  const out = [];
  let acc = spacing;
  for (let i = 1; i < coords.length; i++) {
    const b = cll(coords[i]);
    acc += hav(cll(coords[i - 1]), b);
    if (acc < spacing) continue;
    acc = 0;
    if (keepClear.some((k) => hav(k, b) < 350)) continue;
    out.push(`${b.lng.toFixed(5)},${b.lat.toFixed(5)},${radius},${weight}`);
  }
  return out.slice(-400); // limite la taille de la requête
}
const bearingOf = (a, b) => {
  const φ1 = rad(a[1]), φ2 = rad(b[1]), Δλ = rad(b[0] - a[0]);
  return (deg(Math.atan2(Math.sin(Δλ) * Math.cos(φ2), Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ))) + 360) % 360;
};
/** Instruction de virage à une jonction entre deux tronçons (BRouter ne la fournit pas). */
function junctionHint(C, idx, next) {
  const prev = C[Math.max(0, idx - 2)] || C[idx - 1];
  if (!prev || !next) return null;
  const t = ((bearingOf(C[idx], next) - bearingOf(prev, C[idx]) + 540) % 360) - 180; // > 0 : à droite
  const a = Math.abs(t);
  if (a < 25) return null;
  const cmd = a < 60 ? (t > 0 ? 6 : 3) : a < 130 ? (t > 0 ? 5 : 2) : (t > 0 ? 7 : 4);
  return [idx, cmd, 0];
}

/** Calcule une boucle passant par pts (pts[0] = départ = arrivée), tronçon par tronçon. */
async function loopLegs(pts, signal, trim = true) {
  let C = [], hints = [], rows = [], header = null, ascend = 0, note = '';
  for (let k = 0; k < pts.length - 1; k++) {
    const nogos = C.length ? nogosAlong(C, [pts[0], pts[k], pts[k + 1]]) : [];
    const { gj, note: n } = await brouter([pts[k], pts[k + 1]], signal, nogos);
    if (n) note = n;
    const f = gj.features[0], lc = f.geometry.coordinates;
    const msgs = f.properties.messages || [];
    header = header || msgs[0];
    rows.push(...msgs.slice(1));
    ascend += +f.properties['filtered ascend'] || 0;
    const lh = (f.properties.voicehints || []).map((h) => [+h[0], +h[1], +h[2] || 0]);
    if (!C.length) { C = lc.slice(); hints = lh; continue; }
    const m = trim ? spurLen(C, lc) : 0; // cul-de-sac : on le coupe des deux côtés
    if (m) C.length -= m;
    const j = C.length - 1; // jonction
    hints = hints.filter((h) => h[0] < j);
    const jh = junctionHint(C, j, lc[m + 1]);
    if (jh) hints.push(jh);
    const offset = j - m;
    lh.forEach((h) => { if (h[0] > m) hints.push([h[0] + offset, h[1], h[2]]); });
    C.push(...lc.slice(m + 1));
  }
  const gj = { features: [{ geometry: { coordinates: C }, properties: { messages: header ? [header, ...rows] : [], voicehints: hints, 'filtered ascend': ascend } }] };
  const res = analyze(gj);
  res.pts = ptsOf(pts);
  res.overlap = routeOverlap(res);
  return { res, note };
}

/** Part du parcours empruntée deux fois (dans un sens ou dans l'autre). */
function routeOverlap(r) {
  const cells = new Map(), step = 15;
  let reused = 0, total = 0;
  for (let i = 1; i < r.coords.length; i++) {
    const a = cll(r.coords[i - 1]), b = cll(r.coords[i]), d = r.cum[i] - r.cum[i - 1], n = Math.max(1, Math.ceil(d / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, key = Math.round((a.lat + (b.lat - a.lat) * t) / 0.0002) + ':' + Math.round((a.lng + (b.lng - a.lng) * t) / 0.00028);
      const pos = r.cum[i - 1] + d * t, first = cells.get(key);
      if (first == null) cells.set(key, pos); else if (pos - first > 250) reused += d / n;
      total += d / n;
    }
  }
  return total ? reused / total : 0;
}

function loopWaypoints(S, targetM, bearing) {
  // Cercle passant par le départ ; les chemins réels font ~30 % de détours en plus
  const r = targetM / (2 * Math.PI * 1.3);
  const center = destination(S, bearing, r);
  return [90, 180, 270].map((a) => destination(center, (bearing + 180 + a) % 360, r));
}

const ptsOf = (arr) => arr.map((q) => ({ lat: +q.lat.toFixed(6), lng: +q.lng.toFixed(6) }));

async function computeRoute() {
  if (!state.start) { toast('Choisissez un point de départ'); $('#inStart').focus(); return; }
  if (state.mode === 'ab' && !state.end) { toast("Choisissez un point d'arrivée"); $('#inEnd').focus(); return; }
  const signal = startOp(state.mode === 'loop' ? 'Recherche d’une belle boucle…' : 'Calcul de l’itinéraire…');
  try {
    let result, note = '';
    if (state.mode === 'ab') {
      const pts = [state.start, ...state.vias, state.end];
      ({ gj: result, note } = await brouter(pts, signal));
      result = analyze(result); result.pts = ptsOf(pts);
    } else if (state.vias.length) {
      // Boucle par des étapes : celles choisies par l'utilisateur sont toujours atteintes (pas de découpe)
      const userVias = state.vias.some((v) => !v.auto);
      ({ res: result, note } = await loopLegs([state.start, ...state.vias, state.start], signal, !userVias));
      if (userVias) note = (note ? note + ' ' : '') + 'Boucle passant par vos étapes (distance libre).';
    } else {
      const target = loopTarget();
      const b0 = settings.loopDir === 'auto' ? state.loopSeed % 360 : +settings.loopDir + ((state.loopSeed % 40) - 20);
      const bearings = settings.loopDir === 'auto' ? [b0, b0 + 120, b0 + 240] : [b0, b0 + 35, b0 - 35];
      // Écart à la demande : en durée (dénivelé compris), ou en distance
      const fit = (a) => (settings.loopBy === 'h' ? rideTime(a).ride / settings.loopH : a.length / target);
      // Score : allers-retours + écart à la durée / distance demandée (tolérance de 8 %)
      const score = (a) => a.overlap * 2 + Math.max(0, Math.abs(fit(a) - 1) - 0.08) * 1.5;
      let best = null, bestB = 0, bestScale = 1, lastErr = null;
      // 1) plusieurs directions : on garde la boucle avec le moins d'allers-retours et la bonne distance
      for (let i = 0; i < bearings.length; i++) {
        busy(true, `Recherche de la meilleure boucle (${i + 1}/${bearings.length})…`);
        try {
          const { res: a, note: n } = await loopLegs([state.start, ...loopWaypoints(state.start, target, bearings[i] % 360), state.start], signal);
          note = n;
          if (!best || score(a) < score(best)) { best = a; bestB = bearings[i] % 360; }
          if (a.overlap < 0.06 && Math.abs(fit(a) - 1) < 0.15) break; // déjà très bonne
        } catch (e) {
          if (signal.aborted || !(e instanceof RouteError)) throw e;
          lastErr = e; // point tombé dans un lac, une zone privée… direction suivante
        }
      }
      if (!best) throw lastErr || new RouteError('Aucune boucle trouvée');
      // 2) ajustement de la distance sur la meilleure direction
      let lastFit = fit(best);
      for (let k = 0; k < 3 && Math.abs(fit(best) - 1) > 0.12; k++) {
        // le temps croît plus vite que la distance en montagne : correction un peu amortie
        bestScale = Math.min(Math.max(bestScale / Math.pow(lastFit, settings.loopBy === 'h' ? 0.9 : 1), 0.25), 2.5);
        busy(true, settings.loopBy === 'h' ? `Ajustement de la durée (${fmtDur(rideTime(best).ride)} → ${fmtH(settings.loopH)})…` : `Ajustement de la distance (${fmtKm(best.length)} → ${fmtKm(target)})…`);
        try {
          const { res: a } = await loopLegs([state.start, ...loopWaypoints(state.start, target * bestScale, bestB), state.start], signal);
          lastFit = fit(a);
          if (score(a) < score(best)) best = a;
        } catch (e) { if (signal.aborted || !(e instanceof RouteError)) throw e; break; }
      }
      result = best;
      $('#btnOtherLoop').hidden = false;
    }
    if (signal.aborted) return;
    state.route = result;
    if (!tmp.set('route', result)) tmp.set('route', null);
    if (!isDesktop()) setSnap('half'); // avant le cadrage, pour que le parcours soit visible au-dessus du panneau
    showRoute(result, true);
    if (typeof reports !== 'undefined') {
      const forb = reports.filter((x) => x.cat === 'forbidden');
      if (forb.length) {
        const smp = sampleRoute(result, Math.max(200, Math.ceil(result.length / 15)));
        const ds = forb.map((x) => nearestOnRoute(result, smp, x).d);
        const avoided = ds.filter((d) => d >= 18 && d < 400).length, crossed = ds.filter((d) => d < 18).length;
        if (avoided) note = `⛔ ${avoided} zone${avoided > 1 ? 's' : ''} interdite${avoided > 1 ? 's' : ''} signalée${avoided > 1 ? 's' : ''} contournée${avoided > 1 ? 's' : ''}. ${note}`;
        if (crossed) note = `⛔ Attention : le tracé traverse ${crossed} zone${crossed > 1 ? 's' : ''} interdite${crossed > 1 ? 's' : ''} signalée${crossed > 1 ? 's' : ''} (aucun autre passage, ou zone sur le départ, l'arrivée ou une étape) : soyez prudent. ${note}`;
      }
    }
    if (state.mode === 'loop' && result.overlap != null) {
      const ov = Math.round(result.overlap * 100);
      note = (ov <= 3 ? '✅ Vraie boucle : aucun aller-retour.' : `↔️ ${ov} % du parcours est emprunté deux fois (souvent inévitable près du départ ou en montagne). Essayez « ↻ Autre ».`) + (note ? ' ' + note : '');
    }
    $('#routeNote').textContent = note;
    $('#tab-route').scrollTop = 0;
    if (!isDesktop()) setSnap('half');
  } catch (e) {
    if (signal.aborted) return;
    console.error(e);
    toast(e instanceof RouteError ? humanError(e.message) : 'Service de calcul injoignable. Vérifiez votre connexion.', 6000);
  } finally {
    endOp(signal);
  }
}

/** Affiche (true) ou replie (false) le formulaire de préparation. */
function showPlan(open) {
  $('#planForm').hidden = !open;
  $('#planToggle').hidden = !state.route;
  $('#planToggle').setAttribute('aria-expanded', String(open));
  $('#planToggle .chev').textContent = open ? 'Replier ▴' : 'Modifier ▾';
  const pts = state.mode === 'loop' ? `↻ ${loopLabel()}` : 'A → B';
  $('#planSummary').textContent = `${pts} · ${prioLabel()}${state.vias.length ? ` · ${state.vias.length} étape(s)` : ''}`;
}
$('#planToggle').addEventListener('click', () => {
  const open = $('#planForm').hidden;
  showPlan(open);
  if (open && !isDesktop()) { setSnap('full'); setTimeout(() => $('#planToggle').scrollIntoView({ block: 'start', behavior: 'smooth' }), 320); }
});

const COLORS = () => {
  const cs = getComputedStyle(document.documentElement);
  return { off: cs.getPropertyValue('--off').trim(), calm: cs.getPropertyValue('--calm').trim(), road: cs.getPropertyValue('--road').trim(), unk: '#2b6cb0' };
};

function showRoute(r, fit) {
  routeLayer.clearLayers();
  const col = COLORS();
  const all = r.coords.map((c) => [c[1], c[0]]);
  L.polyline(all, { color: '#fff', weight: 9, opacity: 0.9, interactive: false }).addTo(routeLayer);
  r.segs.forEach((s) => L.polyline(all.slice(s.from, s.to + 1), { color: col[s.cat], weight: 5, opacity: 0.95, interactive: false }).addTo(routeLayer));
  if (fit) map.fitBounds(L.latLngBounds(all), mapPadding());
  const stages = trekStages(r);
  stages?.slice(0, -1).forEach((st, i) => {
    const c = r.coords[st.to];
    L.marker([c[1], c[0]], { icon: pin('⛺', 'stage'), zIndexOffset: 400 }).addTo(routeLayer)
      .bindTooltip(`Fin du jour ${i + 1} · ${fmtKm(r.cum[st.to])}`);
  });

  $('#result').hidden = false;
  state.dirty = false; $('#dirtyNote').hidden = true; $('#result').classList.remove('stale');
  showPlan(false); updateRouteBtn();
  const short = (l) => (l || '').split(',')[0];
  $('#resTitle').textContent = r.title || (state.mode === 'loop' ? `↻ Boucle depuis ${short(state.start?.label)}` : `${short(state.start?.label)} → ${short(state.end?.label)}`);
  $('#resPrio').textContent = prioLabel();
  $('#miniStats').hidden = false;
  const known = r.dist.off + r.dist.calm + r.dist.road;
  const off = r.dist.off / (known || 1);
  const rt = rideTime(r), df = difficulty(r);
  $('#stDist').textContent = fmtKm(r.length);
  $('#stUp').textContent = r.ascend + ' m';
  $('#stTime').textContent = fmtDur(rt.ride);
  $('#stOff').textContent = known ? Math.round(off * 100) + ' %' : '–';
  $('#miniStats').textContent = `${df.emoji} ${df.name} · ${$('#stDist').textContent} · ${$('#stTime').textContent}`;
  renderDifficulty(r, df, rt);
  renderStages(r, stages);
  const tot = known + (r.dist.unk || 0) || 1;
  $('#surfBar').innerHTML = ['off', 'calm', 'road', 'unk'].filter((k) => r.dist[k]).map((k) => `<div class="c-${k}" style="width:${(100 * r.dist[k] / tot).toFixed(1)}%" title="${fmtKm(r.dist[k])}"></div>`).join('');
  requestAnimationFrame(() => drawElevation(r));
  if (typeof renderRoadbook === 'function') renderRoadbook(r);
}

/** Carte « difficulté » + horaires (départ, retour, coucher du soleil). */
function renderDifficulty(r, df, rt) {
  const box = $('#diffBox');
  box.className = 'diff ' + df.cls;
  const tooHard = df.level > settings.level;
  box.innerHTML = `<div class="diff-top"><span class="diff-dot"></span><div class="grow"><b>${df.name}</b><small>${esc(df.who)}</small></div>
      <div class="diff-scale" aria-hidden="true">${DIFF.map((d, i) => `<i class="d${i}${i === df.level ? ' on' : ''}"></i>`).join('')}</div></div>
    <div class="why">${df.why.map((w) => `<span>${esc(w)}</span>`).join('')}</div>
    ${tooHard ? `<p class="warn">⚠️ Plus difficile que votre niveau (${LEVELS[settings.level].short}) : prévoyez plus court, ou faites-vous accompagner.</p>` : ''}`;
  renderTiming(r, rt);
}
function renderTiming(r, rt = rideTime(r)) {
  const inp = $('#departAt');
  if (!inp.value) { const d = new Date(Date.now() + 15 * 60e3); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0); inp.value = hhmm(d); }
  const [hh, mm] = inp.value.split(':').map(Number);
  const dep = new Date(); dep.setHours(hh, mm, 0, 0);
  const back = new Date(dep.getTime() + rt.total * 3600e3);
  const p = state.start || cll(r.coords[0]);
  const sun = sunTimes(dep, p.lat, p.lng);
  const late = sun && back > new Date(sun.set.getTime() - 30 * 60e3);
  const early = sun && dep < sun.rise;
  const verb = ACTIVITIES[settings.activity].verb;
  const stages = trekStages(r, rt);
  if (stages) {
    // Trek sur plusieurs jours : on raisonne sur la plus longue journée
    const longest = Math.max(...stages.map((st) => st.h + st.pauses));
    const endLong = new Date(dep.getTime() + longest * 3600e3), lastEnd = new Date(dep.getTime() + (stages.at(-1).h + stages.at(-1).pauses) * 3600e3);
    const lateDay = sun && endLong > new Date(sun.set.getTime() - 30 * 60e3);
    $('#timingInfo').innerHTML = `<span>🏕️ <b>${stages.length} jours</b> · arrivée le jour ${stages.length} vers <b>${hhmm(lastEnd)}</b></span>
      <small>${fmtDur(rt.ride)} ${verb} au total · journée la plus longue ${fmtDur(longest)} pauses comprises${sun ? ` · 🌅 coucher du soleil ${hhmm(sun.set)}` : ''}</small>
      ${lateDay ? '<p class="warn">🌙 La plus longue journée finit près de la tombée de la nuit : partez plus tôt ou réduisez les heures de marche par jour.</p>' : ''}
      ${early ? `<p class="warn">🌄 Départ avant le lever du soleil (${hhmm(sun.rise)}).</p>` : ''}`;
    return;
  }
  const pace = settings.activity === 'course' && r.length ? ` · allure moyenne ${fmtPace(r.length / 1000 / rt.ride)}` : '';
  $('#timingInfo').innerHTML = `<span>🏁 Arrivée vers <b>${hhmm(back)}</b></span>
    <small>${fmtDur(rt.ride)} ${verb}${rt.pauses ? ` + ${fmtDur(rt.pauses)} de pauses` : ''}${pace}${sun ? ` · 🌅 coucher du soleil ${hhmm(sun.set)}` : ''}</small>
    ${late ? `<p class="warn">🌙 Retour ${back > sun.set ? 'après la tombée de la nuit' : 'proche de la tombée de la nuit'} : partez plus tôt ou raccourcissez.</p>` : ''}
    ${early ? `<p class="warn">🌄 Départ avant le lever du soleil (${hhmm(sun.rise)}).</p>` : ''}`;
}
$('#departAt').addEventListener('change', () => { if (state.route) renderTiming(state.route); });

/**
 * Trek : découpe le parcours en journées de `settings.dayH` heures de marche.
 * L'effort de chaque tronçon suit la règle DIN (distance + montée + descente) ; renvoie null pour une seule journée.
 */
function trekStages(r, rt = rideTime(r)) {
  if (settings.activity !== 'trek' || !r?.coords?.length) return null;
  const days = Math.ceil(rt.ride / settings.dayH - 0.08);
  if (days < 2) return null;
  const R = rhythmOf('trek'), c = r.coords, E = [0];
  let lastEle = c[0][2];
  for (let i = 1; i < c.length; i++) {
    const d = r.cum[i] - r.cum[i - 1];
    let e = d / 1000 / R.flat;
    if (c[i][2] != null && lastEle != null) { const dz = c[i][2] - lastEle; e += dz > 0 ? dz / R.up : -dz / R.down; }
    if (c[i][2] != null) lastEle = c[i][2];
    E.push(E[i - 1] + e);
  }
  const tot = E[E.length - 1] || 1, out = [];
  let from = 0;
  for (let k = 1; k <= days; k++) {
    let to = c.length - 1;
    if (k < days) { const target = tot * k / days; to = from; while (to < c.length - 1 && E[to] < target) to++; }
    let up = 0, down = 0, ref = null;
    for (let i = from; i <= to; i++) { const e = c[i][2]; if (e == null) continue; if (ref != null) { if (e > ref) up += e - ref; else down += ref - e; } ref = e; }
    const h = rt.ride * (E[to] - E[from]) / tot;
    out.push({ from, to, km: r.cum[to] - r.cum[from], up: Math.round(up * 0.85), down: Math.round(down * 0.85), h, pauses: (Math.floor(h / 2) * 10 + (h > 4 ? 45 : 0)) / 60 });
    from = to;
  }
  return out;
}
function renderStages(r, stages) {
  $('#stagesBox').hidden = !stages;
  if (!stages) return;
  $('#stagesList').innerHTML = stages.map((st, i) => `<li data-i="${st.to}"><span class="day">J${i + 1}</span><span class="grow"><b>${fmtKm(st.km)} · ⏱ ${fmtDur(st.h)}</b>
    <small>⛰️ ${st.up} m D+ · ${st.down} m D− · ${i < stages.length - 1 ? `fin au km ${(r.cum[st.to] / 1000).toFixed(1).replace('.', ',')}` : 'arrivée'}</small></span></li>`).join('');
  $('#stagesList').querySelectorAll('li').forEach((li) => li.addEventListener('click', () => {
    const c = r.coords[+li.dataset.i]; map.setView([c[1], c[0]], Math.max(map.getZoom(), 14));
  }));
}
$('#btnStageSleep').addEventListener('click', () => {
  ['shelter', 'sleep', 'water'].forEach((k) => { catState[k] = true; });
  store.set('suggCats', catState);
  document.querySelectorAll('#poiCats input').forEach((i) => { i.checked = !!catState[i.value]; });
  showTab('poi'); suggestPois();
});

/* Profil altimétrique */
function drawElevation(r) {
  const cv = $('#elev');
  const w = cv.clientWidth, h = 110;
  if (!w) return;
  const dpr = devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);
  const cs = getComputedStyle(document.documentElement);
  const muted = cs.getPropertyValue('--muted').trim(), col = COLORS();
  const pts = r.coords.map((c, i) => [r.cum[i], c[2]]).filter((p) => p[1] != null);
  ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = muted;
  if (pts.length < 2) { ctx.fillText('Altitude indisponible', 8, 20); return; }
  let min = Math.min(...pts.map((p) => p[1])), max = Math.max(...pts.map((p) => p[1]));
  if (max - min < 30) { const m = (max + min) / 2; min = m - 15; max = m + 15; }
  const total = r.cum[r.cum.length - 1] || 1, L0 = 34, B = 16;
  const x = (d) => L0 + (w - L0 - 4) * d / total;
  const y = (e) => 6 + (h - B - 6) * (1 - (e - min) / (max - min));
  // aire
  ctx.beginPath(); ctx.moveTo(x(pts[0][0]), h - B);
  pts.forEach((p) => ctx.lineTo(x(p[0]), y(p[1])));
  ctx.lineTo(x(pts[pts.length - 1][0]), h - B); ctx.closePath();
  ctx.fillStyle = 'rgba(29,107,82,.16)'; ctx.fill();
  // ligne colorée par type de voie
  ctx.lineWidth = 2;
  r.segs.forEach((s) => {
    ctx.beginPath(); ctx.strokeStyle = col[s.cat]; let started = false;
    for (let i = s.from; i <= s.to; i++) {
      const e = r.coords[i][2]; if (e == null) continue;
      if (!started) { ctx.moveTo(x(r.cum[i]), y(e)); started = true; } else ctx.lineTo(x(r.cum[i]), y(e));
    }
    ctx.stroke();
  });
  ctx.fillStyle = muted;
  ctx.fillText(Math.round(max) + ' m', 0, 12);
  ctx.fillText(Math.round(min) + ' m', 0, h - B);
  ctx.fillText('0', L0, h - 3);
  const lbl = fmtKm(total); ctx.fillText(lbl, w - ctx.measureText(lbl).width - 2, h - 3);
}
function idxAtDistance(r, d) {
  let lo = 0, hi = r.cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (r.cum[mid] < d) lo = mid + 1; else hi = mid; }
  return lo;
}
const elevCv = $('#elev');
elevCv.addEventListener('pointermove', (e) => {
  const r = state.route; if (!r) return;
  const rect = elevCv.getBoundingClientRect();
  const d = Math.max(0, Math.min(1, (e.clientX - rect.left - 34) / (rect.width - 38))) * r.cum[r.cum.length - 1];
  const c = r.coords[idxAtDistance(r, d)];
  const ll = [c[1], c[0]];
  if (!hoverMarker) hoverMarker = L.circleMarker(ll, { radius: 7, color: '#fff', weight: 3, fillColor: '#2b6cb0', fillOpacity: 1 }).addTo(map);
  else hoverMarker.setLatLng(ll);
  hoverMarker.bindTooltip(`${fmtKm(d)}${c[2] != null ? ' · ' + c[2] + ' m' : ''}`, { permanent: true, direction: 'top', offset: [0, -8] }).openTooltip();
});
elevCv.addEventListener('pointerleave', () => { hoverMarker?.remove(); hoverMarker = null; });
addEventListener('resize', () => { if (state.route && !$('#result').hidden) drawElevation(state.route); });

/* ------------------------------------------------------------------ */
/* Export GPX, sauvegarde des parcours                                 */
/* ------------------------------------------------------------------ */
function sampleRoute(r, maxPts) {
  const total = r.cum[r.cum.length - 1], step = total / maxPts, out = [];
  let next = 0;
  for (let i = 0; i < r.coords.length; i++) if (r.cum[i] >= next || i === r.coords.length - 1) { out.push(i); next = r.cum[i] + step; }
  return out;
}
function nearestOnRoute(r, samples, p) {
  let best = Infinity, km = 0;
  for (const i of samples) { const d = hav(p, cll(r.coords[i])); if (d < best) { best = d; km = r.cum[i]; } }
  return { d: best, at: km };
}

function toGpx(r, name) {
  const x = (s) => esc(s);
  const wpts = [];
  const add = (p, n, sym) => wpts.push(`<wpt lat="${p.lat}" lon="${p.lng}"><name>${x(n)}</name><sym>${sym}</sym></wpt>`);
  if (state.start) add(state.start, 'Départ', 'Flag, Green');
  if (state.end && state.mode === 'ab') add(state.end, 'Arrivée', 'Flag, Red');
  const samples = sampleRoute(r, 400);
  state.myPois.forEach((p) => { if (nearestOnRoute(r, samples, p).d < 500) add(p, `${MY_CATS[p.cat]?.[0] || ''} ${p.name}`, 'Scenic Area'); });
  if (typeof reportsNear === 'function') reportsNear(r, samples).forEach((rp) => add(rp, `${repCat(rp.cat)[0]} ${repCat(rp.cat)[1]}${rp.note ? ' – ' + rp.note : ''}`, 'Danger Area'));
  const trk = r.coords.map((c) => `<trkpt lat="${c[1]}" lon="${c[0]}">${c[2] != null ? `<ele>${c[2]}</ele>` : ''}</trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Sentiers à Pied" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${x(name)}</name></metadata>
${wpts.join('\n')}
<trk><name>${x(name)}</name><trkseg>
${trk}
</trkseg></trk>
</gpx>`;
}
function routeName() {
  if (state.route?.title) return state.route.title;
  const short = (l) => (l || '').split(',')[0];
  return state.mode === 'loop' ? `Boucle de ${fmtKm(state.route.length)} – ${short(state.start?.label)}` : `${short(state.start?.label)} → ${short(state.end?.label)}`;
}
async function shareOrDownload(text, filename, mime) {
  if (NATIVE) { try { await nativeShareFile(text, filename); } catch (e) { console.error(e); toast('Partage impossible'); } return; }
  const blob = new Blob([text], { type: mime });
  const file = new File([blob], filename, { type: mime });
  if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ files: [file], title: filename }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('#btnGpx').addEventListener('click', () => {
  if (!state.route) return;
  const name = routeName();
  shareOrDownload(toGpx(state.route, name), name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '_') + '.gpx', 'application/gpx+xml');
});

$('#btnSave').addEventListener('click', () => {
  if (!state.route) return;
  const name = prompt('Nom du parcours', routeName());
  if (name == null) return;
  const list = store.get('routes', []);
  list.unshift({ id: uid(), name: name.trim() || routeName(), date: Date.now(), mode: state.mode, start: state.start, end: state.end, vias: state.vias, settings: { ...settings }, route: state.route });
  if (!store.set('routes', list)) { toast('Mémoire pleine : supprimez d’anciens parcours'); return; }
  toast('Parcours enregistré dans « Mes parcours »');
});

const libFilter = { diff: 'all', dur: 'all' };
const DUR_F = { all: [0, 1e9], short: [0, 2], mid: [2, 4], long: [4, 1e9] };
document.querySelectorAll('#filtDiff button').forEach((b) => b.addEventListener('click', () => { libFilter.diff = b.dataset.f; renderSaved(); }));
document.querySelectorAll('#filtDur button').forEach((b) => b.addEventListener('click', () => { libFilter.dur = b.dataset.f; renderSaved(); }));
function renderSaved() {
  const ul = $('#savedList'); const all = store.get('routes', []);
  document.querySelectorAll('#filtDiff button').forEach((b) => b.classList.toggle('active', b.dataset.f === libFilter.diff));
  document.querySelectorAll('#filtDur button').forEach((b) => b.classList.toggle('active', b.dataset.f === libFilter.dur));
  $('#libFilters').hidden = all.length < 2;
  const list = all.map((it) => ({ it, df: difficulty(it.route, it.settings?.activity), rt: rideTime(it.route, it.settings || {}) })).filter(({ df, rt }) => {
    const [a, b] = DUR_F[libFilter.dur];
    return (libFilter.diff === 'all' || df.level === +libFilter.diff) && rt.ride >= a && rt.ride < b;
  });
  ul.innerHTML = list.length ? '' : `<li class="empty">${all.length ? 'Aucun parcours ne correspond à ces filtres.' : 'Aucun parcours enregistré pour l’instant.'}</li>`;
  list.forEach(({ it, df, rt }) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="lvl ${df.cls}" title="${df.name}"></span><span class="grow"><b>${esc(it.name)}</b>
      <small>${ACTIVITIES[it.settings?.activity]?.emoji || '🥾'} ${df.name} · ${fmtKm(it.route.length)} · ⏱ ${fmtDur(rt.ride)} · ${it.route.ascend} m D+ · ${it.mode === 'loop' ? '↻ boucle' : '→ aller'} · ${new Date(it.date).toLocaleDateString('fr-FR')}</small></span>
      <button aria-label="Supprimer">🗑</button>`;
    li.querySelector('.grow').addEventListener('click', () => {
      state.mode = it.mode; state.start = it.start; state.end = it.end; state.vias = it.vias || [];
      Object.assign(settings, it.settings); applySettingsToUI();
      state.route = it.route; tmp.set('route', it.route);
      setMode(it.mode); showTab('route'); showRoute(it.route, true);
    });
    li.querySelector('button').addEventListener('click', () => {
      if (!confirm(`Supprimer « ${it.name} » ?`)) return;
      store.set('routes', store.get('routes', []).filter((x) => x.id !== it.id)); renderSaved();
    });
    ul.append(li);
  });
}

/* ------------------------------------------------------------------ */
/* Mes points d'intérêt                                                */
/* ------------------------------------------------------------------ */
const poiDialog = $('#poiDialog'), poiForm = $('#poiForm');
$('#poiCatSelect').innerHTML = Object.entries(MY_CATS).map(([k, [e, l]]) => `<option value="${k}">${e} ${l}</option>`).join('');
let editingPoi = null;

function openPoiDialog(poi) {
  editingPoi = poi;
  $('#poiDialogTitle').textContent = poi.id ? 'Modifier le point' : "Nouveau point d'intérêt";
  poiForm.name.value = poi.name || ''; poiForm.cat.value = poi.cat || 'fav'; poiForm.note.value = poi.note || '';
  $('#poiDelete').hidden = !poi.id;
  poiDialog.showModal();
}
poiDialog.addEventListener('close', () => {
  const p = editingPoi; editingPoi = null; if (!p) return;
  const v = poiDialog.returnValue;
  if (v === 'save') {
    Object.assign(p, { name: poiForm.name.value.trim(), cat: poiForm.cat.value, note: poiForm.note.value.trim() });
    if (!p.id) { p.id = uid(); p.lat = +p.lat.toFixed(6); p.lng = +p.lng.toFixed(6); p.created = Date.now(); state.myPois.push(p); }
    toast('Point enregistré');
  } else if (v === 'delete') {
    state.myPois = state.myPois.filter((x) => x.id !== p.id);
  } else return;
  store.set('myPois', state.myPois); renderMyPois();
});

function poiPopup(p, actions) {
  const div = document.createElement('div'); div.className = 'ctx';
  div.innerHTML = p.html;
  actions.forEach(([t, fn]) => { const b = document.createElement('button'); b.textContent = t; b.addEventListener('click', () => { map.closePopup(); fn(); }); div.append(b); });
  return div;
}

function renderMyPois() {
  myPoiLayer.clearLayers();
  const ul = $('#myPoiList'); ul.innerHTML = state.myPois.length ? '' : '<li class="empty">Aucun point pour l’instant.</li>';
  state.myPois.forEach((p) => {
    const [emoji, catLabel] = MY_CATS[p.cat] || MY_CATS.other;
    const m = L.marker([p.lat, p.lng], { icon: pin(emoji, 'mine') }).addTo(myPoiLayer);
    m.bindPopup(() => poiPopup({ html: `<h4>${esc(p.name)}</h4><p>${esc(catLabel)}</p>${p.note ? `<p>${esc(p.note)}</p>` : ''}` }, [
      ['➕ Passer par ici (étape)', () => setPoint('via', p, p.name)],
      ['✏️ Modifier', () => openPoiDialog(p)],
    ]));
    const li = document.createElement('li');
    li.innerHTML = `<span>${emoji}</span><span class="grow"><b>${esc(p.name)}</b><small>${esc(p.note || catLabel)}</small></span><button aria-label="Modifier">✏️</button>`;
    li.querySelector('.grow').addEventListener('click', () => { map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15)); m.openPopup(); });
    li.querySelector('button').addEventListener('click', () => openPoiDialog(p));
    ul.append(li);
  });
}

$('#btnExportPoi').addEventListener('click', () => {
  shareOrDownload(JSON.stringify({ app: 'sentiers-pied', version: 1, pois: state.myPois }, null, 2), 'mes-points-interet.json', 'application/json');
});
$('#fileImportPoi').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    const arr = (Array.isArray(j) ? j : j.pois || []).filter((p) => Number.isFinite(+p.lat) && Number.isFinite(+p.lng) && p.name);
    const ids = new Set(state.myPois.map((p) => p.id));
    let n = 0;
    arr.forEach((p) => { if (!ids.has(p.id)) { state.myPois.push({ id: p.id || uid(), lat: +p.lat, lng: +p.lng, name: String(p.name).slice(0, 80), cat: MY_CATS[p.cat] ? p.cat : 'other', note: String(p.note || '').slice(0, 500), created: p.created || Date.now() }); n++; } });
    store.set('myPois', state.myPois); renderMyPois(); toast(`${n} point(s) importé(s)`);
  } catch { toast('Fichier invalide'); }
  e.target.value = '';
});

/* ------------------------------------------------------------------ */
/* Suggestions de points d'intérêt (OpenStreetMap / Overpass)          */
/* ------------------------------------------------------------------ */
const catState = store.get('suggCats', Object.fromEntries(Object.entries(SUGG_CATS).map(([k, c]) => [k, c.on])));
$('#poiCats').innerHTML = Object.entries(SUGG_CATS).filter(([, c]) => !c.hidden).map(([k, c]) => `<label><input type="checkbox" value="${k}" ${catState[k] ? 'checked' : ''}>${c.emoji} ${c.label}</label>`).join('');
$('#poiCats').addEventListener('change', (e) => { catState[e.target.value] = e.target.checked; store.set('suggCats', catState); });

function overpass(q, signal) {
  return hedged(OVERPASS, (url, sig) => fetchT(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: sig }, 35000)
    .then(async (r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!Array.isArray(j.elements)) throw new Error('réponse invalide');
      if (!j.elements.length && /runtime error|timed out|out of memory/i.test(j.remark || '')) throw new Error(j.remark);
      return j;
    }), { stagger: 6000, total: 35000, signal });
}

/** Découpe le parcours en tronçons de ~10 km et renvoie une emprise (s,w,n,e) par tronçon, élargie de padM mètres. */
function routeBoxes(r, padM) {
  const boxes = [], step = 10000;
  let box = null, startD = 0;
  const dLat = padM / 111320;
  r.coords.forEach((c, i) => {
    if (!box) box = [c[1], c[0], c[1], c[0]];
    box[0] = Math.min(box[0], c[1]); box[1] = Math.min(box[1], c[0]); box[2] = Math.max(box[2], c[1]); box[3] = Math.max(box[3], c[0]);
    if (r.cum[i] - startD > step || i === r.coords.length - 1) { boxes.push(box); box = [c[1], c[0], c[1], c[0]]; startD = r.cum[i]; }
  });
  return boxes.map(([s, w, n, e]) => {
    const dLng = padM / (111320 * Math.cos(rad((s + n) / 2)));
    return [s - dLat, w - dLng, n + dLat, e + dLng].map((v) => v.toFixed(5)).join(',');
  });
}

/** Articles Wikipédia géolocalisés (monuments, sites, curiosités…) autour du parcours ou de la zone visible. */
async function wikiNearby(r, signal) {
  let centers, radius;
  if (r) {
    radius = 3500;
    const n = Math.min(30, Math.ceil(r.length / 6000) + 1);
    centers = Array.from({ length: n }, (_, k) => cll(r.coords[idxAtDistance(r, (r.length * k) / Math.max(1, n - 1))]));
  } else {
    const b = map.getBounds(), c = map.getCenter();
    radius = Math.round(Math.min(10000, Math.max(500, hav(c, b.getNorthEast()))));
    centers = [c];
  }
  const NOISE = /^(Gare|Halte|Collège|Lycée|École|Groupe scolaire|Université|Stade|Gymnase|Liste|Arrondissement|Canton|Rue|Avenue|Boulevard|Cours|Quai|Place|Impasse|Quartier|Station|Arrêt|Hôpital|Clinique|Aéroport|Autoroute|Route|Ligne|Échangeur|Rocade|Périphérique|Tramway|Métro)\b/i;
  const found = new Map();
  let ok = 0, i = 0;
  const worker = async () => {
    while (i < centers.length) {
      const c = centers[i++];
      try {
        const res = await fetchT(`${WIKI}?action=query&list=geosearch&gscoord=${c.lat.toFixed(5)}|${c.lng.toFixed(5)}&gsradius=${radius}&gslimit=100&gsprimary=primary&format=json&origin=*`, { signal }, 10000);
        const j = await res.json();
        ok++;
        for (const g of j.query?.geosearch || []) {
          if (NOISE.test(g.title) || found.has(g.pageid)) continue;
          found.set(g.pageid, { id: 'wiki' + g.pageid, lat: g.lat, lng: g.lon, t: { wikipedia: 'fr:' + g.title }, cat: 'wiki', kind: 'Article Wikipédia', name: g.title });
        }
      } catch (e) { if (signal?.aborted) throw e; }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (!ok) throw new Error('Wikipédia injoignable');
  return [...found.values()];
}

$('#btnSuggest').addEventListener('click', () => suggestPois());
$('#btnPoiRoute').addEventListener('click', () => { showTab('poi'); suggestPois(); });
$('#btnClearSuggest').addEventListener('click', () => { suggLayer.clearLayers(); state.suggested = []; $('#suggestInfo').textContent = ''; $('#suggList').innerHTML = ''; });

async function suggestPois() {
  const cats = Object.keys(SUGG_CATS).filter((k) => catState[k] && !SUGG_CATS[k].hidden);
  if (!cats.length) { toast('Sélectionnez au moins une catégorie'); return; }
  const r = state.route;
  if (!r && map.getZoom() < 11) { toast('Zoomez sur une zone, ou calculez d’abord un itinéraire'); return; }
  const osmCats = cats.filter((k) => !SUGG_CATS[k].wiki);
  const buffer = r ? (r.length > 60000 ? 700 : 500) : 0;
  const boxes = r ? routeBoxes(r, buffer) : [(() => { const b = map.getBounds(); return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((v) => v.toFixed(5)).join(','); })()];
  const parts = osmCats.flatMap((k) => SUGG_CATS[k].q).flatMap((q) => boxes.map((bb) => `${q}(${bb});`)).join('');
  const q = `[out:json][timeout:25];(${parts});out center tags 2000;`;

  const signal = startOp('Recherche de points d’intérêt…');
  const t0 = Date.now();
  const tick = setInterval(() => busy(true, `Recherche de points d’intérêt… ${Math.round((Date.now() - t0) / 1000)} s`), 1000);
  try {
    const [osm, wiki] = await Promise.allSettled([
      osmCats.length ? overpass(q, signal) : Promise.resolve({ elements: [] }),
      cats.includes('wiki') ? wikiNearby(r, signal) : Promise.resolve([]),
    ]);
    if (signal.aborted) return;
    const samples = r ? sampleRoute(r, 500) : null;
    const items = [];
    const keep = (it) => {
      if (samples) { const n = nearestOnRoute(r, samples, it); if (n.d > buffer) return; it.at = n.at; }
      items.push(it);
    };
    if (osm.status === 'fulfilled') {
      for (const el of osm.value.elements) {
        const lat = el.lat ?? el.center?.lat, lng = el.lon ?? el.center?.lon, t = el.tags || {};
        if (lat == null) continue;
        const cat = osmCats.find((k) => SUGG_CATS[k].m(t));
        if (!cat) continue;
        const kindKey = t.tourism || t.historic || t.natural || t.amenity || t.man_made || t.leisure || t.craft || t.shop || (t.waterway === 'waterfall' && 'waterfall');
        keep({ id: el.type + el.id, lat, lng, t, cat, kind: KIND_FR[kindKey] || SUGG_CATS[cat].label, name: t['name:fr'] || t.name || '' });
      }
    }
    if (wiki.status === 'fulfilled') {
      const osmWiki = new Set(items.map((x) => x.t.wikipedia).filter(Boolean));
      wiki.value.forEach((w) => {
        if (osmWiki.has(w.t.wikipedia) || items.some((x) => x.name && x.name === w.name && hav(x, w) < 400)) return;
        keep(w);
      });
    }
    if (samples) items.sort((a, b) => a.at - b.at);
    state.suggested = items.slice(0, 400);
    renderSuggestions();

    const fails = [];
    if (osm.status === 'rejected' && osmCats.length) { console.warn('Overpass', osm.reason); fails.push('les serveurs OpenStreetMap sont saturés'); }
    if (wiki.status === 'rejected' && cats.includes('wiki')) { console.warn('Wikipédia', wiki.reason); fails.push('Wikipédia ne répond pas'); }
    if (fails.length === 2 || (fails.length && !items.length)) {
      $('#suggestInfo').textContent = `Recherche impossible pour le moment (${fails.join(', ')}). Réessayez dans une minute.`;
      toast('Points d’intérêt indisponibles pour le moment, réessayez dans une minute.', 5000);
      return;
    }
    $('#suggestInfo').textContent = (items.length
      ? `${items.length} point(s) trouvé(s) ${r ? 'le long du parcours' : 'dans la zone'}. Touchez-en un pour l'ajouter comme étape ou à vos points.`
      : 'Rien trouvé pour ces catégories.') + (fails.length ? ` (Résultats partiels : ${fails[0]}.)` : '');
    if (!isDesktop() && items.length) { toast(`${items.length} lieu(x) trouvé(s) : touchez-les sur la carte`); setSnap('peek'); }
  } finally { clearInterval(tick); endOp(signal); }
}

function renderSuggestions() {
  suggLayer.clearLayers();
  const ul = $('#suggList'); ul.innerHTML = '';
  state.suggested.forEach((s, idx) => {
    const t = s.t;
    const wiki = t.wikipedia && /^([a-z-]+):(.+)$/.exec(t.wikipedia);
    const links = [
      wiki ? `<a href="https://${wiki[1]}.wikipedia.org/wiki/${encodeURIComponent(wiki[2].replace(/ /g, '_'))}" target="_blank" rel="noopener">Wikipédia</a>` : '',
      /^https?:\/\//.test(t.website || '') ? `<a href="${esc(t.website)}" target="_blank" rel="noopener">Site web</a>` : '',
    ].filter(Boolean).join(' · ');
    const km = s.at != null ? `km ${(s.at / 1000).toFixed(1).replace('.', ',')}` : '';
    const extra = [t.ele && `${t.ele} m`, km && 'au ' + km, t.opening_hours && `Horaires : ${t.opening_hours}`].filter(Boolean).join(' · ');
    const emoji = SUGG_CATS[s.cat].emoji;
    const m = L.marker([s.lat, s.lng], { icon: pin(emoji, 'sugg') }).addTo(suggLayer);
    m.bindPopup(() => poiPopup({ html: `<h4>${esc(s.name || s.kind)}</h4><p>${esc(s.kind)}${extra ? ' · ' + esc(extra) : ''}</p>${links ? `<p>${links}</p>` : ''}` }, [
      ['➕ Passer par ici (étape)', () => setPoint('via', s, s.name || s.kind)],
      ['⭐ Ajouter à mes points', () => openPoiDialog({ lat: s.lat, lng: s.lng, name: s.name || s.kind, cat: s.myCat || { view: 'view', nature: 'nature', heritage: 'heritage', wiki: 'heritage', picnic: 'pause', water: 'water', horsewater: 'water', equestrian: 'stable', food: 'food' }[s.cat] || 'other', note: [s.kind, t.description].filter(Boolean).join(' – ') })],
    ]));
    if (idx < 60 && (s.name || !/water/.test(s.cat))) {
      const li = document.createElement('li');
      li.innerHTML = `<span>${emoji}</span><span class="grow"><b>${esc(s.name || s.kind)}</b><small>${esc([s.kind, km].filter(Boolean).join(' · '))}</small></span>`;
      li.querySelector('.grow').addEventListener('click', () => { map.setView([s.lat, s.lng], Math.max(map.getZoom(), 15)); m.openPopup(); });
      ul.append(li);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Démarrage                                                           */
/* ------------------------------------------------------------------ */
applySettingsToUI();
setMode(state.mode);
renderMyPois();
if (state.route) showRoute(state.route, false);
showPlan(!state.route);
updateRouteBtn();
setSnap('half');

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

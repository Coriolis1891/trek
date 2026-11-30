// Ajoute (ou retire) un parcours de la communauté à partir d'une « issue » GitHub.
// Lancé par .github/workflows/community.yml. Le tracé est dans un bloc ```parcours … ``` du message,
// au format « trek1:… » produit par l'application (bouton « 👥 Publier »).
// Aucune donnée de l'issue n'est passée au shell : tout est lu depuis le fichier d'évènement.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const FILE = 'community/parcours.json';
const ACTIVITIES = ['course', 'rando', 'trek'];
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const ev = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const issue = ev.issue;
const labels = (issue.labels || []).map((l) => l.name);
const id = `gh-${issue.number}`;

const output = (k, v) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
const reply = (text) => writeFileSync('comment.md', text);
const db = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { version: 1, parcours: [] };
const save = () => { db.updated = new Date().toISOString(); writeFileSync(FILE, JSON.stringify(db, null, 2) + '\n'); };

function decodeLine(str) {
  const out = [], v = [0, 0, 0];
  let i = 0;
  while (i < str.length) {
    for (let k = 0; k < 3; k++) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      v[k] += res & 1 ? ~(res >> 1) : res >> 1;
    }
    out.push([v[0] / 1e5, v[1] / 1e5, v[2]]);
  }
  return out;
}
const rad = (d) => d * Math.PI / 180;
const hav = (a, b) => {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371e3 * Math.asin(Math.sqrt(h));
};
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// Retrait demandé par le propriétaire du dépôt (étiquette « retiré »)
if (ev.action === 'labeled' && ev.label?.name === 'retiré') {
  const n = db.parcours.length;
  db.parcours = db.parcours.filter((p) => p.id !== id);
  if (db.parcours.length !== n) { save(); output('result', 'removed'); reply('🗑️ Ce parcours a été retiré de la liste de la communauté.'); }
  else output('result', 'none');
  process.exit(0);
}

const m = /```parcours\s*\n\s*(trek1:[A-Za-z0-9_-]+)\s*\n\s*```/.exec(issue.body || '');
if (!m) { output('result', 'none'); process.exit(0); }

let p;
try {
  const s = m[1].slice(6);
  const bytes = Buffer.from(s.slice(1), 'base64url');
  p = JSON.parse(s[0] === 'z' ? inflateRawSync(bytes, { maxOutputLength: 200000 }).toString('utf8') : bytes.toString('utf8'));
  if (p.v !== 1 || typeof p.l !== 'string' || p.l.length > 20000) throw new Error('format');
  const pts = decodeLine(p.l);
  if (pts.length < 2 || pts.length > 3000) throw new Error('nombre de points');
  if (pts.some(([la, lo, e]) => !(Math.abs(la) <= 90 && Math.abs(lo) <= 180 && Math.abs(e) < 9000))) throw new Error('coordonnées');
  let km = 0, up = 0, ref = pts[0][2];
  for (let i = 1; i < pts.length; i++) {
    km += hav(pts[i - 1], pts[i]);
    const e = pts[i][2];
    if (e < ref) ref = e; else if (e - ref > 4) { up += e - ref; ref = e; }
  }
  if (km < 300 || km > 1500e3) throw new Error('longueur');
  p.pts = pts; p.km = Math.round(km / 100) / 10; p.up = p.e ? Math.round(up) : 0;
} catch (e) {
  output('result', 'invalid');
  reply(`⚠️ Le tracé de ce message n'a pas pu être lu (${e.message}). Publiez-le à nouveau depuis l'application, sans modifier le bloc « parcours ».`);
  process.exit(0);
}

const trusted = TRUSTED.includes(issue.author_association) || labels.includes('validé');
if (!trusted) {
  output('result', 'pending');
  reply(`Merci pour ce parcours ! 🙌 Il sera visible dans l'onglet « 🌍 Découvrir → 👥 Communauté » dès qu'il aura été vérifié (${String(p.km).replace(".", ",")} km).`);
  process.exit(0);
}

const lat = p.pts.map((q) => q[0]), lng = p.pts.map((q) => q[1]);
const entry = {
  id,
  name: clean(p.n, 80) || `Parcours ${issue.number}`,
  activity: ACTIVITIES.includes(p.a) ? p.a : 'rando',
  author: clean(p.au, 30) || clean(issue.user?.login, 30) || 'anonyme',
  date: (issue.created_at || new Date().toISOString()).slice(0, 10),
  desc: clean(p.d, 400),
  km: p.km,
  up: p.up,
  loop: p.k ? 1 : 0,
  ele: p.e ? 1 : 0,
  bbox: [Math.min(...lat), Math.min(...lng), Math.max(...lat), Math.max(...lng)].map((v) => Math.round(v * 1e4) / 1e4),
  line: p.l,
  issue: issue.number,
};
db.parcours = db.parcours.filter((x) => x.id !== id);
db.parcours.unshift(entry);
save();
output('result', 'added');
reply(`✅ Merci ! « ${entry.name} » (${String(entry.km).replace(".", ",")} km, ${entry.up} m D+) est publié : il apparaît dans l'onglet « 🌍 Découvrir → 👥 Communauté » de l'application d'ici quelques minutes.\n\nPour le retirer plus tard, ajoutez l'étiquette « retiré » à ce message.`);

// Ma Caisse : serveur pour Railway. Il sert l'application, gère les comptes, garde les données et envoie les notifications.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const { Pool } = require('pg'), webpush = require('web-push');
const E = process.env, PORT = E.PORT || 3000, JOUR = 864e5;
const SITE = (E.PUBLIC_URL || (E.RAILWAY_PUBLIC_DOMAIN ? 'https://' + E.RAILWAY_PUBLIC_DOMAIN : '')).replace(/\/$/, '');
const MAIL = !!(E.BREVO_API_KEY && E.MAIL_EXPEDITEUR && SITE);
const db = E.DATABASE_URL ? new Pool({ connectionString: E.DATABASE_URL, max: 8, ssl: /\.rlwy\.net/.test(E.DATABASE_URL) ? { rejectUnauthorized: false } : undefined }) : null;
db?.on('error', e => console.error('Base :', e.message));
let vapid = null, pret = false;

/* ---------- Base de données ---------- */
const SCHEMA = `
create table if not exists utilisateurs (id uuid primary key, email text unique not null, mdp text not null, infos jsonb not null default '{}', cree timestamptz not null default now());
create table if not exists sessions (jeton text primary key, user_id uuid not null references utilisateurs on delete cascade, expire timestamptz not null);
create table if not exists reinitialisations (jeton text primary key, user_id uuid not null references utilisateurs on delete cascade, expire timestamptz not null);
create table if not exists docs (user_id uuid not null references utilisateurs on delete cascade, id text not null, data jsonb not null, maj timestamptz not null default now(), primary key (user_id, id));
create table if not exists abonnements (endpoint text primary key, user_id uuid not null references utilisateurs on delete cascade, p256dh text not null, auth text not null);
create table if not exists notifs (user_id uuid not null references utilisateurs on delete cascade, cle text not null, quand timestamptz not null, texte text not null, envoye timestamptz, primary key (user_id, cle));
create table if not exists reglages (cle text primary key, valeur jsonb not null);
create index if not exists notifs_a_envoyer on notifs (quand) where envoye is null;
create index if not exists abonnements_user on abonnements (user_id);
create or replace function jfusion(a jsonb, b jsonb) returns jsonb language sql immutable as $$
  select case when jsonb_typeof(a) = 'object' and jsonb_typeof(b) = 'object' then
    a || coalesce((select jsonb_object_agg(k, case when a ? k then jfusion(a -> k, v) else v end) from jsonb_each(b) as x(k, v)), '{}'::jsonb)
  else b end $$;`;
const demarrerBase = async () => {
  if (!db) return console.error('DATABASE_URL est absente : ajoutez PostgreSQL et la variable DATABASE_URL dans Railway.');
  for (let i = 1; ; i++) try {
    await db.query(SCHEMA);
    // Les clés de notification sont créées une seule fois et gardées dans la base
    await db.query('insert into reglages values ($1, $2) on conflict do nothing', ['vapid', JSON.stringify(webpush.generateVAPIDKeys())]);
    vapid = (await db.query("select valeur from reglages where cle = 'vapid'")).rows[0].valeur;
    const c = (E.CONTACT_EMAIL || '').trim();
    webpush.setVapidDetails(/^[^\s@:]+@[^\s@]+\.[^\s@]+$/.test(c) ? 'mailto:' + c : SITE.startsWith('https://') ? SITE : 'https://example.com', vapid.publicKey, vapid.privateKey);
    pret = true; console.log('Base prête.'); return;
  } catch (e) { console.error(`Base pas encore prête (essai ${i}) :`, e.message); await new Promise(r => setTimeout(r, Math.min(15000, 1000 * i))) }
};

/* ---------- Mots de passe et sessions ---------- */
const empreinte = s => crypto.createHash('sha256').update(s).digest('hex'), alea = () => crypto.randomBytes(32).toString('base64url');
let enCours = 0; const queue = [];
const scrypt = async (m, sel) => { if (enCours >= 2) await new Promise(r => queue.push(r)); enCours++; try { return await new Promise((ok, ko) => crypto.scrypt(m.normalize('NFKC'), sel, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? ko(e) : ok(k))) } finally { enCours--; queue.shift()?.() } };
const hacher = async m => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(m, s)).toString('hex') };
const FAUX = '00'.repeat(16) + ':' + '00'.repeat(64);
const verifier = async (m, h) => { const [s, k] = h.split(':'); return crypto.timingSafeEqual(await scrypt(m, Buffer.from(s, 'hex')), Buffer.from(k, 'hex')) };
const COOKIE = '__Host-caisse', poserCookie = (res, v, age) => res.setHeader('Set-Cookie', `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`);
const ouvrirSession = async (res, id) => { const j = alea(); await db.query("insert into sessions values ($1, $2, now() + interval '90 days')", [empreinte(j), id]); poserCookie(res, j, 90 * 86400) };
const jetonDe = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
const quiEst = async (req, res) => {
  const j = jetonDe(req); if (!j) return null; const e = empreinte(j);
  const u = (await db.query('select u.*, s.expire from sessions s join utilisateurs u on u.id = s.user_id where s.jeton = $1 and s.expire > now()', [e])).rows[0]; if (!u) return null;
  if (u.expire - Date.now() < 60 * JOUR) { await db.query("update sessions set expire = now() + interval '90 days' where jeton = $1", [e]); poserCookie(res, j, 90 * 86400) }
  return u;
};
const public_ = u => ({ id: u.id, email: u.email, user_metadata: u.infos });

/* ---------- Limites contre les abus ---------- */
const compteurs = new Map();
const essais = (k, max, ms) => { const t = Date.now(), c = compteurs.get(k); if (!c || c.fin < t) { compteurs.set(k, { n: 1, fin: t + ms }); return } if (++c.n > max) throw err(429, 'trop_d_essais') };
setInterval(() => { const t = Date.now(); for (const [k, c] of compteurs) if (c.fin < t) compteurs.delete(k) }, 6e5).unref();
const err = (status, code) => Object.assign(Error(code), { status, code });
const txt = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const infosDe = b => Object.fromEntries([['prenom', 50], ['nom', 50], ['tel', 25], ['pays', 50], ['ville', 50], ['devise', 3], ['locale', 3], ['langue', 2]].filter(([k]) => typeof b?.[k] === 'string').map(([k, n]) => [k, txt(b[k], n)]));
const mdpOk = m => { if (typeof m !== 'string' || m.length < 8 || m.length > 200) throw err(400, 'mdp_court'); return m };
const idOk = v => { if (typeof v !== 'string' || !/^[\w-]{1,200}$/.test(v)) throw err(400, 'demande_invalide'); return v };
const objOk = v => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw err(400, 'demande_invalide'); return JSON.stringify(v) };
const pousseOk = u => { try { const x = new URL(u); return u.length < 1000 && x.protocol === 'https:' && !x.port && /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/.test(x.hostname) } catch { return false } };

/* ---------- API ---------- */
const PUB = {
  'GET /api/config': async () => ({ vapid: vapid?.publicKey || '', contact: E.CONTACT_EMAIL || '', mail: MAIL }),
  async 'POST /api/inscription'(b, { res, ip }) {
    const email = txt(b.email, 200).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw err(400, 'email_invalide'); mdpOk(b.mdp); essais('i' + ip, 30, 36e5);
    const id = crypto.randomUUID(), r = await db.query('insert into utilisateurs (id, email, mdp, infos) values ($1, $2, $3, $4) on conflict (email) do nothing', [id, email, await hacher(b.mdp), JSON.stringify(infosDe(b.infos))]);
    if (!r.rowCount) throw err(409, 'email_pris'); await ouvrirSession(res, id); return { ok: true };
  },
  async 'POST /api/connexion'(b, { res, ip }) {
    const email = txt(b.email, 200).toLowerCase(), m = typeof b.mdp === 'string' ? b.mdp.slice(0, 200) : ''; essais('c' + ip, 60, 9e5); essais('c' + ip + email, 8, 9e5);
    const u = (await db.query('select * from utilisateurs where email = $1', [email])).rows[0], bon = await verifier(m, u?.mdp || FAUX);
    if (!u || !bon) throw err(400, 'identifiants'); compteurs.delete('c' + ip + email); await ouvrirSession(res, u.id); return { ok: true };
  },
  async 'POST /api/oubli'(b, { ip }) {
    if (!MAIL) throw err(503, 'mail_absent'); const email = txt(b.email, 200).toLowerCase(); essais('o' + ip, 20, 36e5); essais('o' + email, 3, 36e5);
    const u = (await db.query('select id from utilisateurs where email = $1', [email])).rows[0];
    if (u) { const j = alea(); await db.query("insert into reinitialisations values ($1, $2, now() + interval '1 hour')", [empreinte(j), u.id]); const l = `${SITE}/#mdp=${j}`;
      fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': E.BREVO_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ sender: { name: 'Ma Caisse', email: E.MAIL_EXPEDITEUR }, to: [{ email }], subject: 'Ma Caisse : nouveau mot de passe', textContent: `Pour choisir un nouveau mot de passe, ouvrez ce lien (valable une heure) :\n${l}\n\nSi vous n'avez rien demandé, ignorez ce message.\n\nTo choose a new password, open the link above (valid for one hour).` }) }).then(async r => r.ok || console.error('E-mail refusé :', r.status, await r.text())).catch(e => console.error('E-mail :', e.message)) }
    return { ok: true };
  },
  async 'POST /api/reinitialiser'(b, { res, ip }) {
    essais('r' + ip, 20, 36e5); mdpOk(b.mdp); const r = (await db.query('delete from reinitialisations where jeton = $1 and expire > now() returning user_id', [empreinte(txt(b.jeton, 100))])).rows[0]; if (!r) throw err(400, 'lien_expire');
    await db.query('update utilisateurs set mdp = $1 where id = $2', [await hacher(b.mdp), r.user_id]); await db.query('delete from sessions where user_id = $1', [r.user_id]); await db.query('delete from reinitialisations where user_id = $1', [r.user_id]); await ouvrirSession(res, r.user_id); return { ok: true };
  }
};
const PRIV = {
  'GET /api/moi': async (b, { u }) => public_(u),
  'PUT /api/moi': async (b, { u }) => public_((await db.query('update utilisateurs set infos = infos || $1 where id = $2 returning *', [JSON.stringify(infosDe(b)), u.id])).rows[0]),
  async 'PUT /api/mdp'(b, { u, req }) { mdpOk(b.nouveau); essais('m' + u.id, 8, 9e5); if (!await verifier(String(b.ancien || '').slice(0, 200), u.mdp)) throw err(400, 'ancien_mdp'); await db.query('update utilisateurs set mdp = $1 where id = $2', [await hacher(b.nouveau), u.id]); await db.query('delete from sessions where user_id = $1 and jeton <> $2', [u.id, empreinte(jetonDe(req))]); return { ok: true } },
  async 'POST /api/verifier'(b, { u }) { essais('m' + u.id, 8, 9e5); if (!await verifier(String(b.mdp || '').slice(0, 200), u.mdp)) throw err(400, 'ancien_mdp'); compteurs.delete('m' + u.id); return { ok: true } },
  async 'POST /api/deconnexion'(b, { req, res }) { await db.query('delete from sessions where jeton = $1', [empreinte(jetonDe(req))]); poserCookie(res, '', 0); return { ok: true } },
  async 'POST /api/supprimer-compte'(b, { u, res }) { essais('m' + u.id, 8, 9e5); if (!await verifier(String(b.mdp || '').slice(0, 200), u.mdp)) throw err(400, 'ancien_mdp'); await db.query('delete from utilisateurs where id = $1', [u.id]); poserCookie(res, '', 0); return { ok: true } },
  'GET /api/docs': async (b, { u }) => (await db.query('select id, data from docs where user_id = $1', [u.id])).rows,
  async 'POST /api/docs'(b, { u }) {
    const id = idOk(b.id); if (b.op === 'del') { await db.query('delete from docs where user_id = $1 and id = $2', [u.id, id]); return { ok: true } }
    const d = objOk(b.v); if (d.length > 9e5) throw err(413, 'trop_gros');
    if ((await db.query('select count(*)::int n from docs where user_id = $1', [u.id])).rows[0].n > 5000) throw err(413, 'trop_de_fiches');
    await db.query(`insert into docs as d (user_id, id, data) values ($1, $2, $3) on conflict (user_id, id) do update set data = ${b.op === 'patch' ? 'jfusion(d.data, excluded.data)' : 'excluded.data'}, maj = now()`, [u.id, id, d]); return { ok: true };
  },
  async 'POST /api/abonner'(b, { u }) { if (!pousseOk(b.endpoint) || !/^[\w-]{80,100}=*$/.test(b.keys?.p256dh) || !/^[\w-]{16,40}=*$/.test(b.keys?.auth)) throw err(400, 'demande_invalide'); await db.query('insert into abonnements values ($1, $2, $3, $4) on conflict (endpoint) do update set user_id = $2, p256dh = $3, auth = $4', [b.endpoint, u.id, b.keys.p256dh, b.keys.auth]); return { ok: true } },
  async 'POST /api/desabonner'(b, { u }) { await db.query('delete from abonnements where endpoint = $1 and user_id = $2', [String(b.endpoint), u.id]); return { ok: true } },
  async 'POST /api/planifier'(b, { u }) {
    if (!Array.isArray(b.l)) throw err(400, 'demande_invalide'); const l = b.l.slice(0, 200).filter(x => x && typeof x.cle === 'string' && !isNaN(Date.parse(x.quand)) && typeof x.texte === 'string').map(x => ({ cle: x.cle.slice(0, 200), quand: new Date(x.quand).toISOString(), texte: x.texte.slice(0, 400) }));
    const c = await db.connect(); try { await c.query('begin'); await c.query("delete from notifs where user_id = $1 and (envoye is null and cle not like 'test-%' or envoye < now() - interval '60 days')", [u.id]); await c.query('insert into notifs (user_id, cle, quand, texte) select $1, x.cle, x.quand, x.texte from jsonb_to_recordset($2::jsonb) as x(cle text, quand timestamptz, texte text) on conflict do nothing', [u.id, JSON.stringify(l)]); await c.query('commit') } catch (e) { await c.query('rollback'); throw e } finally { c.release() } return { ok: true };
  },
  async 'POST /api/essai'(b, { u }) { essais('t' + u.id, 10, 36e5); await db.query("insert into notifs values ($1, $2, now() + interval '20 seconds', $3)", [u.id, 'test-' + Date.now(), txt(b.texte, 200) || 'Ma Caisse']); return { ok: true } }
};

/* ---------- Envoi des notifications, toutes les 20 secondes ---------- */
let envoi = false;
const envoyer = async () => {
  if (!pret || envoi) return; envoi = true;
  try {
    const l = (await db.query("with d as (update notifs set envoye = now() where envoye is null and quand <= now() and quand > now() - interval '12 hours' returning user_id, cle, texte) select a.*, d.cle, d.texte from d join abonnements a on a.user_id = d.user_id")).rows;
    for (let i = 0; i < l.length; i += 20) await Promise.all(l.slice(i, i + 20).map(async n => { if (!pousseOk(n.endpoint)) return; try { await webpush.sendNotification({ endpoint: n.endpoint, keys: { p256dh: n.p256dh, auth: n.auth } }, JSON.stringify({ titre: 'Ma Caisse', texte: n.texte, cle: n.cle }), { TTL: 43200, urgency: 'high', timeout: 10000 }) } catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await db.query('delete from abonnements where endpoint = $1', [n.endpoint]); else console.error('Notification :', e.statusCode || '', e.message) } }));
    if (l.length) console.log(`${l.length} notification(s) traitée(s).`);
  } catch (e) { console.error('Envoi :', e.message) } envoi = false;
};
setInterval(envoyer, 20000);
setInterval(() => pret && db.query('delete from sessions where expire < now()').then(() => db.query('delete from reinitialisations where expire < now()')).catch(() => { }), 6 * 36e5);

/* ---------- Fichiers de l'application (liste fermée) ---------- */
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', png: 'image/png', webmanifest: 'application/manifest+json' }, FICH = {};
for (const f of ['index.html', 'app.js', 'sw.js', 'manifest.webmanifest', 'icone-192.png', 'icone-512.png', 'badge.png', 'confidentialite.html']) { const c = fs.readFileSync(path.join(__dirname, f)), x = f.split('.').pop(); FICH['/' + f] = { c, z: x === 'png' ? null : zlib.gzipSync(c), t: TYPES[x], e: '"' + crypto.createHash('sha1').update(c).digest('hex') + '"' } }
FICH['/'] = FICH['/index.html'];
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' https://open.er-api.com https://fonts.googleapis.com https://fonts.gstatic.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const corps = req => new Promise((ok, ko) => { let n = 0; const l = []; req.on('data', d => { n += d.length; if (n > 1e6) { ko(err(413, 'trop_gros')); req.destroy() } else l.push(d) }); req.on('end', () => { try { const t = Buffer.concat(l).toString(); ok(t ? JSON.parse(t) : {}) } catch { ko(err(400, 'demande_invalide')) } }); req.on('error', ko) });
const serveur = http.createServer(async (req, res) => {
  const p = req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Content-Security-Policy', CSP); res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) };
  try {
    if (p === '/sante') return json(200, { ok: true, base: pret });
    if (p.startsWith('/api/')) {
      const k = req.method + ' ' + p, F = PUB[k] || PRIV[k]; if (!F) return json(404, { code: 'inconnu' }); if (!pret) return json(503, { code: db ? 'base_en_demarrage' : 'base_absente' });
      if (req.method !== 'GET' && req.headers['x-caisse'] !== '1') return json(403, { code: 'refuse' }); // bloque les demandes venant d'autres sites
      const ip = req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress, u = PRIV[k] ? await quiEst(req, res) : null; if (PRIV[k] && !u) return json(401, { code: 'session' });
      const b = req.method === 'GET' ? {} : await corps(req); return json(200, await F(b && typeof b === 'object' ? b : {}, { req, res, ip, u }));
    }
    const f = FICH[p]; if (!f || req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Page introuvable') }
    const h = { 'Content-Type': f.t, ETag: f.e, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' }; if (req.headers['if-none-match'] === f.e) { res.writeHead(304, h); return res.end() }
    const gz = f.z && /gzip/.test(req.headers['accept-encoding'] || ''); if (gz) h['Content-Encoding'] = 'gzip'; res.writeHead(200, h); res.end(gz ? f.z : f.c);
  } catch (e) { if (!e.status) console.error(k_(req), e); if (!res.headersSent) json(e.status || 500, { code: e.code && e.status ? e.code : 'erreur' }); else res.end() }
});
const k_ = r => r.method + ' ' + r.url.split('?')[0];
serveur.listen(PORT, () => console.log('Ma Caisse écoute sur le port ' + PORT)); demarrerBase();
process.on('SIGTERM', () => serveur.close(() => process.exit(0)));

// Ma Caisse, version publique : comptes, données hors ligne, cours automatiques et notifications.
(() => {
let C = { vapid: '', contact: '', mail: false }; const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lire = k => { try { return localStorage.getItem(k) } catch { return null } }, garder = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch { } };
const en = () => lire('caisse-lang') === 'en', L = (f, e) => en() ? e : f;
// Appels au serveur : { data, error, status }
const api = async (m, p, b) => { try { const r = await fetch('/api/' + p, { method: m, headers: { 'x-caisse': '1', ...(b ? { 'Content-Type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined, credentials: 'same-origin' }), j = await r.json().catch(() => ({ code: 'erreur' })); return r.ok ? { data: j, error: null, status: r.status } : { data: null, error: { code: j.code, message: j.code, status: r.status }, status: r.status } } catch (e) { return { data: null, error: { code: '', message: 'network', status: 0 }, status: 0 } } };
const exiger = async (...a) => { const { data, error } = await api(...a); if (error) throw error; return data };

/* ---------- Copie locale (IndexedDB) ---------- */
let _bd; const bd = () => _bd ??= new Promise((ok, ko) => { const r = indexedDB.open('ma-caisse', 1); r.onupgradeneeded = () => { r.result.createObjectStore('docs'); r.result.createObjectStore('file', { autoIncrement: true }) }; r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error) });
const tx = async (m, mode, f) => { const d = await bd(); return new Promise((ok, ko) => { const t = d.transaction(m, mode), q = f(t.objectStore(m)); t.oncomplete = () => ok(q?.result); t.onerror = () => ko(t.error) }) };

/* ---------- Données : tout s'écrit d'abord sur l'appareil, puis part au serveur ---------- */
let uid = null, D = new Map(), attente = [], suivi = null, pret = false, occupe = false, erreurEnvoi = '';
const fusion = (a, b) => { const r = { ...a }; for (const k in b) r[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && r[k] && typeof r[k] === 'object' && !Array.isArray(r[k]) ? fusion(r[k], b[k]) : b[k]; return r };
const appliquer = (m, o) => { if (o.op === 'del') m.delete(o.id); else m.set(o.id, o.op === 'set' ? o.v : fusion(m.get(o.id) || {}, o.v)) };
let retenir = false; const emettre = () => { if (suivi && pret && !retenir) suivi({ docs: [...D].map(([id, v]) => ({ id, exists: true, data: () => v })), metadata: { fromCache: false, hasPendingWrites: false } }) };
const sauverLocal = () => tx('docs', 'readwrite', s => s.put([...D], uid)).catch(() => { });
const ecrire = async o => { o.uid = uid; o = JSON.parse(JSON.stringify(o)); appliquer(D, o); try { o.n = await tx('file', 'readwrite', s => s.add(o)) } catch { } attente.push(o); sauverLocal(); emettre(); synchro() };
const envoyer = o => api('POST', 'docs', { op: o.op, id: o.id, v: o.v });
let encore = false;
const synchro = async (relire = false) => {
  if (occupe) { encore = encore || relire || 'file'; return } occupe = true;
  try {
    while (attente.length) {
      const o = attente[0], { error, status } = await envoyer(o);
      if (error) { if (status >= 400 && status < 500 && ![401, 403, 404, 408, 429].includes(status)) { erreurEnvoi = error.message; console.error('Refusé par le serveur', error) } else throw Object.assign(error, { status }) }
      attente.shift(); if (o.n !== undefined) tx('file', 'readwrite', s => s.delete(o.n)).catch(() => { });
    }
    if (relire || !pret) {
      const { data, error } = await api('GET', 'docs'); if (error) throw error; const m = new Map(data.map(x => [x.id, x.data]));
      for (const o of attente) appliquer(m, o);
      const change = !pret || JSON.stringify([...m].sort()) !== JSON.stringify([...D].sort()); D = m; pret = true; if (change) { sauverLocal(); emettre() }
    }
    etat(erreurEnvoi ? L('Une modification a été refusée par le serveur.', 'The server refused one change.') : '');
  } catch (x) { const perdue = x?.status === 401; if (perdue && !ecran) montrer('entrer', L('Votre session a expiré. Reconnectez-vous : vos données sont conservées.', 'Your session has expired. Sign in again: your data is kept.')); etat(L('Hors connexion : vos ajouts sont gardés sur cet appareil et partiront au retour du réseau.', 'Offline: your changes are kept on this device and will be sent when the network is back.')) }
  occupe = false; if (encore) { const r = encore === true; encore = false; synchro(r) }
};
const etat = t => { let e = $('#etat-net'); if (!e) { e = document.createElement('div'); e.id = 'etat-net'; e.setAttribute('role', 'status'); $('header').after(e) } e.textContent = t; e.hidden = !t };
const fiche = id => ({ id, get: async () => ({ id, exists: D.has(id), data: () => D.get(id), metadata: { fromCache: false } }), set: v => ecrire({ op: 'set', id, v }), update: v => ecrire({ op: 'patch', id, v }), delete: () => ecrire({ op: 'del', id }) });
const DB = { collection: () => ({ doc: fiche, onSnapshot(f) { suivi = f; ouvrirDonnees(); return () => suivi = null } }) };
const ouvrirDonnees = async () => {
  try { const c = await tx('docs', 'readonly', s => s.get(uid)); const n = await tx('file', 'readonly', s => s.getAllKeys()), t = await tx('file', 'readonly', s => s.getAll()); attente = t.map((o, i) => ({ ...o, n: n[i] })).filter(o => o.uid === uid); if (c) { D = new Map(c); for (const o of attente) appliquer(D, o); pret = true; emettre() } } catch { }
  retenir = !pret; await synchro(true); if (pret) await premierProfil().catch(() => { }); retenir = false; emettre();
};
// Première connexion : langue et devises choisies à l'inscription
const premierProfil = async () => {
  if (D.has('profil-moi') || !navigator.onLine) return; const { data } = await api('GET', 'moi'), m = data?.user_metadata; if (!m) return;
  const dev = m.devise || 'XAF'; if (m.langue) garder('caisse-lang', m.langue);
  await ecrire({ op: 'set', id: 'profil-moi', v: { t: 'profil', id: 'moi', lang: m.langue || 'fr', dev, base: dev, fx: 1, ...(m.locale && m.locale !== dev ? { loc: m.locale } : {}) } });
};

/* ---------- Cours des devises : mis à jour tout seul une fois par jour ---------- */
let TX = null; try { TX = JSON.parse(lire('caisse-cours')) } catch { }
const cfa = x => x === 'XAF' || x === 'XOF';
window.COURS = (a, b) => { if (a === b || cfa(a) && cfa(b)) return 1; const e = x => x === 'EUR' ? 1 : cfa(x) ? 655.957 : TX?.r?.[x]; const p = e(a), q = e(b); return p > 0 && q > 0 ? q / p : 0 };
window.COURS_DATE = () => TX ? new Date(TX.d * 1000).toLocaleDateString(en() ? 'en-GB' : 'fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
let coursEnCours = false;
const majCours = async () => {
  if (coursEnCours || TX && Date.now() < TX.s || !navigator.onLine) return; coursEnCours = true;
  try { const j = await (await fetch('https://open.er-api.com/v6/latest/EUR')).json(); if (j.result === 'success' && j.rates?.USD > 0) { TX = { r: j.rates, d: j.time_last_update_unix, s: Math.max(j.time_next_update_unix * 1000, Date.now() + 36e5) }; garder('caisse-cours', JSON.stringify(TX)); window.CAISSE?.rendre() } } catch { } coursEnCours = false;
};

/* ---------- Notifications ---------- */
const possible = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, iOS = /iP(hone|ad|od)/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
let abo = null; const octets = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const activer = async () => {
  if (await Notification.requestPermission() !== 'granted') throw Error(L('Les notifications sont bloquées. Autorisez-les dans les réglages du navigateur pour ce site.', 'Notifications are blocked. Allow them for this site in your browser settings.'));
  const r = await navigator.serviceWorker.ready; abo = await r.pushManager.getSubscription() || await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: octets(C.vapid) }); await relier()
};
const relier = async () => { if (abo && uid) await exiger('POST', 'abonner', abo.toJSON()) };
const couper = async () => { if (!abo) return; const e = abo.endpoint; await abo.unsubscribe(); abo = null; if (uid) await api('POST', 'desabonner', { endpoint: e }) };
let tp, dernier = '';
window.PLANIFIER = () => { clearTimeout(tp); tp = setTimeout(async () => { if (!uid || !pret || !abo || !window.CAISSE || !navigator.onLine) return; const l = window.CAISSE.futurs(), s = JSON.stringify(l); if (s === dernier) return; const { error } = await api('POST', 'planifier', { l }); if (!error) dernier = s }, 2500) };

/* ---------- Installation ---------- */
let invite = null; addEventListener('beforeinstallprompt', e => { e.preventDefault(); invite = e; window.CAISSE?.rendre() }); addEventListener('appinstalled', () => { invite = null; window.CAISSE?.rendre() });
const installee = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;

let moiU = null;
window.PRENOM = () => moiU?.user_metadata?.prenom || lire('caisse-prenom') || '';

/* ---------- Verrou : empreinte ou visage du téléphone ---------- */
// L'empreinte et le visage ne quittent jamais l'appareil : le téléphone répond seulement « c'est bien lui ».
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let bioOk = false, ferme = false, bioEnCours = false, sorti = 0, ouvrirVerrou = null;
const verrou = () => { try { const x = JSON.parse(lire('caisse-verrou')); return x && x.uid === uid ? x : null } catch { return null } };
if (window.PublicKeyCredential && isSecureContext) PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().then(x => { bioOk = x; window.CAISSE?.rendre() }).catch(() => { });
const alea = n => crypto.getRandomValues(new Uint8Array(n));
const poserVerrou = async () => {
  bioEnCours = true; try {
    const c = await navigator.credentials.create({ publicKey: { challenge: alea(32), rp: { name: 'Ma Caisse' }, user: { id: new TextEncoder().encode(uid), name: moiU?.email || 'Ma Caisse', displayName: PRENOM() || 'Ma Caisse' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000, attestation: 'none' } });
    garder('caisse-verrou', JSON.stringify({ uid, id: b64(c.rawId), delai: 1 }));
  } finally { bioEnCours = false }
};
const demanderEmpreinte = async () => {
  if (bioEnCours) return false; bioEnCours = true;
  try { const c = await navigator.credentials.get({ publicKey: { challenge: alea(32), allowCredentials: [{ type: 'public-key', id: octets(verrou().id), transports: ['internal'] }], userVerification: 'required', timeout: 60000 } }); return !!(new Uint8Array(c.response.authenticatorData)[32] & 4) }
  catch { return false } finally { bioEnCours = false }
};
const deverrouiller = () => { ferme = false; $('#verrou').hidden = true; $('#verrou').innerHTML = ''; if (!ecran) document.body.classList.remove('ferme'); ouvrirVerrou?.(); ouvrirVerrou = null };
const montrerVerrou = (mdpVisible = false, msg = '') => {
  let d = $('#verrou'); if (!d) { d = document.createElement('div'); d.id = 'verrou'; document.body.append(d) } ferme = true; document.body.classList.add('ferme'); d.hidden = false;
  d.innerHTML = `<div class="vbox"><img src="icone-192.png" alt="" width="84" height="84"><h1>${L('Ma Caisse est verrouillée', 'Ma Caisse is locked')}</h1><p class="mut">${L('Utilisez l’empreinte, le visage ou le code de votre appareil.', 'Use your device’s fingerprint, face or passcode.')}</p><p class="err" id="verr" role="alert">${esc(msg)}</p><button class="btn" data-c="deverrou">${L('Déverrouiller', 'Unlock')}</button>${mdpVisible ? `<form id="vform">${mdp('v-mdp', L('Mot de passe', 'Password'), 'current-password')}<button class="btn s" style="margin-top:4px">${L('Ouvrir avec le mot de passe', 'Open with password')}</button></form>` : `<button class="lien" data-c="parmdp">${L('Utiliser mon mot de passe', 'Use my password')}</button>`}</div>`;
};
const essayer = async () => { if (await demanderEmpreinte()) deverrouiller(); else if (ferme && $('#verr')) $('#verr').textContent = L('Non reconnu. Touchez Déverrouiller pour réessayer.', 'Not recognised. Tap Unlock to try again.') };
const attendreVerrou = () => verrou() ? new Promise(ok => { ouvrirVerrou = ok; montrerVerrou(); essayer() }) : Promise.resolve();
let aTenter = false; document.addEventListener('visibilitychange', () => {
  const x = verrou(); if (!x || bioEnCours) return;
  if (document.hidden) { aTenter = true; if (!ferme) { sorti = Date.now(); if (!x.delai) montrerVerrou() } return }
  if (!ferme && sorti && Date.now() - sorti >= x.delai * 6e4) montrerVerrou();
  if (ferme && aTenter) essayer(); aTenter = false; // une seule demande automatique par retour
});
document.addEventListener('submit', async e => { if (e.target.id !== 'vform') return; e.preventDefault(); const { error } = await api('POST', 'verifier', { mdp: $('#v-mdp').value }); if (!error) deverrouiller(); else if (error.status === 401) { garder('caisse-verrou', null); deverrouiller(); uid = null; montrer('entrer', ERR(error)) } else $('#verr').textContent = error.status ? ERR(error) : L('Sans Internet, utilisez l’empreinte ou le code du téléphone.', 'Without Internet, use the fingerprint or phone passcode.') });
document.addEventListener('change', e => { if (e.target.id === 'v-delai') { garder('caisse-verrou', JSON.stringify({ ...verrou(), delai: Number(e.target.value) })); dire(L('Enregistré.', 'Saved.')) } });
const blocVerrou = () => { const x = verrou(); return `<div class="lsp" style="margin-top:18px"><h3>${L('Ouvrir avec l’empreinte ou le visage', 'Open with fingerprint or face')}</h3>${!bioOk ? `<p class="mut pt">${L('Cet appareil ou ce navigateur ne le permet pas. Sur téléphone, réglez d’abord une empreinte ou un code de verrouillage, puis ouvrez l’application dans Chrome ou Safari.', 'This device or browser does not support it. On a phone, first set up a fingerprint or screen lock, then open the app in Chrome or Safari.')}</p>` : x ? `<label for="v-delai">${L('Verrouiller l’application', 'Lock the app')}<select id="v-delai">${[[0, L('Dès que je la quitte', 'As soon as I leave it')], [1, L('Après 1 minute', 'After 1 minute')], [5, L('Après 5 minutes', 'After 5 minutes')], [30, L('Après 30 minutes', 'After 30 minutes')]].map(([k, t]) => `<option value="${k}" ${k === x.delai ? 'selected' : ''}>${t}</option>`).join('')}</select></label><button class="btn s" data-c="sansverrou" style="margin-top:10px">${L('Désactiver', 'Turn off')}</button>` : `<p class="mut pt">${L('Votre téléphone vérifie que c’est bien vous. Rien n’est envoyé au serveur.', 'Your phone checks that it is you. Nothing is sent to the server.')}</p><button class="btn" data-c="avecverrou" style="margin-top:8px">${L('Activer', 'Turn on')}</button>`}</div>` };

/* ---------- Blocs affichés dans Paramètres ---------- */
window.BLOC_COMPTE = () => {
  const m = moiU?.user_metadata || {}, inst = installee() ? '' : `<div class="lsp" style="margin-top:18px"><h3>${L('Installer l’application', 'Install the app')}</h3><p class="mut pt">${iOS ? L('Dans Safari, touchez Partager, puis « Sur l’écran d’accueil ».', 'In Safari, tap Share, then “Add to Home Screen”.') : invite ? L('Elle s’ouvrira comme une vraie application, sur ce téléphone ou ce PC.', 'It will open like a real app, on this phone or PC.') : L('Dans le menu du navigateur (Chrome ou Edge), choisissez « Installer l’application ».', 'In the browser menu (Chrome or Edge), choose “Install app”.')}</p>${invite ? `<button class="btn" data-c="installer" style="margin-top:8px">${L('Installer', 'Install')}</button>` : ''}</div>`;
  return `<section style="margin-top:0"><div class="tete"><h2>${L('Mon compte', 'My account')}</h2></div>${uid ? `<ul class="li"><li class="ligne"><span>${L('Nom', 'Name')}</span><b>${esc([m.prenom, m.nom].filter(Boolean).join(' ') || '—')}</b></li><li class="ligne"><span>E-mail</span><b style="overflow-wrap:anywhere">${esc(moiU?.email || '')}</b></li><li class="ligne"><span>${L('Téléphone', 'Phone')}</span><b>${esc(m.tel || '—')}</b></li></ul><div class="fin" style="margin-top:10px"><button class="btn s" data-c="infos">${L('Modifier mes informations', 'Edit my details')}</button><button class="btn s" data-c="mdp">${L('Changer le mot de passe', 'Change password')}</button><button class="btn s" data-c="sortir">${L('Se déconnecter', 'Sign out')}</button><button class="btn d" data-c="effacer">${L('Supprimer mon compte', 'Delete my account')}</button></div>${blocVerrou()}` : `<button class="btn" data-c="entrer">${L('Se connecter ou créer un compte', 'Sign in or create an account')}</button>`}${inst}</section>`;
};
window.BLOC_NOTIF = () => {
  if (!uid) return ''; let t, b = '';
  if (!C.vapid) t = L('Les notifications ne sont pas encore configurées par l’administrateur.', 'Notifications have not been set up by the administrator yet.');
  else if (iOS && !installee()) t = L('Sur iPhone, installez d’abord l’application sur l’écran d’accueil, puis ouvrez-la depuis son icône.', 'On iPhone, first add the app to your Home Screen, then open it from its icon.');
  else if (!possible) t = L('Ce navigateur ne permet pas les notifications. Utilisez Chrome, Edge ou Firefox.', 'This browser does not support notifications. Use Chrome, Edge or Firefox.');
  else if (abo) { t = L('Les notifications arrivent sur cet appareil, même quand l’application est fermée.', 'Notifications reach this device even when the app is closed.'); b = `<button class="btn s" data-c="essai">${L('Envoyer un essai', 'Send a test')}</button><button class="btn s" data-c="couper">${L('Désactiver', 'Turn off')}</button>` }
  else { t = L('Recevez vos rappels même quand l’application est fermée.', 'Get your reminders even when the app is closed.'); b = `<button class="btn" data-c="activer">${L('Activer les notifications', 'Turn on notifications')}</button>` }
  return `<p class="mut pt" style="margin-bottom:8px">${t}</p>${b ? `<div class="fin" style="margin-bottom:14px">${b}</div>` : ''}`;
};

/* ---------- Connexion et inscription ---------- */
const PAYS = ['Cameroun', 'Bénin', 'Burkina Faso', 'Centrafrique', 'Congo', 'Côte d’Ivoire', 'Gabon', 'Guinée', 'Guinée équatoriale', 'Mali', 'Niger', 'Nigeria', 'RD Congo', 'Sénégal', 'Tchad', 'Togo', 'Belgique', 'Canada', 'France', 'Suisse', 'Autre'];
const DEVS = ['XAF', 'XOF', 'EUR', 'USD', 'GBP', 'CHF', 'CAD', 'NGN', 'GHS', 'GNF', 'CDF', 'MAD', 'ZAR', 'AED', 'CNY'];
const ERR = e => { const c = e?.code || '', m = e?.message || ''; if (!navigator.onLine || /fetch|network/i.test(m)) return L('Pas de connexion Internet. Réessayez quand le réseau revient.', 'No Internet connection. Try again when the network is back.');
  return ({ identifiants: L('E-mail ou mot de passe incorrect.', 'Wrong email or password.'), email_pris: L('Un compte existe déjà avec cet e-mail. Connectez-vous.', 'An account already exists with this email. Sign in.'), email_invalide: L('Cette adresse e-mail n’est pas valide.', 'This email address is not valid.'), mdp_court: L('Le mot de passe doit avoir au moins 8 caractères.', 'The password must have at least 8 characters.'), ancien_mdp: L('Le mot de passe actuel est incorrect.', 'The current password is wrong.'), lien_expire: L('Ce lien n’est plus valable. Demandez-en un nouveau.', 'This link is no longer valid. Ask for a new one.'), trop_d_essais: L('Trop d’essais. Attendez quelques minutes.', 'Too many attempts. Wait a few minutes.'), mail_absent: L('L’envoi d’e-mails n’est pas encore configuré. Contactez l’administrateur.', 'Email sending is not set up yet. Contact the administrator.'), base_absente: L('La base de données n’est pas reliée. Ajoutez DATABASE_URL dans Railway.', 'The database is not linked. Add DATABASE_URL in Railway.'), base_en_demarrage: L('Le serveur démarre. Réessayez dans une minute.', 'The server is starting. Try again in a minute.'), session: L('Votre session a expiré. Reconnectez-vous.', 'Your session has expired. Sign in again.') })[c] || L('L’opération n’a pas abouti. Réessayez.', 'That did not work. Try again.') };
const ch = (id, t, a = '', type = 'text', aide = '') => `<label for="${id}">${t}<input id="${id}" type="${type}" ${a}>${aide ? `<small>${aide}</small>` : ''}</label>`;
const mdp = (id, t, ac, aide) => `<label for="${id}">${t}<span class="oeil"><input id="${id}" type="password" autocomplete="${ac}" required ${ac === 'new-password' ? 'minlength="8"' : ''}><button type="button" data-c="voir" data-v="${id}">${L('Voir', 'Show')}</button></span>${aide ? `<small>${aide}</small>` : ''}</label>`;
const sel = (id, t, l, v, vide) => `<label for="${id}">${t}<select id="${id}">${vide ? `<option value="">${vide}</option>` : ''}${l.map(x => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`;
const ECRANS = {
  entrer: () => [L('Se connecter', 'Sign in'), ch('a-mail', 'E-mail', 'autocomplete="email" required', 'email') + mdp('a-mdp', L('Mot de passe', 'Password'), 'current-password'), L('Se connecter', 'Sign in'), [['creer', L('Créer un compte', 'Create an account')], ...(C.mail ? [['oubli', L('Mot de passe oublié', 'Forgot password')]] : [])]],
  creer: () => [L('Créer un compte', 'Create an account'), `<div class="pair">${ch('a-prenom', L('Prénom', 'First name'), 'autocomplete="given-name" maxlength="50" required')}${ch('a-nom', L('Nom', 'Last name'), 'autocomplete="family-name" maxlength="50" required')}</div>` + ch('a-mail', 'E-mail', 'autocomplete="email" required', 'email') + ch('a-tel', L('Téléphone', 'Phone'), 'autocomplete="tel" maxlength="25" placeholder="+237 …"', 'tel', L('Facultatif', 'Optional')) + `<div class="pair">${sel('a-pays', L('Pays', 'Country'), PAYS, 'Cameroun')}${ch('a-ville', L('Ville', 'City'), 'autocomplete="address-level2" maxlength="50"')}</div><div class="pair">${sel('a-dev', L('Devise principale', 'Main currency'), DEVS, 'XAF')}${sel('a-loc', L('Devise locale', 'Local currency'), DEVS, '', L('Aucune', 'None'))}</div>` + mdp('a-mdp', L('Mot de passe', 'Password'), 'new-password', L('8 caractères au minimum.', 'At least 8 characters.')) + mdp('a-mdp2', L('Confirmer le mot de passe', 'Confirm password'), 'new-password') + `<label class="cocher"><input type="checkbox" id="a-ok" required><span>${L('J’accepte la', 'I accept the')} <a href="confidentialite.html" target="_blank" rel="noopener">${L('politique de confidentialité', 'privacy policy')}</a></span></label>`, L('Créer mon compte', 'Create my account'), [['entrer', L('J’ai déjà un compte', 'I already have an account')]]],
  oubli: () => [L('Mot de passe oublié', 'Forgot password'), ch('a-mail', 'E-mail', 'autocomplete="email" required', 'email', L('Vous recevrez un lien pour choisir un nouveau mot de passe.', 'You will receive a link to choose a new password.')), L('Envoyer le lien', 'Send the link'), [['entrer', L('Retour', 'Back')]]],
  nouveau: () => [L('Nouveau mot de passe', 'New password'), (jetonMdp ? '' : `<input type="email" autocomplete="username" value="${esc(moiU?.email)}" hidden>` + mdp('a-anc', L('Mot de passe actuel', 'Current password'), 'current-password')) + mdp('a-mdp', L('Nouveau mot de passe', 'New password'), 'new-password', L('8 caractères au minimum.', 'At least 8 characters.')) + mdp('a-mdp2', L('Confirmer le mot de passe', 'Confirm password'), 'new-password'), L('Enregistrer', 'Save'), []],
  infos: () => { const m = moiU?.user_metadata || {}, v = x => `value="${esc(x || '')}"`; return [L('Mes informations', 'My details'), ch('a-prenom', L('Prénom', 'First name'), 'maxlength="50" required ' + v(m.prenom)) + ch('a-nom', L('Nom', 'Last name'), 'maxlength="50" required ' + v(m.nom)) + ch('a-tel', L('Téléphone', 'Phone'), 'maxlength="25" ' + v(m.tel), 'tel') + sel('a-pays', L('Pays', 'Country'), PAYS, m.pays) + ch('a-ville', L('Ville', 'City'), 'maxlength="50" ' + v(m.ville)), L('Enregistrer', 'Save'), []] },
  effacer: () => [L('Supprimer mon compte', 'Delete my account'), `<p>${L('Toutes vos données seront effacées du serveur et de cet appareil. C’est définitif. Faites d’abord une sauvegarde dans Paramètres si vous voulez les garder.', 'All your data will be erased from the server and this device. This is permanent. Make a backup in Settings first if you want to keep it.')}</p>` + mdp('a-mdp', L('Votre mot de passe, pour confirmer', 'Your password, to confirm'), 'current-password'), L('Supprimer définitivement', 'Delete permanently'), []]
};
let ecran = null;
const montrer = (k, msg = '', bon = false) => {
  ecran = k; let d = $('#porte'); if (!d) { d = document.createElement('div'); d.id = 'porte'; document.body.append(d) }
  const plein = !uid || !!jetonMdp || k === 'entrer', [t, h, b, l] = ECRANS[k]();
  document.body.classList.add('ferme');
  d.innerHTML = `<div class="pbox"><div class="ligne"><b class="marque"><img src="icone-192.png" alt="" width="40" height="40">Ma Caisse</b>${plein ? `<button class="lien" data-c="langue">${en() ? 'Français' : 'English'}</button>` : `<button class="lien" data-c="fermer">${L('Fermer', 'Close')}</button>`}</div><h1>${t}</h1><form id="pform" novalidate>${h}<p id="perr" class="${bon ? 'bon' : 'err'}" role="alert">${esc(msg)}</p><button class="btn ${k === 'effacer' ? 'dg' : ''}" id="pok">${b}</button></form><div class="plus-l">${l.map(x => `<button class="lien" data-c="aller" data-v="${x[0]}">${x[1]}</button>`).join('')}${plein && k !== 'nouveau' ? `<button class="lien" data-c="exemple">${L('Voir l’exemple sans compte', 'View the sample without an account')}</button>` : ''}</div></div>`;
  d.hidden = false; d.scrollTop = 0;
};
const cacher = () => { ecran = null; if (!ferme) document.body.classList.remove('ferme'); const d = $('#porte'); if (d) { d.hidden = true; d.innerHTML = '' } };
const v = id => $('#' + id)?.value.trim() || '';
const FAIRE = {
  async entrer() { await exiger('POST', 'connexion', { email: v('a-mail'), mdp: $('#a-mdp').value }); garder('caisse-mode', 'moi'); location.replace(location.pathname) },
  async creer() { memes(); await exiger('POST', 'inscription', { email: v('a-mail'), mdp: $('#a-mdp').value, infos: { prenom: v('a-prenom'), nom: v('a-nom'), tel: v('a-tel'), pays: v('a-pays'), ville: v('a-ville'), devise: v('a-dev'), locale: v('a-loc'), langue: en() ? 'en' : 'fr' } }); garder('caisse-mode', 'moi'); location.replace(location.pathname) },
  async oubli() { await exiger('POST', 'oubli', { email: v('a-mail') }); montrer('entrer', L('Si un compte existe avec cet e-mail, un lien vient d’être envoyé.', 'If an account exists with this email, a link has just been sent.'), true) },
  async nouveau() { memes(); if (jetonMdp) { await exiger('POST', 'reinitialiser', { jeton: jetonMdp, mdp: $('#a-mdp').value }); garder('caisse-mode', 'moi'); location.replace(location.pathname) } else { await exiger('PUT', 'mdp', { ancien: $('#a-anc').value, nouveau: $('#a-mdp').value }); cacher(); dire(L('Mot de passe changé.', 'Password changed.')) } },
  async infos() { moiU = await exiger('PUT', 'moi', { prenom: v('a-prenom'), nom: v('a-nom'), tel: v('a-tel'), pays: v('a-pays'), ville: v('a-ville') }); cacher(); window.CAISSE?.rendre() },
  async effacer() { await exiger('POST', 'supprimer-compte', { mdp: $('#a-mdp').value }); await quitter() }
};
const memes = () => { if ($('#a-mdp').value !== $('#a-mdp2').value) throw { mien: L('Les deux mots de passe sont différents.', 'The two passwords are different.') } };
const quitter = async () => { try { if (abo) await couper() } catch { } try { await tx('docs', 'readwrite', s => s.clear()); await tx('file', 'readwrite', s => s.clear()) } catch { } garder('caisse-uid', null); garder('caisse-mode', null); garder('caisse-verrou', null); garder('caisse-prenom', null); await api('POST', 'deconnexion'); location.replace(location.pathname) };
document.addEventListener('submit', async e => {
  if (e.target.id !== 'pform') return; e.preventDefault(); const er = $('#perr'), b = $('#pok'); er.className = 'err';
  const mal = [...e.target.elements].find(x => x.willValidate && !x.checkValidity());
  if (mal) { er.textContent = mal.type === 'checkbox' ? L('Acceptez la politique de confidentialité pour continuer.', 'Accept the privacy policy to continue.') : mal.validity.tooShort || mal.type === 'password' && mal.value ? L('Le mot de passe doit avoir au moins 8 caractères.', 'The password must have at least 8 characters.') : mal.validity.typeMismatch ? L('Cette adresse e-mail n’est pas valide.', 'This email address is not valid.') : L('Remplissez tous les champs obligatoires.', 'Fill in all required fields.'); mal.focus(); return }

  b.disabled = true; er.textContent = ''; try { await FAIRE[ecran]() } catch (x) { er.textContent = x.mien || ERR(x) } b.disabled = false
});
const dire = (t, ok) => { const e = $('#toast'); e.textContent = t; e.hidden = false; setTimeout(() => e.hidden = true, 6000) };
let demarre = null, sortie = 0;
document.addEventListener('click', async e => {
  const m = e.target.closest('[data-a=mode][data-v=moi]'); if (m && !uid) { e.stopImmediatePropagation(); return montrer('entrer') }
  const b = e.target.closest('[data-c]'); if (!b) return; const k = b.dataset.c;
  if (k === 'aller') montrer(b.dataset.v); else if (k === 'entrer') montrer('entrer'); else if (k === 'mdp') montrer('nouveau'); else if (k === 'infos' || k === 'effacer') montrer(k); else if (k === 'fermer') cacher();
  else if (k === 'voir') { const i = $('#' + b.dataset.v), o = i.type === 'password'; i.type = o ? 'text' : 'password'; b.textContent = o ? L('Cacher', 'Hide') : L('Voir', 'Show') }
  else if (k === 'langue') { garder('caisse-lang', en() ? 'fr' : 'en'); montrer(ecran) }
  else if (k === 'exemple') { garder('caisse-mode', 'demo'); cacher(); demarre?.() }
  else if (k === 'sortir') { if (attente.length && !sortie++) return dire(L('Des modifications ne sont pas encore envoyées. Reconnectez-vous à Internet, ou touchez encore pour quitter et les perdre.', 'Some changes have not been sent yet. Get back online, or tap again to sign out and lose them.')); await quitter() }
  else if (k === 'deverrou') essayer(); else if (k === 'parmdp') { montrerVerrou(true); $('#v-mdp').focus() }
  else if (k === 'avecverrou') { try { await poserVerrou(); dire(L('Activé. L’application demandera votre empreinte ou votre visage.', 'Turned on. The app will ask for your fingerprint or face.')) } catch { dire(L('Activation annulée ou refusée par le téléphone.', 'Cancelled or refused by the phone.')) } window.CAISSE?.rendre() }
  else if (k === 'sansverrou') { if (await demanderEmpreinte()) { garder('caisse-verrou', null); dire(L('Verrou désactivé.', 'Lock turned off.')) } else dire(L('Non reconnu : le verrou reste actif. Vous pouvez aussi vous déconnecter pour le retirer.', 'Not recognised: the lock stays on. You can also sign out to remove it.')); window.CAISSE?.rendre() }
  else if (k === 'installer') { await invite?.prompt(); invite = null }
  else if (k === 'activer' || k === 'couper' || k === 'essai') { b.disabled = true; try { if (k === 'activer') { await activer(); dernier = ''; window.PLANIFIER(); dire(L('Notifications activées.', 'Notifications turned on.')) } else if (k === 'couper') await couper(); else { await exiger('POST', 'essai', { texte: L('Les notifications fonctionnent sur cet appareil.', 'Notifications work on this device.') }); dire(L('Essai envoyé. Fermez l’application : la notification arrive en moins d’une minute.', 'Test sent. Close the app: the notification arrives in under a minute.')) } } catch (x) { dire(x.status !== undefined ? ERR(x) : x.message) } b.disabled = false; if (k !== 'essai') window.CAISSE?.rendre() }
}, true);

/* ---------- Démarrage ---------- */
const jetonMdp = location.hash.match(/^#mdp=([\w-]{20,})$/)?.[1] || ''; if (jetonMdp) history.replaceState(null, '', location.pathname);
const session = (async () => { const c = api('GET', 'config').then(r => { if (r.data) C = r.data }), { data, status } = await api('GET', 'moi'); await c; if (data) { moiU = data; garder('caisse-uid', data.id); garder('caisse-prenom', data.user_metadata?.prenom || null); return data.id } return status === 401 ? null : lire('caisse-uid') })().catch(() => lire('caisse-uid'));
window.claude = {
  use: async n => { if (n === 'downloads') return { save: async ({ filename, data }) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data])); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); return { status: 'saved' } } }; await session; return !uid ? null : n === 'db' ? DB : n === 'user' ? { id: async () => uid } : null },
  hot: { snapshot() { }, async ready(f) { let fait = false; demarre = () => { if (!fait) { fait = true; f({}) } }; uid = await session; if (jetonMdp) { montrer('nouveau'); return } if (uid) { if (!lire('caisse-mode')) garder('caisse-mode', 'moi'); await attendreVerrou(); demarre() } else if (lire('caisse-mode') === 'demo') demarre(); else montrer(lire('caisse-uid') ? 'entrer' : 'creer') } }
};
majCours(); setInterval(() => { majCours(); if (uid && !document.hidden) synchro(true) }, 12e4);
addEventListener('online', () => { majCours(); if (uid) synchro(true) }); document.addEventListener('visibilitychange', () => { if (!document.hidden) { majCours(); if (uid && pret) synchro(true) } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(async () => { const r = await navigator.serviceWorker.ready; abo = await r.pushManager?.getSubscription() || null; const ok = await session; if (abo && ok) { try { await relier() } catch { } window.PLANIFIER() } window.CAISSE?.rendre() }).catch(() => { });
})();

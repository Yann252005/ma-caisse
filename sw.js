// Fonctionnement hors connexion et réception des notifications
const V = 'caisse-3', BASE = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icone-192.png', 'icone-512.png', 'confidentialite.html'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(BASE)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(l => Promise.all(l.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), ici = u.origin === location.origin, police = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (e.request.method !== 'GET' || !ici && !police || ici && /^\/(api|sante)/.test(u.pathname)) return;
  const range = r => { if (r.ok) { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); } return r; };
  // Site : réseau d'abord pour avoir la dernière version. Polices : copie locale d'abord.
  e.respondWith(police ? caches.match(e.request).then(r => r || fetch(e.request).then(range))
    : fetch(e.request).then(range).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.titre || 'Ma Caisse', { body: d.texte || 'Vous avez un rappel.', icon: 'icone-192.png', badge: 'badge.png', tag: d.cle, vibrate: [120, 60, 120] }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => l.length ? l[0].focus() : self.clients.openWindow('./')));
});

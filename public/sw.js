// Retire the previous browser chat shell when an installed web client comes online.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('chatterbox-shell-')) await caches.delete(key);
  await self.clients.claim();
  for (const client of await self.clients.matchAll({type:'window'})) await client.navigate('/');
  await self.registration.unregister();
})()));

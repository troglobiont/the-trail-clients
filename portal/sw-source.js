const name='trail-athlete-shell-__BUILD__';
const files=['/portal.__BUILD__.js','/portal.__BUILD__.css','/icon-192.png','/icon-512.png'];
const offline=new Response('<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>THE.TRAIL</title><p>Нет связи. Подключись к интернету и открой кабинет снова.</p>',
  {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
self.addEventListener('install',event=>event.waitUntil(caches.open(name).then(cache=>cache.addAll(files))));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys
  .filter(key=>key.startsWith('trail-athlete-shell-')&&key!==name).map(key=>caches.delete(key))))));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if (url.origin!==self.location.origin || event.request.method!=='GET') return;
  if (event.request.mode==='navigate') event.respondWith(fetch(event.request,{cache:'no-store'}).catch(()=>offline.clone()));
  else if (files.includes(url.pathname) && !url.search)
    event.respondWith(caches.open(name).then(async cache=>await cache.match(event.request)||fetch(event.request)));
});

import {createServer} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {Readable} from 'node:stream';
import {readFile} from 'node:fs/promises';
import {createPortalApp} from '../app-server.mjs';

async function readMaybe(url) {
  try{return await readFile(url);}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}

export function servePortal({port=4179,host='127.0.0.1',publicOrigin,previewPassword,previewInbox,...config}){
  if (publicOrigin && (!/^https:\/\/[a-z\d-]+\.trycloudflare\.com$/.test(publicOrigin) || !previewPassword))
    throw Error('A temporary preview needs a valid HTTPS tunnel and its own access key');
  const origin=publicOrigin||'http://'+host+':'+port;
  const digest=value=>createHash('sha256').update(value).digest();
  const gate=previewPassword&&digest('Basic '+Buffer.from('trial:'+previewPassword).toString('base64'));
  const assets=key=>readMaybe(new URL('../../src/assets/exercise-guides/'+key+'.webp',import.meta.url));
  const app=createPortalApp({origin,assets,...config},
    path=>readMaybe(new URL('../dist/public'+path,import.meta.url)));
  const server=createServer(async(incoming,outgoing)=>{
    try {
      if (gate && !timingSafeEqual(gate,digest(incoming.headers.authorization||''))) {
        outgoing.writeHead(401,{'WWW-Authenticate':'Basic realm="THE.TRAIL test stage", charset="UTF-8"',
          'Cache-Control':'private, no-store'}).end('Закрытый стенд THE.TRAIL');
        return;
      }
      if (gate && previewInbox && incoming.method==='GET' && incoming.url==='/__beta/inbox') {
        outgoing.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store, no-transform',
          'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",'X-Robots-Tag':'noindex, nofollow'})
          .end(previewInbox());
        return;
      }
      const forwarded=new Headers(incoming.headers);
      forwarded.delete('authorization');
      const request=new Request(origin+incoming.url,{method:incoming.method,headers:forwarded,
        ...(!['GET','HEAD'].includes(incoming.method)&&{duplex:'half',body:Readable.toWeb(incoming)})});
      const response=await app(request);
      const headers=Object.fromEntries(response.headers);
      if(response.headers.has('set-cookie'))headers['set-cookie']=response.headers.getSetCookie();
      outgoing.writeHead(response.status,headers);
      if(response.body) Readable.fromWeb(response.body).pipe(outgoing);
      else outgoing.end();
    } catch {outgoing.writeHead(503,{'Cache-Control':'no-store'}).end();}
  });
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,host,()=>resolve({server,origin}));
  });
}

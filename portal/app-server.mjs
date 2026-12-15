import {createPortalGateway} from './gateway.mjs';

const assetType={
  '/index.html':'text/html; charset=utf-8','/sw.js':'text/javascript; charset=utf-8',
  '/manifest.webmanifest':'application/manifest+json','/icon-192.png':'image/png','/icon-512.png':'image/png',
};
const versioned=/^\/portal\.[a-f\d]{12}\.(js|css)$/;
const security={
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
  'Permissions-Policy':'geolocation=(), microphone=(), camera=()',
};
export function createPortalApp(config,staticAsset){
  const gateway=createPortalGateway(config);
  return async request=>{
    const url=new URL(request.url);
    if (url.origin!==new URL(config.origin).origin) return new Response(null,{status:421});
    if (url.pathname.startsWith('/api/')) return gateway(request);
    if (request.method!=='GET') return new Response(null,{status:405,headers:{Allow:'GET'}});
    const path=url.pathname==='/'?'/index.html':url.pathname;
    const hashed=versioned.exec(path);
    const type=assetType[path] || (hashed&&(hashed[1]==='js'?'text/javascript; charset=utf-8':'text/css; charset=utf-8'));
    if (!type || !Object.hasOwn(assetType,path)&&!hashed) return new Response(null,{status:404,headers:security});
    const bytes=await staticAsset(path);
    if (!bytes) return new Response(null,{status:404,headers:security});
    return new Response(bytes,{headers:{...security,'Content-Type':type,
      'Cache-Control':hashed?'public, max-age=31536000, immutable':'no-cache'}});
  };
}

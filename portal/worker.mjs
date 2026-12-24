import {createPortalApp} from './app-server.mjs';
import {calendarPublisher} from './calendar-publisher.mjs';
import {resendTransport} from './calendar-notices.mjs';
import kickstand from '../src/assets/exercise-guides/kickstand-rdl.webp';
import step from '../src/assets/exercise-guides/step.webp';
import calf from '../src/assets/exercise-guides/seated-calf-raise.webp';
import carry from '../src/assets/exercise-guides/farmer-carry.webp';
import deadbug from '../src/assets/exercise-guides/deadbug.webp';

async function allowedBeta(request,expected) {
  if (!/^[a-f\d]{64}$/.test(expected||'')) return false;
  const header=request.headers.get('Authorization');
  if (!header?.startsWith('Basic ') || header.length>400) return false;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(header)));
  const actual=Array.from(hash,byte=>byte.toString(16).padStart(2,'0')).join('');
  let different=0;
  for(let i=0;i<actual.length;i++)different|=actual.charCodeAt(i)^expected.charCodeAt(i);
  return different===0;
}

async function updateCalendar(env){
  if (env.PORTAL_ENABLED!=='true'||env.PORTAL_CALENDAR_ENABLED!=='true')return;
  if (!env.PORTAL_CALENDAR_OWNER||!env.PORTAL_CALENDAR_FEED_TOKEN||!env.PORTAL_MAIL_TOKEN||!env.PORTAL_MAIL_FROM)
    throw Error('Portal calendar or mail environment is incomplete');
  const feed=new URL(env.PORTAL_CALENDAR_FEED_URL);
  if (feed.protocol!=='https:') throw Error('The calendar feed requires HTTPS');
  const clubOnly=env.PORTAL_MODE==='beta';
  if(clubOnly&&(!env.PORTAL_CALENDAR_RECIPIENT||!env.PORTAL_CALENDAR_TESTER||!env.PORTAL_CALENDAR_FEED_KEY))
    throw Error('Closed beta calendar settings missing');
  const rpc=async (name,body)=>{
    const token=env.PORTAL_GATEWAY_TOKEN;
    const response=await fetch(env.PORTAL_REST_URL+'/rpc/'+name,{method:'POST',
      headers:{apikey:token,...(!token.startsWith('sb_')&&{Authorization:'Bearer '+token}),'Content-Type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(10000),body:JSON.stringify(body)});
    if(!response.ok)throw Error('Portal calendar database returned '+response.status);
    const result=await response.json();
    if(clubOnly&&name.endsWith('calendar_input')&&
       (result?.grants?.length!==1||result.grants[0].user!==env.PORTAL_CALENDAR_TESTER))
      throw Error('Unexpected beta audience');
    return result;
  };
  const send=resendTransport({token:env.PORTAL_MAIL_TOKEN,from:env.PORTAL_MAIL_FROM,fetcher:(...args)=>fetch(...args)});
  const publisher=calendarPublisher({rpc,owner:env.PORTAL_CALENDAR_OWNER,origin:env.PORTAL_ORIGIN,
    send:message=>{
      if(clubOnly&&message.email!==env.PORTAL_CALENDAR_RECIPIENT)throw Error('Unexpected recipient');
      return send(message);
    }});
  try {
    const headers=clubOnly?{apikey:env.PORTAL_CALENDAR_FEED_KEY,'x-trail-feed-token':env.PORTAL_CALENDAR_FEED_TOKEN}:
      {Authorization:'Bearer '+env.PORTAL_CALENDAR_FEED_TOKEN};
    const response=await fetch(feed,{headers,
      redirect:'error',signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error('Portal calendar feed returned '+response.status);
    await publisher.publish(await response.json(),{clubOnly});
  } finally { await publisher.deliver(); }
}


const guides={'kickstand-rdl':kickstand,step,'seated-calf-raise':calf,'farmer-carry':carry,deadbug};
export default {
  scheduled(_event,env,ctx){ctx.waitUntil(updateCalendar(env));},
  async fetch(request, env) {
    const requestURL=new URL(request.url);
    if (requestURL.protocol!=='https:') {
      const secureURL=new URL(env.PORTAL_ORIGIN);
      secureURL.pathname=requestURL.pathname;
      secureURL.search=requestURL.search;
      return Response.redirect(secureURL.toString(),308);
    }
    const beta=env.PORTAL_MODE==='beta';
    const closedBeta=beta && env.PORTAL_BETA_LOGIN==='closed-enrollment';
    const emailOnly=closedBeta||beta && env.PORTAL_BETA_LOGIN==='single-tester';
    if (emailOnly && (!env.PORTAL_CALENDAR_TESTER || !env.PORTAL_CALENDAR_RECIPIENT))
      return new Response('Вход временно недоступен.',{status:503,headers:{'Cache-Control':'no-store'}});
    if (beta && !emailOnly && !await allowedBeta(request,env.PORTAL_BETA_GATE_SHA256))
      return new Response('Закрытая бета THE.TRAIL',{status:401,headers:{
        'Cache-Control':'private, no-store','WWW-Authenticate':'Basic realm="THE.TRAIL beta", charset="UTF-8"'}});
    if (!['beta','stable'].includes(env.PORTAL_MODE) || env.PORTAL_ENABLED!=='true') return new Response('Кабинет готовится к запуску.',{status:503,headers:{'Cache-Control':'no-store'}});
    const origin=env.PORTAL_ORIGIN;
    const app=createPortalApp({origin,authURL:env.PORTAL_AUTH_URL,restURL:env.PORTAL_REST_URL,
      closedBeta,betaTester:emailOnly&&!closedBeta ? {id:env.PORTAL_CALENDAR_TESTER,email:env.PORTAL_CALENDAR_RECIPIENT} : undefined,
      sendCode:closedBeta?resendTransport({token:env.PORTAL_MAIL_TOKEN,from:env.PORTAL_MAIL_FROM}):undefined,
      clubTester:beta && env.PORTAL_CALENDAR_ENABLED==='true' ? env.PORTAL_CALENDAR_TESTER : undefined,
      authKey:env.PORTAL_AUTH_KEY,gatewayToken:env.PORTAL_GATEWAY_TOKEN,assets:key=>guides[key]},
    async path=>{
      const response=await env.PORTAL_ASSETS.fetch(new URL(path,origin));
      return response.ok?response.arrayBuffer():null;
    });
    return app(request);
  },
};

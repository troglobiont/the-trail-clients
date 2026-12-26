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
    if(clubOnly&&name.endsWith('calendar_input')){
      result.grants=result.grants.filter(grant=>grant.user===env.PORTAL_CALENDAR_TESTER);
      if(result.grants.length!==1)throw Error('Unexpected beta audience');
    }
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


function suuntoBridge(env){
  if(env.PORTAL_MODE!=='beta'||env.PORTAL_BETA_LOGIN!=='closed-enrollment'||!env.PORTAL_SUUNTO_TOKEN)return;
  return async data=>{
    const response=await fetch('https://hguyopotuhgxoxjivztd.supabase.co/functions/v1/trail-suunto/portal',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{'Content-Type':'application/json','x-trail-suunto-portal':env.PORTAL_SUUNTO_TOKEN},
      body:JSON.stringify(data)});
    if(!response.ok)throw Error('Suunto unavailable');
    return response.json();
  };
}
async function updateSuunto(env){
  const bridge=suuntoBridge(env);
  if(!bridge||env.PORTAL_ENABLED!=='true')return;
  const key=env.PORTAL_GATEWAY_TOKEN;
  const access=await fetch(env.PORTAL_REST_URL+'/rpc/trail_athlete_portal_suunto_enabled',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{apikey:key,...(!key.startsWith('sb_')&&{Authorization:'Bearer '+key}),'Content-Type':'application/json'},
    body:JSON.stringify({p_owner:env.PORTAL_CALENDAR_OWNER})});
  if(access.ok&&await access.json()===true)await bridge({action:'sync',actor:'athlete'});
}
const guides={'kickstand-rdl':kickstand,step,'seated-calf-raise':calf,'farmer-carry':carry,deadbug};
export default {
  scheduled(event,env,ctx){
    ctx.waitUntil(updateCalendar(env));
    // Share the five-minute calendar trigger, but use only eight Suunto checks a day.
    if(event.scheduledTime%(3*60*60*1000)===0)ctx.waitUntil(updateSuunto(env));
  },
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
      closedBeta,suunto:suuntoBridge(env),betaTester:emailOnly&&!closedBeta ? {id:env.PORTAL_CALENDAR_TESTER,email:env.PORTAL_CALENDAR_RECIPIENT} : undefined,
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

// Owner-only Suunto pilot. The callback is public, all other actions require the owner's session.
const prefix = '/functions/v1/trail-suunto';
const oauth = 'https://cloudapi-oauth.suunto.com/oauth/';
const origin = 'http://127.0.0.1:47838';
const encoder = new TextEncoder();
const hex = data => Array.from(new Uint8Array(data), n => n.toString(16).padStart(2, '0')).join('');
const hash = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const headers = {
  'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
  'Access-Control-Allow-Origin':origin, 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type'
};
function reply(value, status = 200) {
  const plain = typeof value === 'string';
  return new Response(plain ? value : JSON.stringify(value), {
    status, headers:{...headers, 'Content-Type':plain ? 'text/plain; charset=utf-8' : 'application/json'}
  });
}

async function credentials(config, value, action) {
  const raw = Uint8Array.from(config.encryptionKey.match(/../g), byte => parseInt(byte, 16));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [action]);
  const iv = action === 'encrypt' ? crypto.getRandomValues(new Uint8Array(12)) : decode(value.iv);
  const params = {name:'AES-GCM', iv, additionalData:encoder.encode(config.owner)};
  if (action === 'decrypt') {
    const data = await crypto.subtle.decrypt(params, key, decode(value.ciphertext));
    return JSON.parse(new TextDecoder().decode(data));
  }
  const data = await crypto.subtle.encrypt(params, key, encoder.encode(JSON.stringify(value)));
  return {iv:encode(iv), ciphertext:encode(data)};
}

const firstStart = Date.parse('2026-12-25T15:41:20+01:00');
const millis = n => n < 1e11 ? n * 1000 : n;
function workoutList(data) {
  const list = Array.isArray(data) ? data : data.payload || data.workouts || data.workoutList;
  if (!Array.isArray(list)) throw Error('Unexpected workout response');
  return list;
}
function preview(data) {
  const list = workoutList(data);
  if (!list.length) return null;
  const latest = list.reduce((a, b) => a.startTime > b.startTime ? a : b);
  if (!Number.isFinite(latest.startTime)) throw Error('Invalid workout');
  return {
    startedAt:new Date(latest.startTime).toISOString(),
    durationSeconds:latest.stopTime > latest.startTime ? (latest.stopTime - latest.startTime) / 1000 : null,
    distanceMeters:latest.totalDistance ?? null,
    averageHeartRate:latest.avgHR ?? latest.averageHeartRate ?? null
  };
}

function fact(w) {
  const start = millis(w.startTime);
  const key = w.workoutKey || (w.workoutId != null && String(w.workoutId));
  const seconds = w.stopTime > w.startTime ? (millis(w.stopTime)-start)/1000 : w.totalTime;
  const bpm = w.avgHR ?? w.averageHeartRate ?? w.hrdata?.workoutAvgHR;
  if (!key || !Number.isFinite(start) || !(seconds>0) || !Number.isInteger(w.activityId)) throw Error('Invalid workout');
  return {key, start:new Date(start).toISOString(), activity:w.activityId, offset_minutes:w.timeOffsetInMinutes ?? null,
    seconds, meters:w.totalDistance ?? null, bpm:bpm>0 ? Math.round(bpm) : null};
}

export function createSuuntoHandler({env, fetch:request = fetch, now = Date.now}) {
  const send = (url, options = {}) => request(url, {...options, redirect:'error', signal:AbortSignal.timeout(12000)});
  return async req => {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/(?:functions\/v1\/)?trail-suunto(?=\/)/, '');
    const callback = path === '/oauth/callback';
    if (req.method === 'OPTIONS') return new Response(null, {status:204, headers});
    if (path === '/status' && req.method === 'GET') return reply({status:'ok'});
    if (!callback && !['/oauth/start','/workouts/preview','/workouts/sync'].includes(path)) return reply({error:'not_found'},404);
    if (req.method !== (callback ? 'GET' : 'POST')) return reply({error:'method'},405);
    try {
      const config = JSON.parse(env('TRAIL_SUUNTO_CONFIG'));
      const base = env('SUPABASE_URL');
      const admin = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!config.owner || !config.clientId || !config.clientSecret || !config.subscriptionKey ||
          !/^[a-f0-9]{64}$/i.test(config.encryptionKey)) throw Error('Invalid config');
      const redirect_uri = base + prefix + '/oauth/callback';
      const db = async (method, params, body) => {
        const response = await send(base + '/rest/v1/trail_suunto_pilot?' + new URLSearchParams(params), {
          method, headers:{apikey:admin, Authorization:'Bearer ' + admin, 'Content-Type':'application/json',
            Prefer:method === 'POST' ? 'resolution=merge-duplicates,return=minimal' : 'return=representation'},
          body:JSON.stringify(body)
        });
        if (!response.ok) throw Error('Storage unavailable');
        return method === 'POST' ? null : response.json();
      };
      const owner = 'eq.' + config.owner;
      if (callback) {
        const state = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        const invalid = () => reply('Запусти подключение Suunto заново.',400);
        if (!/^[a-f0-9]{64}$/.test(state) || (!code && !url.searchParams.has('error'))) return invalid();
        const rows = await db('PATCH', {owner, state_hash:'eq.' + await hash(state),
          expires_at:'gt.' + new Date(now()).toISOString(), select:'owner'}, {state_hash:null, expires_at:null});
        if (rows.length !== 1) return invalid();
        if (!code) return reply('Подключение отменено.');
        const response = await send(oauth + 'token', {
          method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded',
            Authorization:'Basic ' + encode(encoder.encode(config.clientId + ':' + config.clientSecret))},
          body:new URLSearchParams({grant_type:'authorization_code', code, redirect_uri})
        });
        if (!response.ok) throw Error('Token exchange failed');
        const token = await response.json();
        if (!token.access_token || !(token.expires_in > 0)) throw Error('Invalid token');
        const secret = await credentials(config, {
          access:token.access_token, refresh:token.refresh_token, expires:now() + token.expires_in * 1000
        }, 'encrypt');
        await db('POST', {on_conflict:'owner'}, {owner:config.owner, credentials:secret});
        return reply('Suunto подключён. Вернись на вкладку проверки и нажми «Проверить тренировку».');
      }
      const automatic=path==='/workouts/sync';
      const rpc=async(name,args)=>{
        const response=await send(base+'/rest/v1/rpc/trail_suunto_'+name,{
          method:'POST',headers:{apikey:admin,Authorization:'Bearer '+admin,'Content-Type':'application/json'},
          body:JSON.stringify({p_owner:config.owner,...args})});
        if(!response.ok) throw Error('Sync unavailable');
        return response.json();
      };
      let claim;
      if(automatic){
        const key=req.headers.get('x-suunto-job');
        if(!key || key.length!==72)return reply({error:'forbidden'},403);
        claim=await rpc('claim',{p_key:key});
        if(!claim)return reply({skipped:true});
      }else{
        const authorization = req.headers.get('authorization');
        if (!/^Bearer [\w.-]+$/.test(authorization)) return reply({error:'login'},401);
        const auth = await send(base + '/auth/v1/user', {headers:{authorization, apikey:env('SUPABASE_ANON_KEY')}});
        if (!auth.ok) return reply({error:'login'},401);
        if ((await auth.json()).id !== config.owner) return reply({error:'owner'},403);
      }
      if (path === '/oauth/start') {
        const state = hex(crypto.getRandomValues(new Uint8Array(32)));
        await db('POST', {on_conflict:'owner'}, {owner:config.owner, state_hash:await hash(state),
          expires_at:new Date(now() + 600000).toISOString()});
        const query = new URLSearchParams({response_type:'code', client_id:config.clientId, redirect_uri, state});
        return reply({url:oauth + 'authorize?' + query});
      }
      let retry=1800;
      const finish=(rows,cursor,delay)=>rpc('finish',{p_lease:claim.lease,p_rows:rows,p_cursor:cursor,p_retry:delay});
      try {
        const [row] = await db('GET', {owner, select:'credentials'});
        if (!row?.credentials) throw Error('Connect');
        let token = await credentials(config, row.credentials, 'decrypt');
        let refreshed=false;
        async function refresh(){
          if(!automatic || !token.refresh || refreshed)throw Error('Connect');
          const response=await send(oauth+'token',{method:'POST',headers:{
            Authorization:'Basic '+encode(encoder.encode(config.clientId+':'+config.clientSecret)),
            'Content-Type':'application/x-www-form-urlencoded'},
            body:new URLSearchParams({grant_type:'refresh_token',refresh_token:token.refresh})});
          if(!response.ok)throw Error('Refresh '+response.status);
          const data=await response.json();
          if(!data.access_token || !(data.expires_in>0))throw Error('Refresh');
          token={access:data.access_token,refresh:data.refresh_token||token.refresh,expires:now()+data.expires_in*1000};
          const updated=await db('PATCH',{owner,credentials:'eq.'+JSON.stringify(row.credentials),select:'owner'},
            {credentials:await credentials(config,token,'encrypt')});
          if(updated.length!==1)throw Error('Connection changed');
          refreshed=true;
        }
        if(token.expires<=now()+(automatic?60000:0))await refresh();
        async function workouts(url){
          const response=await send(url,{headers:{Authorization:'Bearer '+token.access,'Ocp-Apim-Subscription-Key':config.subscriptionKey}});
          if(response.status===401 && automatic && !refreshed){await refresh();return workouts(url);}
          if(response.status===429)retry=Math.max(3600,Number(response.headers.get('Retry-After'))||0);
          if(!response.ok)throw Error('Suunto '+response.status);
          return response.json();
        }
        if(!automatic)return reply({workout:preview(await workouts('https://cloudapi.suunto.com/v2/workouts'))});
        const until=now(), initial=!claim.cursor;
        const since=initial ? firstStart : Math.max(firstStart,claim.cursor-86400000);
        const rows=new Map();
        for(let offset=0;offset<500;offset+=50){
          const params=new URLSearchParams({since,until,limit:50,offset,'filter-by-modification-time':String(!initial)});
          const page=workoutList(await workouts('https://cloudapi.suunto.com/v3/workouts?'+params));
          for(const item of page){
            if(millis(item.startTime)<firstStart)continue;
            const row=fact(item);
            if(initial && (Math.floor(Date.parse(row.start)/1000)*1000!==firstStart || Math.round(row.seconds)!==95 || Math.abs(row.meters-57.93)>0.005))continue;
            rows.set(row.key,row);
          }
          if(page.length<50){
            if(initial && rows.size!==1)throw Error('Walk count '+page.length);
            const written=await finish([...rows.values()],initial?firstStart:until,null);
            return reply({written,checked:rows.size});
          }
        }
        throw Error('Incomplete page');
      }catch(error){
        if(automatic)await finish([],claim.cursor,retry);
        const detail=/^(Suunto [0-9]+|Refresh [0-9]+|Walk count [0-9]+|Invalid workout|Unexpected workout response|Storage unavailable|Connection changed|Sync unavailable)$/.test(error.message)?error.message:error.name;
        return reply({error:error.message==='Connect'?'connect':'suunto',...(automatic&&{detail})},error.message==='Connect'?409:502);
      }
    } catch {
      return reply(callback ? 'Ошибка подключения Suunto. Повтори попытку.' : {error:'unavailable'},503);
    }
  };
}
if (typeof Deno !== 'undefined') Deno.serve(createSuuntoHandler({env:name => Deno.env.get(name)}));

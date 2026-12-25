// The client registered in Polar AccessLink uses this exact callback URL.
const routePrefix = '/functions/v1/trail-polar';
const authorizeURL = 'https://flow.polar.com/oauth2/authorization';
const tokenURL = 'https://polarremote.com/v2/oauth2/token';
const usersURL = 'https://www.polaraccesslink.com/v3/users';
const exercisesURL = 'https://www.polaraccesslink.com/v3/exercises';
const encoder = new TextEncoder();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const statePattern = /^[a-f0-9]{64}$/;
const headers = {'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff'};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers:{...headers, 'Content-Type':'application/json'}
});
const page = (body, status = 200) => new Response(body, {
  status, headers:{...headers, 'Content-Type':'text/plain; charset=utf-8'}
});
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
const hash = async state => hex(await crypto.subtle.digest('SHA-256', encoder.encode(state)));
const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));

function readConfig(env) {
  if (env('TRAIL_POLAR_ENABLE_PILOT') !== 'true') return null;
  const config = JSON.parse(env('TRAIL_POLAR_CONFIG') || 'null');
  const supabase = env('SUPABASE_URL');
  const anon = env('SUPABASE_ANON_KEY');
  const admin = env('SUPABASE_SERVICE_ROLE_KEY');
  const hasClient = typeof config?.clientId === 'string' && typeof config.clientSecret === 'string' &&
    config.clientId.length > 0 && config.clientSecret.length > 0;
  if (!hasClient || !uuid.test(config.owner || '') || !/^[A-Za-z0-9_-]{43}$/.test(config.encryptionKey || '') ||
      !supabase || !anon || !admin) return null;
  return {...config, supabase, anon, admin, redirect:supabase + routePrefix + '/oauth/callback'};
}

function tokenKey(config, action) {
  const bytes = fromBase64(config.encryptionKey.replaceAll('-', '+').replaceAll('_', '/'));
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [action]);
}

const tokenContext = (config, userId) => encoder.encode(config.owner + '/' + userId);

async function encryptToken(token, config, now) {
  const key = await tokenKey(config, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name:'AES-GCM', iv, additionalData:tokenContext(config, token.x_user_id)
  }, key, encoder.encode(JSON.stringify({
    accessToken:token.access_token, expiresAt:now + token.expires_in * 1000
  })));
  return {version:1, iv:base64(iv), ciphertext:base64(ciphertext)};
}

async function decryptToken(connection, config) {
  const {credentials, polar_user_id: userId} = connection;
  if (credentials?.version !== 1) throw Error('Unsupported Polar credentials');
  const key = await tokenKey(config, 'decrypt');
  const bytes = await crypto.subtle.decrypt({
    name:'AES-GCM', iv:fromBase64(credentials.iv), additionalData:tokenContext(config, userId)
  }, key, fromBase64(credentials.ciphertext));
  const token = JSON.parse(new TextDecoder().decode(bytes));
  if (typeof token.accessToken !== 'string' || !token.accessToken || !Number.isFinite(token.expiresAt)) {
    throw Error('Invalid stored Polar credentials');
  }
  return token;
}

function previewExercise(exercises) {
  let newest = null;
  for (const exercise of exercises) {
    const uploaded = Date.parse(exercise?.upload_time);
    if (Number.isFinite(uploaded) && (!newest || uploaded > Date.parse(newest.upload_time))) newest = exercise;
  }
  if (!newest) return null;
  const metric = value => Number.isFinite(value) && value >= 0 ? value : null;
  return {
    source:'Polar',
    startedAt:typeof newest.start_time === 'string' ? newest.start_time : null,
    duration:typeof newest.duration === 'string' ? newest.duration : null,
    sport:typeof newest.detailed_sport_info === 'string' ? newest.detailed_sport_info :
      typeof newest.sport === 'string' ? newest.sport : null,
    distanceMeters:metric(newest.distance),
    averageHeartRate:metric(newest.heart_rate?.average),
    maximumHeartRate:metric(newest.heart_rate?.maximum),
    hasRoute:typeof newest.has_route === 'boolean' ? newest.has_route : null
  };
}

const firstWalk='2026-12-25T17:36:21';
function exerciseFact(row,userId){
  if(typeof row.id!=='string'||!row.id||row.id.length>220)throw Error('Polar identifier');
  if(row.polar_user && row.polar_user.split('/').at(-1)!==String(userId))throw Error('Polar owner');
  const offset=row.start_time_utc_offset;
  if(!Number.isInteger(offset)||Math.abs(offset)>840)throw Error('Polar offset');
  const local=row.start_time;
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(local))throw Error('Polar time');
  const start=new Date(Date.parse(local+'Z')-offset*60000).toISOString();
  const match=/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(row.duration);
  if(!match)throw Error('Polar duration');
  const seconds=Number(match[1]||0)*86400+Number(match[2]||0)*3600+Number(match[3]||0)*60+Number(match[4]||0);
  if(!(seconds>0))throw Error('Polar duration');
  const metric=x=>Number.isFinite(x)&&x>=0?x:null;
  return {key:row.id,start,offset_minutes:offset,seconds,meters:metric(row.distance),sport:row.sport,
    detail:row.detailed_sport_info??null,bpm:metric(row.heart_rate?.average)||null,max_bpm:metric(row.heart_rate?.maximum)||null,
    calories:metric(row.calories),load:metric(row.training_load),uploaded:new Date(row.upload_time).toISOString()};
}

export function createPolarHandler({env, fetch:request = fetch, now = Date.now}) {
  const send = (url, options = {}) => request(url, {...options, redirect:'error', signal:AbortSignal.timeout(12_000)});

  return async req => {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/(?:functions\/v1\/)?trail-polar(?=\/)/, '');
    const method = {'/status':'GET', '/oauth/start':'POST', '/oauth/callback':'GET', '/exercises/preview':'POST', '/exercises/sync':'POST'}[path];
    if (!method) return json({error:'not_found'}, 404);
    if (req.method !== method) return json({error:'method_not_allowed'}, 405);
    if (path === '/status') return json({status:'ok'});

    try {
      const config = readConfig(env);
      if (!config) return json({error:'polar_pilot_not_enabled'}, 503);

      const database = async (table, params, method, prefer, body) => {
        const response = await send(config.supabase + '/rest/v1/' + table + '?' + new URLSearchParams(params), {
          method, headers:{apikey:config.admin, Authorization:'Bearer ' + config.admin, 'Content-Type':'application/json', Prefer:prefer},
          body:body === undefined ? undefined : JSON.stringify(body)
        });
        if (!response.ok) throw Error('Polar storage unavailable');
        return method === 'DELETE' || method === 'GET' ? response.json() : null;
      };

      const automatic=path==='/exercises/sync';
      const rpc=async(name,args)=>{
        const response=await send(config.supabase+'/rest/v1/rpc/trail_polar_'+name,{
          method:'POST',headers:{apikey:config.admin,Authorization:'Bearer '+config.admin,'Content-Type':'application/json'},
          body:JSON.stringify({p_owner:config.owner,...args})});
        if(!response.ok)throw Error('Polar storage');
        return response.json();
      };
      if (path !== '/oauth/callback'&&!automatic) {
        const authorization = req.headers.get('authorization');
        if (!/^Bearer [\w.-]+$/.test(authorization || '')) return json({error:'authentication_required'}, 401);
        const auth = await send(config.supabase + '/auth/v1/user', {headers:{authorization, apikey:config.anon}});
        if (auth.status === 401 || auth.status === 403) return json({error:'authentication_required'}, 401);
        if (!auth.ok) return json({error:'authentication_unavailable'}, 503);
        if ((await auth.json()).id !== config.owner) return json({error:'pilot_access_required'}, 403);
      }

      if (path === '/exercises/preview'||automatic) {
        let claim;
        if(automatic){
          const key=req.headers.get('x-polar-job');
          if(!key||key.length!==72)return json({error:'forbidden'},403);
          claim=await rpc('claim',{p_key:key});
          if(!claim)return json({skipped:true});
        }
        const finish=(rows,issue,retry)=>rpc('finish',{p_lease:claim.lease,p_rows:rows,p_issue:issue,p_retry:retry});
        const fail=async(error,status,retry)=>{
          if(automatic)await finish([],error,retry);
          return json({error},status);
        };
        try{
          const [connection] = await database('trail_polar_connections', {
            owner:'eq.' + config.owner, select:'polar_user_id,credentials', limit:'1'
          }, 'GET', 'return=representation');
          if (!connection) return fail('polar_not_connected',409,86400);
          const token = await decryptToken(connection, config);
          if (token.expiresAt <= now()) return fail('polar_reauthorization_required',409,86400);
          const response = await send(exercisesURL, {
            headers:{Authorization:'Bearer ' + token.accessToken, Accept:'application/json'}
          });
          if (response.status === 401) return fail('polar_reauthorization_required',409,86400);
          if (response.status === 403) return fail('polar_consent_required',409,86400);
          if (response.status === 429) return fail('polar_rate_limited',429,Math.max(3600,Number(response.headers.get('Retry-After'))||0));
          if (!response.ok) throw Error('Polar exercise list failed');
          const exercises = response.status === 204 ? [] : await response.json();
          if (!Array.isArray(exercises)) throw Error('Invalid Polar exercise list');
          if(!automatic)return json({count:exercises.length,latest:previewExercise(exercises)});
          const selected=claim.since ? exercises.filter(x=>Date.parse(x.upload_time)>=Date.parse(claim.since)) :
            exercises.filter(x=>x.start_time?.split('.')[0]===firstWalk&&x.duration==='PT75S'&&x.distance===37&&
              [x.sport,x.detailed_sport_info].includes('OTHER_OUTDOOR'));
          if(!claim.since&&selected.length!==1)return fail('polar_walk_unconfirmed',409,1800);
          const rows=selected.map(x=>exerciseFact(x,connection.polar_user_id));
          const written=await finish(rows,null,0);
          return json({written,checked:rows.length});
        }catch(error){
          if(!automatic)throw error;
          const issue=['Polar offset','Polar owner','Polar identifier','Polar time','Polar duration'].includes(error.message)?error.message:'polar_unavailable';
          return fail(issue,502,1800);
        }
      }

      if (path === '/oauth/start') {
        const state = hex(crypto.getRandomValues(new Uint8Array(32)));
        await database('trail_polar_pending', {on_conflict:'owner'}, 'POST', 'resolution=merge-duplicates,return=minimal', {
          owner:config.owner, state_hash:await hash(state), expires_at:new Date(now() + 10 * 60_000).toISOString()
        });
        const params = new URLSearchParams({response_type:'code', client_id:config.clientId,
          redirect_uri:config.redirect, scope:'accesslink.read_all', state});
        return json({url:authorizeURL + '?' + params});
      }

      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const denied = url.searchParams.get('error') === 'access_denied';
      if (!statePattern.test(state || '') || (!denied && (!code || code.length > 2048))) {
        return page('Invalid or expired Polar authorization.', 400);
      }
      const pending = await database('trail_polar_pending', {
        owner:'eq.' + config.owner, state_hash:'eq.' + await hash(state),
        expires_at:'gt.' + new Date(now()).toISOString(), select:'owner'
      }, 'DELETE', 'return=representation');
      if (pending?.[0]?.owner !== config.owner) return page('Invalid or expired Polar authorization.', 400);
      if (denied) return page('Polar authorization declined.');

      const exchange = await send(tokenURL, {
        method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded', Accept:'application/json',
          Authorization:'Basic ' + base64(encoder.encode(config.clientId + ':' + config.clientSecret))},
        body:new URLSearchParams({grant_type:'authorization_code', code, redirect_uri:config.redirect})
      });
      if (!exchange.ok) throw Error('Polar token exchange failed');
      const token = await exchange.json();
      if (typeof token.access_token !== 'string' || !token.access_token ||
          !Number.isSafeInteger(token.x_user_id) || token.x_user_id <= 0 ||
          !Number.isSafeInteger(token.expires_in) || token.expires_in <= 0) throw Error('Invalid Polar token response');

      const polarHeaders = {Authorization:'Bearer ' + token.access_token, Accept:'application/json'};
      const registration = await send(usersURL, {
        method:'POST', headers:{...polarHeaders, 'Content-Type':'application/json'}, body:JSON.stringify({'member-id':config.owner})
      });
      if (registration.status === 409) {
        const registered = await send(usersURL + '/' + token.x_user_id, {headers:polarHeaders});
        if (!registered.ok || (await registered.json())['member-id'] !== config.owner) {
          return page('Polar account is already linked to a different member.', 409);
        }
      } else if (!registration.ok) {
        throw Error('Polar user registration failed');
      }

      await database('trail_polar_connections', {on_conflict:'owner,polar_user_id'}, 'POST', 'resolution=merge-duplicates,return=minimal', {
        owner:config.owner, polar_user_id:token.x_user_id, credentials:await encryptToken(token, config, now())
      });
      return page('Polar authorization complete.');
    } catch {
      return path === '/oauth/callback' ? page('Polar connection temporarily unavailable.', 503) :
        json({error:'temporarily_unavailable'}, 503);
    }
  };
}

if (typeof Deno !== 'undefined') Deno.serve(createPolarHandler({env:name => Deno.env.get(name)}));

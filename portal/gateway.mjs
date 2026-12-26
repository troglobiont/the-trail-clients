import {askCoach} from '../src/core.js';
import {hasExerciseGuide} from '../src/exercise-guides.js';
import {athleteWeekStart,clientsState,guideKey,localDate,matchSuunto,portalView,suuntoActivities,validDate,workoutKey} from './model.mjs';

const accessCookie = 'trail_athlete_access';
const refreshCookie = 'trail_athlete_refresh';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const emailPattern = /^[^\s@]{1,100}@[^\s@]{1,140}\.[^\s@]+$/;
const cache = {'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'};
const statuses = new Set(['completed','partial','skipped']);
class HttpError extends Error {
  constructor(status,code) { super(code); this.status=status; }
}
const fail = (status,code) => { throw new HttpError(status,code); };

function response(status,body,extras={}) {
  return Response.json(body,{status,headers:{...cache,...extras}});
}

function tokenCookie(request,name) {
  return request.headers.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
}

function claims(token) {
  try {
    const value = token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    return JSON.parse(atob(value));
  } catch { return {}; }
}

async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??'')) fail(415,'invalid_request');
  if (!request.body) fail(400,'invalid_request');
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size=0, text='';
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      size+=value.length;
      if (size>12288) { await reader.cancel(); fail(413,'invalid_request'); }
      text+=decoder.decode(value,{stream:true});
    }
    const obj = JSON.parse(text+decoder.decode());
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(400,'invalid_request');
    return obj;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    fail(400,'invalid_request');
  } finally { reader.releaseLock(); }
}

function normalizedEmail(value){
  const email=typeof value==='string'?value.trim().toLowerCase():'';
  if (email.length>254 || !emailPattern.test(email)) fail(400,'invalid_email');
  return email;
}

function pathPrefix(value) {
  if (typeof value !== 'string' || !value) throw Error('Portal backend configuration is incomplete');
  return value.replace(/\/$/,'');
}

export function createPortalGateway({origin,authURL,restURL,authKey,gatewayToken,assets,clubTester,betaTester,closedBeta=false,sendCode,suunto,now=()=>new Date(),fetcher=(...args)=>fetch(...args)}) {
  const knownOrigin=new URL(origin);
  const secure=knownOrigin.protocol==='https:';
  if (!secure&&!['localhost','127.0.0.1','[::1]'].includes(knownOrigin.hostname)) throw Error('HTTPS is required outside loopback');
  if (!authKey || !gatewayToken) throw Error('Portal backend credentials are required');
  const auth=pathPrefix(authURL),rest=pathPrefix(restURL);
  const testerEmail=betaTester && normalizedEmail(betaTester.email);
  if(betaTester && !uuid.test(betaTester.id)) throw Error('Invalid beta tester');
  const cookiePrefix=secure?'__Host-':'';
  const cookieName=name=>cookiePrefix+name;
  const requestToken=(request,name)=>tokenCookie(request,cookieName(name));
  const setSession=(value,expire=false) => {
    const headers=new Headers();
    const cookieOptions='; Path=/; HttpOnly; SameSite=Strict'+(secure?'; Secure':'');
    headers.append('Set-Cookie',cookieName(accessCookie)+'='+(expire?'':value.access_token)+cookieOptions+'; Max-Age='+(expire?0:7200));
    headers.append('Set-Cookie',cookieName(refreshCookie)+'='+(expire?'':value.refresh_token)+cookieOptions+'; Max-Age='+(expire?0:closedBeta?2592000:1209600));
    return headers;
  };
  function sessionResponse(value,expire=false,status=200){
    return Response.json({ok:!expire || status===200,...(status===401&&{error:'sign_in'})},
      {status,headers:new Headers([...Object.entries(cache),...setSession(value,expire)])});
  }

  async function api(base,path,{key,bearer=key,method='POST',data}={}) {
    const r=await fetcher(base+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{apikey:key,...(!bearer.startsWith('sb_')&&{Authorization:'Bearer '+bearer}),...(data!==undefined&&{'Content-Type':'application/json'})},
      ...(data!==undefined&&{body:JSON.stringify(data)})});
    return {status:r.status,ok:r.ok,result:r.status===204?null:await r.json().catch(()=>null)};
  }
  async function rpc(name,data) {
    const r=await api(rest,'/rpc/trail_athlete_portal_'+name,{key:gatewayToken,data});
    if (r.ok) return r.result;
    if (r.result?.code==='42501') fail(403,'access_revoked');
    if (r.result?.code==='P0002') fail(404,'not_found');
    if (r.result?.code==='23505') fail(409,'try_again');
    console.warn('Athlete portal RPC failed',name,r.status,r.result?.code||'unknown');
    fail(503,'unavailable');
  }
  async function invited(email,provision=false){
    if(betaTester && email!==testerEmail)return false;
    const permission=await rpc(closedBeta?'beta_allowed':'invited',{p_email:email});
    if(permission||!provision||!closedBeta||!suunto)return permission;
    if(!await rpc('suunto_invite',{p_email:email}))return null;
    return rpc('beta_allowed',{p_email:email});
  }
  async function identity(token) {
    if (!token || token.length>6000) fail(401,'sign_in');
    const r=await api(auth,'/user',{key:authKey,bearer:token,method:'GET'});
    if (!r.ok) { if (r.status>=500) fail(503,'unavailable'); fail(401,'sign_in'); }
    // Auth just verified this token. The session ID must also still exist when SQL reads the grant.
    const {session_id:session}=claims(token);
    if (!uuid.test(r.result?.id || '') || !uuid.test(session || '')) fail(401,'sign_in');
    if (betaTester && (r.result.id!==betaTester.id || r.result.email?.toLowerCase()!==testerEmail))
      fail(403,'access_revoked');
    return {p_user:r.result.id,p_session:session,email:r.result.email,clubOnly:r.result.id===clubTester};
  }
  const principal = ({p_user,p_session}) => ({p_user,p_session});
  const source=(person,week)=>rpc('source',{...principal(person),p_week:week});
  async function suuntoCalendar(person,view,actor,change){
    const {week,calendar}=view;
    const connection=await suunto({actor,week,action:'read'}).catch(()=>({unavailable:true}));
    const {connected,lastSuccess,paused,issue,unavailable}=connection;
    view.suunto={connected,lastSuccess,paused,issue,unavailable,owner:actor==='owner'};
    if(actor==='owner')view.suunto.athlete=await rpc('suunto_admin',principal(person));
    if(actor==='athlete')view.billing.unavailable=true;
    calendar.activities=suuntoActivities(connection.workouts,week);
    const save=(changes,auto=false)=>rpc('suunto_links',{
      ...principal(person),p_week:week,p_changes:changes,p_auto:auto
    });
    if(change){
      const {activity,plan}=change;
      if(!activity||!calendar.activities.some(item=>item.id===activity&&item.day<=view.today)||
          (plan!==null&&!calendar.sessions.some(item=>item.resultId===plan&&plan?.startsWith(week+'.'))))
        fail(404,'not_found');
      await save([{activity,plan}]);
      return;
    }
    if(!calendar.activities.some(item=>item.id))return;
    const links=await save([]);
    const suggestions=matchSuunto(calendar,week,links);
    if(suggestions.length){
      try{matchSuunto(calendar,week,await save(suggestions,true));}
      catch(error){
        if(error.status!==409)throw error;
        matchSuunto(calendar,week,await save([]));
      }
    }
  }
  async function account(person,login=false){
    if(!closedBeta)return {mode:'athlete'};
    const result=await rpc('beta_state',{...principal(person),p_login:login});
    if(login&&suunto&&result?.mode==='pending'&&await rpc('suunto_claim',principal(person)))return {mode:'athlete'};
    if(!['athlete','pending','lead'].includes(result?.mode))fail(403,'access_revoked');
    return result;
  }
  async function checkSession(token,today,login){
    const person=await identity(token);
    if((await account(person,login)).mode==='athlete')await source(person,athleteWeekStart(today));
  }

  return async request=>{
    try {
      const url=new URL(request.url);
      if (url.origin!==knownOrigin.origin) fail(421,'invalid_origin');
      if (request.method==='POST' && request.headers.get('origin')!==knownOrigin.origin) fail(403,'invalid_origin');
      const path=url.pathname;
      const today=localDate(now());
      if (request.method==='POST' && path==='/api/auth/code') {
        const email=normalizedEmail((await body(request)).email);
        const permission=await invited(email,true);
        if(permission==='new'){
          // Supabase public signup stays disabled. Only the approved address can receive this code.
          if(await rpc('beta_reserve',{p_email:email})){
            const generated=await api(auth,'/admin/generate_link',{key:gatewayToken,data:{email,type:'magiclink'}});
            const code=generated.result?.email_otp;
            if(!generated.ok||!/^\d{6}$/.test(code||''))fail(503,'unavailable');
            await sendCode({email,id:crypto.randomUUID(),subject:'THE.TRAIL — код входа',body:'Код входа в THE.TRAIL: '+code});
          }
        }else if (permission) {
          const result=await api(auth,'/otp',{key:authKey,data:{email,create_user:false}});
          if (!result.ok && result.status!==429) fail(503,'unavailable');
        }
        return response(202,{ok:true});
      }
      if (request.method==='POST' && path==='/api/auth/verify') {
        const input=await body(request),email=normalizedEmail(input.email);
        if (!/^\d{6}$/.test(input.code||'') || !await invited(email)) fail(400,'bad_code');
        const verified=await api(auth,'/verify',{key:authKey,data:{email,token:input.code,type:'email'}});
        if (!verified.ok) { if (verified.status>=500) fail(503,'unavailable'); fail(400,'bad_code'); }
        await checkSession(verified.result.access_token,today,true);
        return sessionResponse(verified.result);
      }
      if (request.method==='POST' && path==='/api/auth/refresh') {
        const refresh=requestToken(request,refreshCookie);
        if (!refresh) return sessionResponse(null,true,401);
        const result=await api(auth,'/token?grant_type=refresh_token',{key:authKey,data:{refresh_token:refresh}});
        if (!result.ok) { if (result.status>=500) fail(503,'unavailable'); return sessionResponse(null,true,401); }
        await checkSession(result.result.access_token,today,false);
        return sessionResponse(result.result);
      }
      if (request.method==='POST' && path==='/api/auth/logout') {
        const endpoint='/logout?scope=local';
        const token=requestToken(request,accessCookie);
        const ended=token?await api(auth,endpoint,{key:authKey,bearer:token}):null;
        if (ended?.status>=500) fail(503,'unavailable');
        if (!ended?.ok && requestToken(request,refreshCookie)) {
          const fresh=await api(auth,'/token?grant_type=refresh_token',{key:authKey,data:{refresh_token:requestToken(request,refreshCookie)}});
          if (fresh.status>=500) fail(503,'unavailable');
          if (fresh.ok) {
            const revoke=await api(auth,endpoint,{key:authKey,bearer:fresh.result.access_token});
            if (!revoke.ok) fail(503,'unavailable');
          }
        }
        return sessionResponse(null,true);
      }
      if (request.method==='GET' && path==='/api/me') {
        const person=await identity(requestToken(request,accessCookie));
        const week=url.searchParams.get('week')??athleteWeekStart(today);
        if (!validDate(week)||week!==athleteWeekStart(week)||[...url.searchParams].some(([key])=>key!=='week')
          || url.searchParams.getAll('week').length>1) fail(400,'invalid_week');
        const access=await account(person);
        if(access.mode!=='athlete')return response(200,access);
        const snapshot=await source(person,week);
        const view=portalView(snapshot,{identity:person,week,today});
        if(closedBeta&&suunto){
          const actor=await rpc('suunto_actor',principal(person));
          if(actor){
            await suuntoCalendar(person,view,actor);
          }else if(snapshot.clientId==='client-33')view.billing.unavailable=true;
        }
        return response(200,access.admin?{...view,admin:true}:view);
      }
      if(closedBeta&&suunto&&request.method==='POST'&&path==='/api/suunto/plan'){
        const person=await identity(requestToken(request,accessCookie));
        const access=await account(person);
        if(access.mode!=='athlete')fail(403,'access_revoked');
        const actor=await rpc('suunto_actor',principal(person));
        if(!actor)fail(403,'access_revoked');
        const {week,activity,plan}=await body(request);
        if(!validDate(week)||week!==athleteWeekStart(week)||typeof activity!=='string'||
            (plan!==null&&(typeof plan!=='string'||!workoutKey.test(plan))))fail(400,'invalid_request');
        const view=portalView(await source(person,week),{identity:person,week,today});
        await suuntoCalendar(person,view,actor,{activity,plan});
        return response(200,{ok:true});
      }
      if(closedBeta&&suunto&&request.method==='POST'&&path==='/api/admin/suunto'){
        const person=await identity(requestToken(request,accessCookie));
        if(!(await account(person)).admin)fail(403,'access_revoked');
        const {enabled}=await body(request);
        if(typeof enabled!=='boolean')fail(400,'invalid_request');
        if(await rpc('suunto_actor',{...principal(person),p_enabled:enabled})!=='owner')fail(403,'access_revoked');
        if(!enabled)await suunto({actor:'athlete',action:'disconnect'});
        return response(200,{ok:true});
      }
      if(closedBeta&&suunto&&request.method==='POST'&&path==='/api/suunto'){
        const person=await identity(requestToken(request,accessCookie));
        if((await account(person)).mode!=='athlete'||await rpc('suunto_actor',principal(person))!=='athlete')
          fail(403,'access_revoked');
        const input=await body(request);
        if(!['start','disconnect'].includes(input.action)||input.action==='start'&&input.consent!==true)
          fail(400,'invalid_request');
        const result=await suunto({actor:'athlete',action:input.action});
        if(input.action==='disconnect')return response(200,{ok:result.ok===true});
        const link=new URL(result.url);
        if(link.origin!=='https://cloudapi-oauth.suunto.com'||link.pathname!=='/oauth/authorize'||
          link.username||link.password||link.hash||!/^web-[a-f0-9]{64}$/.test(link.searchParams.get('state')||''))
          fail(503,'unavailable');
        return response(200,{url:link.href});
      }
      if(closedBeta&&request.method==='POST'&&path==='/api/access/request'){
        const person=await identity(requestToken(request,accessCookie));
        const {kind,message}=await body(request);
        if(!['access','contact','link'].includes(kind)||typeof message!=='string'||message.length>500||
          (kind!=='access'&&!message.trim()))fail(400,'invalid_request');
        const ok=await rpc('beta_request',{...principal(person),p_kind:kind,p_message:message});
        if(!ok)fail(409,'try_again');
        return response(200,{ok:true});
      }
      if(closedBeta&&path==='/api/admin/leads'){
        const person=await identity(requestToken(request,accessCookie));
        if(request.method==='GET')return response(200,await rpc('beta_leads',principal(person)));
        if(request.method==='POST'){
          const {id,clientId=null,name=null,confirmed}=await body(request);
          if(!uuid.test(id||'')||confirmed!==true||clientId!==null&&!/^[a-zA-Z0-9_-]{1,180}$/.test(clientId)||
            name!==null&&(typeof name!=='string'||name.length>180))fail(400,'invalid_request');
          const ok=await rpc('beta_decide',{...principal(person),p_target:id,p_client:clientId,p_name:name,p_confirmed:confirmed});
          if(!ok)fail(409,'try_again');
          return response(200,{ok:true});
        }
      }
      if (request.method==='GET' && path==='/api/tests') {
        const person=await identity(requestToken(request,accessCookie));
        if(url.search)fail(404,'not_found');
        return response(200,await rpc('confirmed_assessments',principal(person)));
      }
      if (request.method==='GET' && path==='/api/knowledge') {
        const person=await identity(requestToken(request,accessCookie));
        const section=url.searchParams.get('section'),id=url.searchParams.get('id');
        if([...url.searchParams].some(([key])=>!['section','id'].includes(key))||url.searchParams.getAll('section').length>1||url.searchParams.getAll('id').length>1
          ||section&&!['training','assessment','principles'].includes(section)||id&&(!section||!/^[-A-Za-z0-9]{1,32}$/u.test(id)))fail(404,'not_found');
        return response(200,await rpc('knowledge',{...principal(person),p_section:section,p_id:id}));
      }
      if (request.method==='GET' && path.startsWith('/api/guides/')) {
        const person=await identity(requestToken(request,accessCookie));
        const parts=path.slice('/api/guides/'.length).split('/');
        const workout=workoutKey.exec(parts[0]);
        if (parts.length!==2 || !workout || !validDate(workout[1]) || !guideKey.test(parts[1]) || !hasExerciseGuide(parts[1]))
          fail(404,'not_found');
        const from=workout[1];
        const view=portalView(await source(person,from),{identity:person,week:from,today});
        if (!view.calendar.sessions.some(item=>(item.id===workout[0] || item.resultId===workout[0] || item.guideId===workout[0])
          && item.guides.includes(parts[1]))) fail(404,'not_found');
        const picture=await assets(parts[1]);
        if (!picture) fail(404,'not_found');
        return new Response(picture,{headers:{...cache,'Content-Type':'image/webp'}});
      }
      if (request.method==='POST' && path==='/api/result') {
        const person=await identity(requestToken(request,accessCookie));
        const input=await body(request),workout=workoutKey.exec(input.workout||'');
        if (!workout || !validDate(workout[1]) || !statuses.has(input.status) || typeof input.comment!=='string'||input.comment.length>800)
          fail(400,'invalid_result');
        return response(200,await rpc('result',{...principal(person),p_week:workout[1],p_workout:workout[2],
          p_status:input.status,p_comment:input.comment}));
      }
      if (request.method==='POST' && path==='/api/question') {
        const person=await identity(requestToken(request,accessCookie));
        const input=await body(request);
        if (!uuid.test(input.request||'') || typeof input.text!=='string'||!input.text.trim()||input.text.length>4000
          || typeof input.coach!=='string'||input.coach.length>180) fail(400,'invalid_question');
        const recordId='record-'+input.request;
        for (let attempt=0;attempt<4;attempt++) {
          const snapshot=await source(person,athleteWeekStart(today)),state=clientsState(snapshot);
          const existing=state.records[recordId];
          const before=state.events.length;
          let task;
          try { task=askCoach(state,snapshot.clientId,input.coach,input.text,recordId); }
          catch { fail(400,'invalid_question'); }
          if (existing) return response(200,{id:task.id});
          const ok=await rpc('question',{...principal(person),p_revision:snapshot.revision,
            p_record:state.records[recordId],p_task:task,p_events:state.events.slice(before)});
          if (ok) return response(201,{id:task.id});
        }
        fail(409,'try_again');
      }
      fail(404,'not_found');
    } catch(error) {
      if (!(error instanceof HttpError)) console.warn('Athlete portal transport failed',error?.name||'Error');
      return response(error instanceof HttpError?error.status:503,{error:error instanceof HttpError?error.message:'unavailable'});
    }
  };
}

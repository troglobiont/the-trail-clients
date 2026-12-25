// Closed by default. Activate only after the written approval and the owner's consent.
const prefix='/functions/v1/trail-zepp';
const oauth='https://auth.zepp.com/v2/oauth2/';
const api='https://api-open.zepp.com';
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
const hash=async value=>hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
const random=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
const idPattern=/^[a-zA-Z0-9_-]{1,100}$/;
const secretPattern=/^[a-f0-9]{64}$/;
async function seal(config,value,encrypted=false){
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(config.encryptionKey.match(/../g),x=>parseInt(x,16)),
    'AES-GCM',false,[encrypted?'decrypt':'encrypt']);
  const iv=encrypted?Uint8Array.from(atob(value.iv),x=>x.charCodeAt(0)):crypto.getRandomValues(new Uint8Array(12));
  const params={name:'AES-GCM',iv,additionalData:encoder.encode(config.owner)};
  if(encrypted){
    const buffer=await crypto.subtle.decrypt(params,key,Uint8Array.from(atob(value.data),x=>x.charCodeAt(0)));
    return JSON.parse(new TextDecoder().decode(buffer));
  }
  const result=await crypto.subtle.encrypt(params,key,encoder.encode(JSON.stringify(value)));
  const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
  return {iv:encode(iv),data:encode(result)};
}

function fileURL(item){
  const url=new URL(item.callbackURL);
  const id=url.searchParams.get('id');
  if(url.origin!==api||url.pathname!=='/api/activity/file'||url.username||url.password||url.hash||
    !/^\d{1,24}$/.test(id)||item.summaryId!==id+'-file'||!idPattern.test(url.searchParams.get('token'))||
    url.searchParams.size!==2||item.fileType!=='FIT'||!idPattern.test(item.userId)||
    (item.activityId!=null&&String(item.activityId)!==id))throw Error('Invalid file');
  return url.href;
}

export function fitSummary(bytes,sdk,event){
  const decoder=new sdk.Decoder(sdk.Stream.fromByteArray(bytes));
  if(!decoder.checkIntegrity())throw Error('FIT integrity');
  const {messages,errors}=decoder.read({convertDateTimesToDates:false,applyScaleAndOffset:true});
  const sessions=messages.sessionMesgs;
  if(errors.length||!sessions?.length)throw Error('FIT session');
  const start=Math.min(...sessions.map(x=>x.startTime));
  const seconds=sessions.reduce((n,x)=>n+x.totalTimerTime,0);
  const meters=sessions.every(x=>Number.isFinite(x.totalDistance))?sessions.reduce((n,x)=>n+x.totalDistance,0):null;
  const epoch=start+631065600;
  if(!Number.isFinite(epoch)||!(seconds>0)||meters<0||event.start!=null&&Math.abs(event.start-epoch)>1)throw Error('FIT mismatch');
  const activity=messages.activityMesgs?.at(-1);
  const offset=activity?.localTimestamp==null?null:(activity.localTimestamp-activity.timestamp)/60;
  const session=sessions[0];
  return {start:new Date(epoch*1000).toISOString(),offset:Number.isInteger(offset)&&Math.abs(offset)<=840?offset:null,
    seconds,meters,sport:sessions.length>1?'MULTISPORT':event.sport||session.sport||'ACTIVITY',
    bpm:sessions.length===1?session.avgHeartRate??null:null,maxBpm:Math.max(...sessions.map(x=>x.maxHeartRate||0))||null,
    ascent:session.totalAscent??null,calories:session.totalCalories??null,avgSpeed:session.avgSpeed??null,
    power:session.avgPower??null,cadence:session.avgCadence??null};
}

export function createZeppHandler({env,fetch:request=fetch,now=Date.now,sdk=()=>import('npm:@garmin/fitsdk@21.223.0')}){
  const send=(url,options={},timeout=12000)=>request(url,{...options,redirect:'error',signal:AbortSignal.timeout(timeout)});
  return async req=>{
    const path=new URL(req.url).pathname.replace(/^\/(?:functions\/v1\/)?trail-zepp(?=\/)/,'');
    if(path==='/status'&&req.method==='GET')return reply({ready:env('TRAIL_ZEPP_APPROVED')==='true'});
    if(env('TRAIL_ZEPP_APPROVED')!=='true')return reply({error:'approval_required'},503);
    try{
      const config=JSON.parse(env('TRAIL_ZEPP_CONFIG'));
      const base=env('SUPABASE_URL'),admin=env('SUPABASE_SERVICE_ROLE_KEY');
      if(!config.owner||!config.clientId||!config.clientSecret||!secretPattern.test(config.encryptionKey)||
        !secretPattern.test(config.webhookKey)||!admin||!base)throw Error('Configuration');
      const rpc=async(name,args={})=>{
        const res=await send(base+'/rest/v1/rpc/trail_zepp_'+name,{method:'POST',
          headers:{apikey:admin,Authorization:'Bearer '+admin,'Content-Type':'application/json'},
          body:JSON.stringify({p_owner:config.owner,...args})});
        if(!res.ok)throw Error('Storage');
        return res.json();
      };
      const redirect_uri=base+prefix+'/oauth/callback';
      async function token(params,refresh){
        const res=await send(oauth+(refresh?'refresh_token':'access_token'),{method:'POST',
          headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json',...(refresh&&{Authorization:'Bearer '+refresh})},
          body:new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,...params})});
        if(!res.ok)throw Error('Token');
        const result=await res.json();
        if(!result.access_token||!(result.expires_in>0)||!(result.refresh_token||refresh))throw Error('Token');
        return {access:result.access_token,refresh:result.refresh_token||refresh,expires:now()+result.expires_in*1000,user:result.user_id};
      }
      if(path==='/oauth/callback'&&req.method==='GET'){
        const query=new URL(req.url).searchParams,state=query.get('state'),code=query.get('code');
        if(!secretPattern.test(state)||!await rpc('consume',{p_state:await hash(state)}))return reply({error:'state'},400);
        if(!code)return reply({error:'cancelled'},400);
        const auth=await token({code,redirect_uri,grant_type:'authorization_code'});
        if(!auth.user||!idPattern.test(auth.user)||!await rpc('bind',{p_user:auth.user,p_credentials:await seal(config,auth)}))return reply({error:'binding'},409);
        return reply({connected:true});
      }
      if(req.method!=='POST')return reply({error:'method'},405);
      if(path.startsWith('/webhooks/data/')){
        if(await hash(path.slice(15))!==await hash(config.webhookKey))return reply({error:'forbidden'},403);
        if(Number(req.headers.get('content-length'))>65536)return reply({error:'size'},413);
        const raw=await req.text();
        if(raw.length>65536)return reply({error:'size'},413);
        const batch=JSON.parse(raw);
        if(!Array.isArray(batch)||batch.length>50)return reply({error:'format'},400);
        const entries=[];
        for(const encoded of batch){
          const data=JSON.parse(encoded);
          if(data.eventType==='authorizationChange'&&data.changeType==='delete'){
            if(!idPattern.test(data.userId)||!Number.isFinite(data.eventTime))return reply({error:'format'},400);
            entries.push({user:data.userId,revoked:data.eventTime});
          }else{
            for(const item of data.activityFiles){
              const url=fileURL(item);
              entries.push({user:item.userId,id:item.summaryId,secret:await seal(config,{url,start:item.startTimeInSeconds,sport:item.activityType})});
            }
          }
        }
        if(entries.length>100)return reply({error:'size'},413);
        await rpc('enqueue',{p_items:entries});
        return reply({ok:true});
      }
      if(path==='/workouts/sync'){
        const key=req.headers.get('x-zepp-job');
        if(!key||key.length!==72)return reply({error:'forbidden'},403);
        const task=await rpc('claim',{p_key:key});
        if(!task)return reply({idle:true});
        let result=null;
        try{
          let auth=await seal(config,task.credentials,true);
          const event=await seal(config,task.secret,true);
          const rotate=async()=>{
            const fresh=await token({grant_type:'refresh_token',refresh_token:auth.refresh},auth.refresh);
            if(fresh.user&&fresh.user!==auth.user)throw Error('Owner');
            auth={...fresh,user:auth.user};
            if(!await rpc('refresh',{p_lease:task.lease,p_credentials:await seal(config,auth)}))throw Error('Revoked');
          };
          if(auth.expires<=now()+60000)await rotate();
          const download=()=>send(fileURL({callbackURL:event.url,summaryId:task.id,userId:auth.user,fileType:'FIT'}),
            {headers:{Authorization:'Bearer '+auth.access}},65000);
          let file=await download();
          if(file.status===401){await rotate();file=await download();}
          if(!file.ok)throw Error('Download');
          const chunks=[],reader=file.body.getReader();
          let size=0;
          for(;;){
            const {done,value}=await reader.read();
            if(done)break;
            size+=value.length;
            if(size>8388608){await reader.cancel();throw Error('Size');}
            chunks.push(value);
          }
          const bytes=new Uint8Array(size);
          let pos=0;
          for(const chunk of chunks){bytes.set(chunk,pos);pos+=chunk.length;}
          result=fitSummary(bytes,await sdk(),event);
        }catch{ /* The queue retains the encrypted URL until the retry window closes. */ }
        const saved=await rpc('finish',{p_lease:task.lease,p_summary:result});
        return reply({saved},saved?200:503);
      }
      if(!['/oauth/start','/oauth/revoke'].includes(path))return reply({error:'not_found'},404);
      const authorization=req.headers.get('authorization');
      if(!authorization?.startsWith('Bearer '))return reply({error:'login'},401);
      const owner=await send(base+'/auth/v1/user',{headers:{authorization,apikey:env('SUPABASE_ANON_KEY')}});
      if(!owner.ok||(await owner.json()).id!==config.owner)return reply({error:'owner'},403);
      if(path==='/oauth/revoke'){
        const secret=await rpc('disconnect');
        if(secret){
          const auth=await seal(config,secret,true);
          const res=await send(api+'/users/-/thirdparty/unauthorize',{method:'POST',headers:{Authorization:'Bearer '+auth.access,'Content-Type':'application/json'}});
          if(!res.ok)return reply({error:'revoke_in_zepp'},502);
        }
        return reply({connected:false});
      }
      const state=random();
      if(!await rpc('start',{p_state:await hash(state)}))return reply({error:'approval_required'},403);
      const query=new URLSearchParams({client_id:config.clientId,response_type:'code',state,token:'["access","refresh"]'});
      return reply({url:'https://user.zepp.com/oauth2/index.html#/login?'+query});
    }catch{return reply({error:'unavailable'},503);}
  };
}
if(typeof Deno!=='undefined')Deno.serve(createZeppHandler({env:name=>Deno.env.get(name)}));

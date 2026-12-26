import test from 'node:test';
import assert from 'node:assert/strict';
import {createSuuntoHandler} from '../server/suunto-edge.js';

test('Suunto owner login, one-time callback and private workout preview', async () => {
  const base = 'https://example.supabase.co';
  const config = {owner:'owner', clientId:'id', clientSecret:'secret', subscriptionKey:'key', encryptionKey:'ab'.repeat(32)};
  const env = name => name === 'TRAIL_SUUNTO_CONFIG' ? JSON.stringify(config) : base;
  let row = {};
  const handler = createSuuntoHandler({env, fetch:async (url, options) => {
    if (url.endsWith('/user')) return Response.json({id:options.headers.authorization.slice(7)});
    if (url.includes('/rest/')) {
      if (options.method === 'GET') return Response.json([row]);
      if (options.method === 'PATCH' && new URL(url).searchParams.get('state_hash') !== 'eq.' + row.state_hash) return Response.json([]);
      Object.assign(row, JSON.parse(options.body));
      return Response.json([row]);
    }
    if (url.endsWith('/token')) return Response.json({access_token:'private',expires_in:3600});
    assert.equal(options.headers.Authorization,'Bearer private');
    assert.equal(options.headers['Ocp-Apim-Subscription-Key'],'key');
    return Response.json({payload:[{startTime:1000}, {startTime:2000, stopTime:62000, totalDistance:250, avgHR:115}]});
  }});
  const root = base + '/functions/v1/trail-suunto/';
  const post = (path, user='owner') => handler(new Request(root + path, {method:'POST', headers:{Authorization:'Bearer ' + user}}));
  assert.equal((await post('oauth/start','other')).status,403);
  assert.equal((await post('workouts/preview')).status,409);
  const auth = new URL((await (await post('oauth/start')).json()).url);
  const state = auth.searchParams.get('state');
  assert.equal(auth.searchParams.get('redirect_uri'), root + 'oauth/callback');
  const callback = value => handler(new Request(root + 'oauth/callback?code=abc&state=' + value));
  assert.equal((await callback('a'.repeat(64))).status,400);
  assert.equal((await callback(state)).status,200);
  assert.equal((await callback(state)).status,400);
  assert.ok(!JSON.stringify(row).includes('private'));
  const result = await (await post('workouts/preview')).json();
  assert.equal(result.workout.durationSeconds,60);
  assert.equal(result.workout.distanceMeters,250);
  assert.equal(result.workout.averageHeartRate,115);
});

test('automatic sync refreshes credentials, imports the first walk once and reads new pages',async()=>{
  const base='https://example.supabase.co';
  const config={owner:'owner',clientId:'id',clientSecret:'secret',subscriptionKey:'key',encryptionKey:'ab'.repeat(32)};
  const env=name=>name==='TRAIL_SUUNTO_CONFIG'?JSON.stringify(config):base;
  let time=Date.parse('2026-12-25T15:45:00+01:00'),cursor=0,refreshes=0;
  const row={},stored=new Map();
  const walk={workoutKey:'walk',activityId:1,startTime:1798209680544,stopTime:1798209775162,totalDistance:57.93,timeOffsetInMinutes:60};
  const handler=createSuuntoHandler({env,now:()=>time,fetch:async(url,options)=>{
    const data=options.body&&JSON.parse(typeof options.body==='string'?options.body:'{}');
    if(url.endsWith('/user'))return Response.json({id:'owner'});
    if(url.endsWith('/token')){
      const refresh=options.body.get('grant_type')==='refresh_token';
      if(refresh)refreshes++;
      return Response.json({access_token:'token'+refreshes,refresh_token:'refresh',expires_in:refresh?3600:1});
    }
    if(url.endsWith('suunto_claim'))return Response.json({lease:'lease',cursor});
    if(url.endsWith('suunto_finish')){
      assert.equal(data.p_retry,null);
      const before=stored.size;
      for(const item of data.p_rows)stored.set(item.key,item);
      cursor=data.p_cursor;
      return Response.json(stored.size-before);
    }
    if(url.includes('/rest/')){
      if(options.method==='GET')return Response.json([row]);
      Object.assign(row,data);
      return Response.json([row]);
    }
    assert.equal(options.headers.Authorization,'Bearer token1');
    const params=new URL(url).searchParams;
    if(!cursor)return Response.json({payload:[walk]});
    if(!params.get('offset')||params.get('offset')==='0')return Response.json({payload:Array(50).fill(walk)});
    return Response.json({payload:[{...walk,workoutKey:'run',startTime:time-120000,stopTime:time-60000,hrdata:{workoutAvgHR:133}}]});
  }});
  const root=base+'/functions/v1/trail-suunto/';
  const post=(path,headers)=>handler(new Request(root+path,{method:'POST',headers}));
  const start=await (await post('oauth/start',{Authorization:'Bearer owner'})).json();
  const state=new URL(start.url).searchParams.get('state');
  assert.equal((await handler(new Request(root+'oauth/callback?code=abc&state='+state))).status,200);
  const sync=async()=> (await post('workouts/sync',{'x-suunto-job':'a'.repeat(72)})).json();
  assert.equal((await post('workouts/sync',{})).status,403);
  assert.equal((await sync()).written,1);
  assert.equal(stored.get('walk').seconds,94.618);
  time+=1800000;
  assert.equal((await sync()).written,1);
  assert.equal((await sync()).written,0);
  assert.equal(stored.size,2);
  assert.equal(stored.get('run').bpm,133);
  assert.equal(refreshes,1);
});

test('Portal authorization uses a one-time athlete state and leaves the existing owner connection untouched',async()=>{
  const base='https://example.supabase.co';
  const config={owner:'owner',clientId:'id',clientSecret:'secret',subscriptionKey:'key',encryptionKey:'ab'.repeat(32)};
  const env=name=>name==='TRAIL_SUUNTO_CONFIG'?JSON.stringify(config):base;
  const token=user=>'header.'+btoa(JSON.stringify({user}))+'.signature';
  let ownerRow={},pending,attachment,account='owner';
  const handler=createSuuntoHandler({env,fetch:async(url,options)=>{
    if(url.endsWith('/user'))return Response.json({id:'owner'});
    if(url.endsWith('/token'))return Response.json({access_token:token(account),expires_in:3600});
    if(url.endsWith('trail_suunto_web')){
      const {p_action:action,p_data:data}=JSON.parse(options.body);
      if(action==='start'){pending=data.state;return Response.json(true);}
      if(action==='redeem'){
        if(data.state!==pending)return Response.json(null);
        pending=null;
        return Response.json({lease:'lease',ownerCredentials:ownerRow.credentials});
      }
      if(action==='attach'){attachment=data;return Response.json(true);}
      throw Error('unexpected portal call');
    }
    if(url.includes('/trail_suunto_pilot?')){
      Object.assign(ownerRow,JSON.parse(options.body));return Response.json([ownerRow]);
    }
    throw Error('unexpected URL');
  }});
  const root=base+'/functions/v1/trail-suunto/';
  const post=(path,data,headers={})=>handler(new Request(root+path,{method:'POST',headers,body:JSON.stringify(data)}));
  const callback=state=>handler(new Request(root+'oauth/callback?code=demo&state='+state));
  const begin=async response=>new URL((await response.json()).url).searchParams.get('state');
  const ownerState=await begin(await post('oauth/start',{}, {Authorization:'Bearer owner'}));
  assert.equal((await callback(ownerState)).status,200);
  const saved=structuredClone(ownerRow);
  const headers={'x-trail-suunto-portal':'b'.repeat(64)};
  assert.equal((await post('portal',{action:'start',actor:'athlete'})).status,403);
  assert.equal((await post('portal',{action:'start',actor:'owner'},headers)).status,403);
  const start=async()=>begin(await post('portal',{action:'start',actor:'athlete'},headers));
  assert.equal((await callback(await start())).status,409);
  assert.equal(attachment,undefined);
  account='athlete';
  const state=await start();
  assert.equal((await callback(state)).status,303);
  assert.equal((await callback(state)).status,400);
  assert.ok(attachment.credentials.ciphertext);
  assert.deepEqual(ownerRow,saved);
});

test('Only signed workout notifications reach storage and the sender is matched to the correct account',async()=>{
  const config={owner:'owner',clientId:'id',clientSecret:'secret',subscriptionKey:'key',encryptionKey:'ab'.repeat(32)};
  const secret='test-only-notification-secret',base='https://example.supabase.co';
  const env=name=>name==='TRAIL_SUUNTO_CONFIG'?JSON.stringify(config):name==='TRAIL_SUUNTO_NOTIFICATION_SECRET'?secret:base;
  let row={};
  const writes=[];
  const handler=createSuuntoHandler({env,fetch:async(url,options)=>{
    if(url.endsWith('/user'))return Response.json({id:'owner'});
    if(url.endsWith('/token'))return Response.json({access_token:'header.'+btoa(JSON.stringify({user:'owner'}))+'.signature',expires_in:3600});
    if(url.endsWith('trail_suunto_notification')){
      writes.push(JSON.parse(options.body));return Response.json('stored');
    }
    if(url.includes('/trail_suunto_pilot?')){
      if(options.body)Object.assign(row,JSON.parse(options.body));
      return Response.json([row]);
    }
    throw Error('Unexpected outbound request');
  }});
  const root=base+'/functions/v1/trail-suunto/';
  const start=await handler(new Request(root+'oauth/start',{method:'POST',headers:{Authorization:'Bearer owner'}}));
  const state=new URL((await start.json()).url).searchParams.get('state');
  assert.equal((await handler(new Request(root+'oauth/callback?code=demo&state='+state))).status,200);
  const post=(body,signature)=>handler(new Request(root+'workouts/notify',{method:'POST',
    headers:{'Content-Type':'application/json',...(signature&&{'X-HMAC-SHA256-Signature':signature})},body}));
  const {createHmac}=await import('node:crypto');
  const sign=body=>createHmac('sha256',secret).update(body).digest('hex');
  const workout={workoutKey:'abc',activityId:1,startTime:Date.now()-60000,totalTime:60,hrdata:{workoutAvgHR:125},startPosition:{x:1,y:2}};
  const body=JSON.stringify({type:'WORKOUT_CREATED',username:'owner',workout});
  assert.equal((await post(body)).status,401);
  assert.equal((await post(body+' ',sign(body))).status,401);
  const sleep=JSON.stringify({type:'SUUNTO_247_SLEEP_CREATED'});
  assert.equal((await post(sleep,sign(sleep))).status,200);
  assert.equal(writes.length,0);
  assert.equal((await post(body,sign(body))).status,200);
  const second=JSON.stringify({type:'WORKOUT_CREATED',username:'athlete',workout});
  assert.equal((await post(second,sign(second))).status,200);
  assert.deepEqual(writes.map(w=>w.p_owner_match),[true,false]);
  assert.equal(writes[1].p_workout.bpm,125);
  assert.equal(writes[1].p_workout.startPosition,undefined);
  assert.equal(writes[1].p_user_hash.length,64);
});

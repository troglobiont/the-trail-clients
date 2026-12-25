import test from 'node:test';
import assert from 'node:assert/strict';
import {createZeppHandler,fitSummary} from '../server/zepp-edge.js';

const base='https://test.supabase.co';
const root=base+'/functions/v1/trail-zepp';
const config={owner:'test-owner',clientId:'client',clientSecret:'test',encryptionKey:'a'.repeat(64),webhookKey:'b'.repeat(64)};
const settings={TRAIL_ZEPP_CONFIG:JSON.stringify(config),SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:'test',SUPABASE_ANON_KEY:'test'};
const start=Date.parse('2026-12-25T14:41:20Z')/1000;
const item={userId:'test-user',summaryId:'123-file',fileType:'FIT',startTimeInSeconds:start,activityType:'WALKING',
  callbackURL:'https://api-open.zepp.com/api/activity/file?id=123&token=example-token'};
const event=x=>JSON.stringify([JSON.stringify({activityFiles:[x]})]);
const hook='/webhooks/data/'+config.webhookKey;
const call=(handler,path,body,headers={})=>handler(new Request(root+path,{method:body?'POST':'GET',body,headers}));
test('closed by default and no unauthorized notifications or foreign URLs',async()=>{
  let calls=0;
  const handler=createZeppHandler({env:name=>settings[name],fetch:async()=>{calls++;throw Error('unexpected');}});
  assert.equal((await call(handler,hook,event(item))).status,503);
  settings.TRAIL_ZEPP_APPROVED='true';
  assert.equal((await call(handler,'/webhooks/data',event(item))).status,404);
  assert.equal((await call(handler,hook+'x',event(item))).status,403);
  for(const callbackURL of [item.callbackURL.replace('zepp.com','zepp.com.example.org'),item.callbackURL.replace('https:','http:'),item.callbackURL+'&other=1']){
    assert.equal((await call(handler,hook,event({...item,callbackURL}))).status,503);
  }
  assert.equal(calls,0);
});

test('owner authorization, replay prevention, queued FIT download, refresh and revocation',async()=>{
  const env=name=>name==='TRAIL_ZEPP_APPROVED'?'true':settings[name];
  const pending=new Map();
  let state,connection,downloads=0,refreshes=0,saved;
  const sdk=process.env.TRAIL_FIT_SDK?await import(process.env.TRAIL_FIT_SDK):{
    Stream:{fromByteArray:bytes=>bytes},Decoder:class{
      checkIntegrity(){return true}
      read(){return {messages:{sessionMesgs:[{startTime:start-631065600,totalTimerTime:95,totalDistance:57.93,avgHeartRate:127}]},errors:[]}}
    }};
  let fixture=new Uint8Array([1]);
  if(sdk.Encoder){
    const encoder=new sdk.Encoder();
    encoder.writeMesg({mesgNum:0,type:'activity',manufacturer:'development',timeCreated:new Date(start*1000)});
    encoder.writeMesg({mesgNum:18,startTime:new Date(start*1000),timestamp:new Date((start+95)*1000),
      totalTimerTime:95,totalDistance:57.93,avgHeartRate:127,sport:'walking'});
    encoder.writeMesg({mesgNum:34,timestamp:new Date((start+95)*1000),localTimestamp:start+95+3600-631065600});
    fixture=encoder.close();
    const result=fitSummary(fixture,sdk,{start});
    assert.equal(result.offset,60);
    assert.throws(()=>fitSummary(fixture.slice(0,-1),sdk,{start}));
  }
  const handler=createZeppHandler({env,sdk:async()=>sdk,fetch:async(url,opts)=>{
    if(url.endsWith('/user'))return Response.json({id:opts.headers.authorization.slice(7)});
    if(url.startsWith('https://auth.zepp.com')){
      if(url.endsWith('refresh_token')){refreshes++;assert.equal(opts.headers.Authorization,'Bearer refresh');}
      return Response.json({user_id:item.userId,access_token:'access',refresh_token:'refresh',expires_in:refreshes?3600:20});
    }
    if(url===item.callbackURL){
      assert.equal(opts.redirect,'error');
      assert.equal(opts.headers.Authorization,'Bearer access');
      if(++downloads===1)return new Response(null,{status:503});
      return new Response(fixture);
    }
    const args=JSON.parse(opts.body||'{}');
    switch(url.split('trail_zepp_').pop()){
      case 'start':state=args.p_state;return Response.json(true);
      case 'consume':{const valid=state===args.p_state;state=null;return Response.json(valid);}
      case 'bind':connection=args.p_credentials;return Response.json(true);
      case 'enqueue':for(const x of args.p_items)if(x.user===item.userId)pending.set(x.id,x.secret);return Response.json(null);
      case 'claim':return Response.json({id:item.summaryId,lease:'lease',credentials:connection,secret:pending.get(item.summaryId)});
      case 'refresh':connection=args.p_credentials;return Response.json(true);
      case 'finish':saved=args.p_summary;return Response.json(!!saved);
      case 'disconnect':{const old=connection;connection=null;return Response.json(old);}
      default:if(url.endsWith('unauthorize'))return Response.json({});throw Error('Unexpected');
    }
  }});
  const owner={authorization:'Bearer test-owner'};
  assert.equal((await call(handler,'/oauth/start','{}',{authorization:'Bearer invalid'})).status,403);
  const login=await (await call(handler,'/oauth/start','{}',owner)).json();
  const nonce=new URLSearchParams(login.url.split('?')[1]).get('state');
  const callback='/oauth/callback?code=abc&state='+nonce;
  assert.equal((await call(handler,callback)).status,200);
  assert.equal((await call(handler,callback)).status,400);
  assert.ok(!JSON.stringify(connection).includes('access'));
  for(const entry of [item,item,{...item,userId:'stranger'}])assert.equal((await call(handler,hook,event(entry))).status,200);
  assert.equal(pending.size,1);
  assert.equal(downloads,0);
  const poll=()=>call(handler,'/workouts/sync','{}',{'x-zepp-job':'a'.repeat(72)});
  assert.equal((await poll()).status,503);
  assert.equal((await poll()).status,200);
  assert.equal(refreshes,1);
  assert.equal(saved.seconds,95);
  assert.equal(saved.bpm,127);
  assert.equal(saved.meters,57.93);
  assert.equal((await call(handler,'/oauth/revoke','{}',owner)).status,200);
  assert.equal(connection,null);
});

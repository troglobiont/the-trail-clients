import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortalGateway} from '../portal/gateway.mjs';

const origin='https://beta.example.test';
const user='22222222-2222-4222-8222-222222222222';
const token='header.'+btoa(JSON.stringify({session_id:user}))+'.sig';
function portal(actor,mode='athlete'){
  const actions=[];
  const gateway=createPortalGateway({closedBeta:true,origin,authURL:origin+'/auth',restURL:origin+'/rest',
    authKey:'test',gatewayToken:'test',now:()=>new Date('2026-12-23T12:00:00Z'),
    fetcher:async url=>{
      if(url.endsWith('/user'))return Response.json({id:user,email:'test@example.test'});
      if(url.endsWith('beta_state'))return Response.json({mode,admin:actor==='owner'});
      if(url.endsWith('suunto_actor'))return Response.json(actor);
      if(url.endsWith('suunto_admin'))return Response.json({enabled:true});
      if(url.endsWith('portal_source'))return Response.json({data:{clients:{test:{id:'test',name:'Спортсмен',role:'Клиент',status:'Активный'}}},clientId:'test',weeks:[],results:[]});
      throw Error('Unexpected RPC');
    },suunto:async data=>{
      actions.push(data);
      return data.action==='start'?{url:'https://cloudapi-oauth.suunto.com/oauth/authorize?state=web-'+'a'.repeat(64)}:
        {connected:true,workouts:[{start:'2026-12-23T17:00:00Z',seconds:40,activity:0,meters:30}]};
    }});
  const call=(path,body)=>gateway(new Request(origin+'/api/'+path,{headers:{origin,cookie:'__Host-trail_athlete_access='+token,'Content-Type':'application/json'},
    ...(body&&{method:'POST',body:JSON.stringify(body)})}));
  return {actions,call};
}

test('The portal accepts consent only from the athlete and ignores any supplied account identifier',async()=>{
  const {call,actions}=portal('athlete');
  assert.equal((await call('suunto',{action:'start'})).status,400);
  assert.equal((await call('suunto',{action:'start',actor:'owner',consent:true})).status,200);
  assert.deepEqual(actions,[{actor:'athlete',action:'start'}]);
  assert.equal((await call('admin/suunto',{enabled:true})).status,403);
});

test('Owners keep their saved connection and cannot start or remove the athlete connection as themselves',async()=>{
  const {call,actions}=portal('owner');
  assert.equal((await call('suunto',{action:'start',consent:true})).status,403);
  assert.equal((await call('suunto',{action:'disconnect'})).status,403);
  const view=await (await call('me')).json();
  assert.equal(view.suunto.connected,true);
  assert.equal(view.calendar.activities[0].title,'Ходьба');
  assert.deepEqual(actions,[{actor:'owner',week:'2026-12-21',action:'read'}]);
});

test('A lead and any third athlete cannot access Suunto',async()=>{
  for(const trial of [portal(null),portal('athlete','lead')]){
    assert.equal((await trial.call('suunto',{action:'start',consent:true})).status,403);
    const view=await (await trial.call('me')).json();
    assert.equal(view.suunto,undefined);
    assert.deepEqual(trial.actions,[]);
  }
});

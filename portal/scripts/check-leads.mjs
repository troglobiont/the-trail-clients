import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const stage=JSON.parse(await readFile(process.argv[2],'utf8'));
assert.equal(new URL(stage.origin).hostname,'127.0.0.1');
const leadEmail='new-lead@example.com',otherEmail='other-mail@example.com';
async function call(path,cookie,body,status=200){
  const response=await fetch(stage.origin+'/api/'+path,{method:body?'POST':'GET',
    headers:{origin:stage.origin,'Content-Type':'application/json',cookie:cookie||''},body:body?JSON.stringify(body):undefined});
  assert.equal(response.status,status,path+' '+response.status);
  assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  return response;
}
const read=async(cookie,path='me')=>(await call(path,cookie)).json();
async function login(email){
  // The local Auth service throttles consecutive mail requests for the same address.
  await new Promise(resolve=>setTimeout(resolve,1100));
  await call('auth/code',null,{email},202);
  const mail=await fetch(stage.mailbox+'/code?email='+encodeURIComponent(email),{headers:{Authorization:'Bearer '+stage.controlKey}});
  assert.equal(mail.status,200);
  const {code}=await mail.json();
  const r=await call('auth/verify',null,{email,code});
  const cookies=r.headers.getSetCookie();
  assert.ok(cookies.some(c=>c.includes('Max-Age=2592000')));
  return cookies.map(c=>c.split(';')[0]).join('; ');
}
await call('auth/code',null,{email:'outside@example.com'},202);
await call('auth/verify',null,{email:'outside@example.com',code:'123456'},400);
const admin=await login(stage.first.email);
assert.equal((await read(admin)).admin,true);
assert.deepEqual((await read(admin,'admin/leads')).leads,[]);
const lead=await login(leadEmail);
assert.deepEqual(await read(lead),{mode:'lead',email:leadEmail,request:null});
for(const path of ['admin/leads','tests','knowledge','guides/'+stage.first.workout+'/step'])await call(path,lead,null,403);
await call('result',lead,{workout:stage.first.workout,status:'completed',comment:''},403);
await call('access/request',lead,{kind:'contact',message:'Хочу бегать в группе'});
await call('access/request',lead,{kind:'link',message:'Дубль'},409);
const leadAgain=await login(leadEmail);
assert.equal((await read(leadAgain)).request,'contact');
const list=async()=>(await read(admin,'admin/leads')).leads;
assert.equal((await list()).length,1);
const decision={confirmed:true,id:(await list())[0].id,name:'Новый Тестовый'};
await call('admin/leads',lead,decision,403);
await call('admin/leads',admin,decision);
await call('me',leadAgain,null,403);
assert.equal((await read(await login(leadEmail))).profile.name,decision.name);
console.log('Lead, duplicate prevention, private data isolation, conversion and fresh login: OK');
const pending=await login(stage.second.email);
assert.equal((await read(pending)).mode,'pending');
await call('access/request',pending,{kind:'access',message:''});
const request=(await list())[0];
assert.equal(request.clientId,stage.second.client);
await call('admin/leads',admin,{id:request.id,clientId:stage.first.client,confirmed:true},409);
await call('admin/leads',admin,{id:request.id,clientId:stage.second.client,confirmed:true});
const active=await login(stage.second.email);
const previous=await read(active);
assert.ok(previous.calendar.sessions.some(item=>item.id===stage.second.workout));
assert.equal(previous.admin,undefined);
console.log('Existing card, request, approval and private calendar: OK');
const other=await login(otherEmail);
assert.equal((await read(other)).mode,'lead');
await call('access/request',other,{kind:'link',message:'Борис Синтетический'});
const id=(await list())[0].id;
await call('admin/leads',admin,{id,clientId:stage.second.client,confirmed:false},400);
await call('admin/leads',admin,{id,clientId:stage.first.client,confirmed:true},409);
await call('admin/leads',admin,{id,clientId:stage.second.client,confirmed:true});
await call('me',active,null,403);
await call('me',other,null,403);
const replacement=await login(otherEmail);
const current=await read(replacement);
assert.equal(current.profile.email,otherEmail);
assert.equal(current.profile.name,previous.profile.name);
assert.deepEqual(current.calendar,previous.calendar);
assert.deepEqual(current.billing,previous.billing);
assert.deepEqual(await list(),[]);
await call('auth/logout',replacement,{});
await call('me',replacement,null,401);
console.log('Second address, verified reassignment, preserved history, revoked sessions and logout: OK');

import test from 'node:test';
import assert from 'node:assert/strict';
import {createPortalApp} from '../portal/app-server.mjs';

test('single tester beta serves the login page but rejects other accounts and uninvited mail',async()=>{
  const origin='https://beta.example.test';
  const betaTester={id:'11111111-1111-4111-8111-111111111111',email:'tester@example.test'};
  const calls=[];
  const app=createPortalApp({origin,betaTester,authURL:origin+'/auth',restURL:origin+'/rest',
    authKey:'test',gatewayToken:'test',fetcher:async url=>{
      calls.push(url);
      if(url.endsWith('/user'))return Response.json({...betaTester,id:'22222222-2222-4222-8222-222222222222'});
      return Response.json(true);
    }},async()=>'login');
  const request=(path,body)=>app(new Request(origin+path,{method:body?'POST':'GET',
    headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)}));
  assert.equal((await request('/')).status,200);
  assert.equal((await request('/api/me')).status,401);
  const other={email:'other@example.test'};
  assert.equal((await request('/api/auth/code',other)).status,202);
  assert.equal((await request('/api/auth/verify',{...other,code:'123456'})).status,400);
  assert.deepEqual(calls,[]);
  assert.equal((await request('/api/auth/code',{email:betaTester.email})).status,202);
  assert.deepEqual(calls,[origin+'/rest/rpc/trail_athlete_portal_invited',origin+'/auth/otp']);
  const token='test.'+btoa(JSON.stringify({session_id:betaTester.id}))+'.test';
  const foreign=await app(new Request(origin+'/api/me',{headers:{cookie:'__Host-trail_athlete_access='+token}}));
  assert.equal(foreign.status,403);
  assert.equal(calls.at(-1),origin+'/auth/user');
});

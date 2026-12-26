import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudAPI} from '../src/cloud-api.js';
import {authorizationLink} from '../src/device-sources.js';
import {adminSections, previewRoute} from '../src/role-preview.js';

test('Only the superadmin can open the integration management page',()=>{
  for(const role of ['superadmin','coach','accountant','athlete']){
    assert.equal(adminSections(role).some(section=>section.key==='integrations'),role==='superadmin');
    assert.equal(previewRoute('#admin/integrations',{role})==='#admin/integrations',role==='superadmin');
  }
});

test('Reading a profile uses only the selected athlete, and never starts a new connection',async()=>{
  const calls=[];
  const api=createCloudAPI({url:'https://test.supabase.co',key:'sb_publishable_demo',request:async options=>{
    calls.push(options);
    return {status:200,data:{clientId:'athlete',sources:[]}};
  }});
  await api.deviceSources('athlete',null,'session');
  await api.deviceSources('athlete',{provider:'polar',enabled:false},'session');
  assert.deepEqual(calls.map(call=>call.data),[
    {p_client:'athlete'},{p_client:'athlete',p_provider:'polar',p_enabled:false}
  ]);
  assert.ok(calls.every(call=>call.url.endsWith('/rpc/trail_device_sources')&&call.headers.Authorization==='Bearer session'));
  await api.deviceAuthorization('suunto','session');
  assert.ok(calls.at(-1).url.endsWith('/trail-suunto/oauth/start'));
  assert.throws(()=>api.deviceAuthorization('other','session'));
});

test('The login link must belong to the chosen service and include a state',()=>{
  const polar='https://flow.polar.com/oauth2/authorization?state=abc';
  const suunto='https://cloudapi-oauth.suunto.com/oauth/authorize?state=abc';
  assert.equal(authorizationLink('polar',polar),polar);
  assert.equal(authorizationLink('suunto',suunto),suunto);
  assert.throws(()=>authorizationLink('polar',suunto));
  assert.throws(()=>authorizationLink('polar',polar.replace('polar.com','polar.com.example')));
  assert.throws(()=>authorizationLink('polar',polar.split('?')[0]));
});

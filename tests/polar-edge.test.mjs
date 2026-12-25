import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createPolarHandler} from '../server/polar-edge.js';

const origin = 'https://polar-fixture.supabase.co';
const endpoint = origin + '/functions/v1/trail-polar';
const callback = endpoint + '/oauth/callback';
const preview = endpoint + '/exercises/preview';
const owner = '2a712257-556a-4eb4-9df3-26eed4f92d1b';
const now = 1_795_630_000_000;
const config = {owner, clientId:'fixture-id', clientSecret:'fixture-secret', encryptionKey:Buffer.alloc(32, 9).toString('base64url')};

function fixture({registeredMember, duplicate = false, exercises = [], exercisesStatus = 200} = {}) {
  let pending = null;
  let connection = null;
  let exchanged = 0;
  let exerciseReads = 0;
  let time = now;
  let since = null;
  const saved = new Map();
  const values = {
    TRAIL_POLAR_ENABLE_PILOT:'true', TRAIL_POLAR_CONFIG:JSON.stringify(config),
    SUPABASE_URL:origin, SUPABASE_ANON_KEY:'anon-fixture', SUPABASE_SERVICE_ROLE_KEY:'private-fixture'
  };
  const handler = createPolarHandler({env:name => values[name], now:() => time, fetch:async (address, options) => {
    const url = new URL(address);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({id:options.headers.authorization === 'Bearer pilot' ? owner : 'other'});
    }
    if (url.pathname.endsWith('/trail_polar_pending')) {
      if (options.method === 'POST') {
        pending = JSON.parse(options.body);
        return new Response(null, {status:201});
      }
      assert.equal(options.method, 'DELETE');
      const isCurrent = pending?.state_hash === url.searchParams.get('state_hash')?.slice(3) &&
        pending?.expires_at > url.searchParams.get('expires_at')?.slice(3);
      if (!isCurrent) return Response.json([]);
      pending = null;
      return Response.json([{owner}]);
    }
    if (url.href === 'https://polarremote.com/v2/oauth2/token') {
      exchanged++;
      assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('fixture-id:fixture-secret').toString('base64'));
      assert.equal(options.body.get('redirect_uri'), callback);
      assert.equal(options.body.get('code'), 'polar-code');
      return Response.json({access_token:'test-athlete-secret', expires_in:31535999, x_user_id:10579});
    }
    if (url.href === 'https://www.polaraccesslink.com/v3/users') {
      assert.equal(options.headers.Authorization, 'Bearer test-athlete-secret');
      assert.equal(JSON.parse(options.body)['member-id'], owner);
      return new Response(null, {status:duplicate ? 409 : 201});
    }
    if (url.href === 'https://www.polaraccesslink.com/v3/users/10579') return Response.json({'member-id':registeredMember});
    if (url.href === 'https://www.polaraccesslink.com/v3/exercises') {
      exerciseReads++;
      assert.equal(options.headers.Authorization, 'Bearer test-athlete-secret');
      return exercisesStatus === 200 ? Response.json(exercises) : new Response(null, {status:exercisesStatus});
    }
    if (url.pathname.endsWith('/trail_polar_claim')) return Response.json({lease:'fixture',since});
    if (url.pathname.endsWith('/trail_polar_finish')) {
      const {p_rows:rows} = JSON.parse(options.body);
      const before = saved.size;
      for (const row of rows) {
        saved.set(row.key,row);
        since ??= row.uploaded;
      }
      return Response.json(saved.size-before);
    }
    assert.equal(url.pathname, '/rest/v1/trail_polar_connections');
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('owner'), 'eq.' + owner);
      assert.equal(url.searchParams.get('select'), 'polar_user_id,credentials');
      return Response.json(connection ? [connection] : []);
    }
    assert.equal(url.searchParams.get('on_conflict'), 'owner,polar_user_id');
    connection = JSON.parse(options.body);
    return new Response(null, {status:201});
  }});
  return {handler, saved, pending:() => pending, connection:() => connection, exchanged:() => exchanged, exerciseReads:() => exerciseReads,
    advance:minutes => { time += minutes * 60_000; }};
}

async function start(handler) {
  const response = await handler(new Request(endpoint + '/oauth/start', {method:'POST', headers:{Authorization:'Bearer pilot'}}));
  assert.equal(response.status, 200);
  const url = new URL((await response.json()).url);
  assert.equal(url.origin + url.pathname, 'https://flow.polar.com/oauth2/authorization');
  assert.equal(url.searchParams.get('redirect_uri'), callback);
  assert.equal(url.searchParams.get('scope'), 'accesslink.read_all');
  return url.searchParams.get('state');
}

const walk = {id:'walk',start_time:'2026-12-25T17:36:21',start_time_utc_offset:60,
  upload_time:'2026-12-25T16:38:00Z',duration:'PT75S',distance:37,sport:'OTHER',detailed_sport_info:'OTHER_OUTDOOR'};
async function connected(exercises){
  const pilot = fixture({exercises});
  const state = await start(pilot.handler);
  assert.equal((await pilot.handler(new Request(callback+'?code=polar-code&state='+state))).status,200);
  return {...pilot,sync:()=>pilot.handler(new Request(endpoint+'/exercises/sync',{method:'POST',headers:{'x-polar-job':'x'.repeat(72)}}))};
}
test('first import selects the walk only, then accepts new activities without duplication', async () => {
  const exercises = [{...walk,id:'old',start_time:'2026-12-24T09:00:00',upload_time:'2026-12-24T08:30:00Z'}, walk];
  const {handler,saved,sync} = await connected(exercises);
  assert.equal((await handler(new Request(endpoint+'/exercises/sync',{method:'POST'}))).status,403);
  assert.deepEqual(await (await sync()).json(),{checked:1,written:1});
  assert.equal(saved.get('walk').start,'2026-12-25T16:36:21.000Z');
  assert.deepEqual(await (await sync()).json(),{checked:1,written:0});
  exercises.push({...walk,id:'run',sport:'RUNNING',detailed_sport_info:null,upload_time:'2026-12-26T10:00:00Z',
    start_time:'2026-12-26T09:00:00',duration:'PT1H2M3S',heart_rate:{average:135,maximum:159}});
  assert.deepEqual(await (await sync()).json(),{checked:2,written:1});
  assert.equal(saved.get('run').seconds,3723);
  assert.equal(saved.get('run').bpm,135);
  assert.equal(saved.get('run').max_bpm,159);
});
test('missing offset and expired authorization cannot create a calendar record', async () => {
  const {saved,sync,advance} = await connected([{...walk,start_time_utc_offset:null}]);
  assert.equal((await (await sync()).json()).error,'Polar offset');
  advance(366*1440);
  assert.equal((await (await sync()).json()).error,'polar_reauthorization_required');
  assert.equal(saved.size,0);
});

test('published contracts report health and keep the pilot closed before configuring access', async () => {
  const handler = createPolarHandler({env:() => undefined, fetch:() => assert.fail('unexpected network call')});
  const health = await handler(new Request(origin + '/trail-polar/status'));
  assert.deepEqual(await health.json(), {status:'ok'});
  assert.equal((await handler(new Request(callback))).status, 503);
  assert.equal((await handler(new Request(callback, {method:'POST'}))).status, 405);
  assert.equal((await handler(new Request(endpoint + '/oauth/start', {method:'POST'}))).status, 503);
});

test('only the pilot owner starts authorization and the state hashes, expires and is consumed only once', async () => {
  const {handler, pending, connection, exchanged, advance} = fixture();
  assert.equal((await handler(new Request(endpoint + '/oauth/start', {method:'POST'}))).status, 401);
  assert.equal((await handler(new Request(endpoint + '/oauth/start', {method:'POST', headers:{Authorization:'Bearer other'}}))).status, 403);
  let state = await start(handler);
  assert.equal(pending().state_hash, createHash('sha256').update(state).digest('hex'));
  await handler(new Request(callback + '?code=polar-code&state=' + '0'.repeat(64)));
  assert.equal(exchanged(), 0);
  advance(11);
  assert.equal((await handler(new Request(callback + '?code=polar-code&state=' + state))).status, 400);
  state = await start(handler);
  const request = new Request(callback + '?code=polar-code&state=' + state);
  assert.equal((await handler(request)).status, 200);
  assert.equal((await handler(request)).status, 400);
  assert.equal(exchanged(), 1);
  assert.equal(connection().polar_user_id, 10579);
  assert.doesNotMatch(JSON.stringify(connection()), /test-athlete-secret/);
});

test('denying consent consumes state without contacting Polar token endpoint', async () => {
  const {handler, exchanged} = fixture();
  const state = await start(handler);
  const response = await handler(new Request(callback + '?error=access_denied&state=' + state));
  assert.equal(response.status, 200);
  assert.match(await response.text(), /declined/);
  assert.equal(exchanged(), 0);
});

test('Polar duplicate registration is accepted only when the member belongs to the pilot owner', async () => {
  for (const registeredMember of [owner, 'someone-else']) {
    const {handler, connection} = fixture({registeredMember, duplicate:true});
    const state = await start(handler);
    const result = await handler(new Request(callback + '?code=polar-code&state=' + state));
    assert.equal(result.status, registeredMember === owner ? 200 : 409);
    assert.equal(Boolean(connection()), registeredMember === owner);
  }
});

test('workout preview decrypts only the owner token and returns only permitted fields from the latest upload', async () => {
  const {handler, exerciseReads} = fixture({exercises:[
    {upload_time:'2026-11-25T07:02:00Z', start_time:'2026-11-25T07:00:00'},
    {upload_time:'2026-11-26T07:02:00Z', start_time:'2026-11-26T07:00:00', duration:'PT40M',
      sport:'RUNNING', distance:7000, heart_rate:{average:148, maximum:170}, has_route:true,
      id:'exercise-id', route:[{latitude:44.8, longitude:20.5}], device_id:'device-id'}
  ]});
  assert.equal((await handler(new Request(preview, {method:'POST'}))).status, 401);
  const request = (token = 'pilot') => new Request(preview, {method:'POST', headers:{Authorization:'Bearer ' + token}});
  assert.equal((await handler(request('other'))).status, 403);
  assert.equal((await handler(request())).status, 409);
  assert.equal(exerciseReads(), 0);
  const state = await start(handler);
  assert.equal((await handler(new Request(callback + '?code=polar-code&state=' + state))).status, 200);
  assert.deepEqual(await (await handler(request())).json(), {count:2, latest:{
    source:'Polar', startedAt:'2026-11-26T07:00:00', duration:'PT40M', sport:'RUNNING',
    distanceMeters:7000, averageHeartRate:148, maximumHeartRate:170, hasRoute:true
  }});
  assert.equal(exerciseReads(), 1);
});

test('workout preview distinguishes an empty result from expired access and missing Polar consent', async () => {
  for (const [upstream, expected, body] of [
    [204, 200, {count:0, latest:null}],
    [401, 409, {error:'polar_reauthorization_required'}],
    [403, 409, {error:'polar_consent_required'}],
    [429, 429, {error:'polar_rate_limited'}]
  ]) {
    const {handler} = fixture({exercisesStatus:upstream});
    const state = await start(handler);
    assert.equal((await handler(new Request(callback + '?code=polar-code&state=' + state))).status, 200);
    const result = await handler(new Request(preview, {method:'POST', headers:{Authorization:'Bearer pilot'}}));
    assert.equal(result.status, expected);
    assert.deepEqual(await result.json(), body);
  }
});

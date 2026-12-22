import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const stage=JSON.parse(await readFile(process.argv[2],'utf8'));
const mail=async (path,method='GET')=>fetch(stage.mailbox+path,{method,headers:{Authorization:'Bearer '+stage.controlKey}});
const http=(path,{cookie,method='GET',body,origin=stage.origin}={})=>fetch(stage.origin+path,{method,
  headers:{...(stage.preview&&{Authorization:'Basic '+Buffer.from(stage.preview.username+':'+stage.preview.password).toString('base64')}),
    ...(cookie&&{Cookie:cookie}),...(method==='POST'&&{Origin:origin,'Content-Type':'application/json'})},
  ...(body!==undefined&&{body:JSON.stringify(body)})});
function session(response){
  const values=response.headers.getSetCookie();
  assert.equal(values.length,2);
  assert.ok(values.every(value=>value.includes('HttpOnly')&&value.includes('SameSite=Strict')));
  return values.map(value=>value.split(';')[0]).join('; ');
}
async function delayedCode(email){
  for(let attempt=0;attempt<36;attempt++){
    const preview=stage.previewInbox?await http('/__beta/inbox'):null;
    if(preview)assert.equal(preview.status,200);
    const previewRow=preview?(await preview.text()).split(email.replace('@',' @ ')+') — ')[1]:null;
    const previewCode=previewRow?.match(/^<strong>(\d{6})<\/strong>/)?.[1];
    if(preview&&!previewCode){
      await new Promise(resolve=>setTimeout(resolve,150));
      continue;
    }
    const result=await mail('/code?email='+encodeURIComponent(email));
    if(result.ok){
      const {code}=await result.json();
      if(preview)assert.equal(previewCode,code);
      return code;
    }
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error('Test OTP did not arrive');
}
async function login(account) {
  const sent=await http('/api/auth/code',{method:'POST',body:{email:account.email}});
  assert.equal(sent.status,202,await sent.text());
  const code=await delayedCode(account.email);
  const verified=await http('/api/auth/verify',{method:'POST',body:{email:account.email,code}});
  assert.equal(verified.status,200,await verified.text());
  return session(verified);
}
const read=async cookie=>{
  const r=await http('/api/me',{cookie});
  assert.equal(r.status,200,await r.clone().text());
  assert.equal(r.headers.get('Cache-Control'),'private, no-store');
  return r.json();
};
const rpc=async (name,token,body)=>fetch(stage.restURL+'/rpc/'+name,{method:'POST',headers:{'Content-Type':'application/json',
  Authorization:'Bearer '+token},body:JSON.stringify(body)});
const first=stage.first,second=stage.second;
if(stage.preview){
  for(const path of ['/','/api/me','/manifest.webmanifest','/__beta/inbox']){
    assert.equal((await fetch(stage.origin+path)).status,401);
  }
  if(stage.previewInbox){
    const response=await http('/__beta/inbox');
    assert.equal(response.status,200);
    assert.match(response.headers.get('Cache-Control'),/private, no-store/);
  }
}
assert.equal((await http('/api/me')).status,401);
assert.equal((await http('/api/auth/code',{method:'POST',body:{email:first.email},origin:'https://example.com'})).status,403);
assert.equal((await http('/api/auth/code',{method:'POST',body:{email:'uninvited@example.com'}})).status,202);
assert.equal((await mail('/code?email=uninvited%40example.com')).status,404);
assert.equal((await http('/api/auth/verify',{method:'POST',body:{email:'uninvited@example.com',code:'000000'}})).status,400);

const a=await login(first), b=await login(second);
const aToken=a.match(/trail_athlete_access=([^;]+)/)[1];
const knowledge=async(cookie,query='')=>{const response=await http('/api/knowledge'+query,{cookie});assert.equal(response.status,200,await response.clone().text());assert.equal(response.headers.get('Cache-Control'),'private, no-store');return response.json();};
assert.equal((await http('/api/knowledge')).status,401);
assert.deepEqual(await knowledge(a),{allowed:false,reason:'default'});
const ownTests=await http('/api/tests',{cookie:a});assert.equal(ownTests.headers.get('Cache-Control'),'private, no-store');assert.equal((await ownTests.json())[0].value,'177');assert.deepEqual(await (await http('/api/tests',{cookie:b})).json(),[]);
assert.equal((await knowledge(a,'?section=assessment&id=test-4-4')).allowed,true);assert.equal((await knowledge(a,'?section=assessment&id=test-4-4')).professional,null);assert.equal((await knowledge(b,'?section=assessment&id=test-4-4')).allowed,false);assert.equal((await knowledge(a,'?section=assessment&id=test-4-5')).allowed,false);
assert.equal((await knowledge(a,'?section=principles&id=P01')).material,undefined);
assert.equal((await rpc('trail_knowledge_preview',aToken,{p_role:'coach',p_person:'owner-coach',p_section:'principles',p_id:'P01'})).status,403);
assert.equal((await rpc('trail_knowledge_admin',aToken,{p_role:'athlete',p_person:first.client,p_decision:'allow'})).status,403);
const rule=async(role,person,decision)=>{const res=await rpc('trail_knowledge_admin',stage.ownerToken,{p_role:role,p_person:person,p_decision:decision});assert.equal(res.status,200,await res.clone().text());return res.json();};
await rule('athlete',first.client,'allow');
assert.equal((await knowledge(a,'?section=principles')).items.length,1);
const article=await knowledge(a,'?section=principles&id=P01');assert.equal(article.material.body,'SYNTHETIC-ATHLETE-MATERIAL');assert.equal(article.professional,null);assert.equal((await knowledge(b,'?section=principles&id=P01')).allowed,false);
assert.equal((await knowledge(a,'?section=principles&id=guide')).missing,true);
await rule('athlete','*','allow');await rule('athlete',first.client,'deny');assert.equal((await knowledge(a,'?section=principles&id=P01')).allowed,false);assert.equal((await knowledge(b,'?section=principles&id=P01')).allowed,true);
await rule('athlete','*','inherit');await rule('athlete',first.client,'inherit');assert.equal((await knowledge(b)).allowed,false);
const firstView=await read(a),secondView=await read(b);
assert.ok(firstView.calendar.sessions.some(item=>item.title===first.title),JSON.stringify(firstView));
assert.ok(secondView.calendar.sessions.some(item=>item.title===second.title));
assert.ok(firstView.calendar.sessions.some(item=>item.kind==='group'&&item.booking==='coach'));
assert.ok(!secondView.calendar.sessions.some(item=>item.kind==='group'));
assert.ok(firstView.billing.receipts.some(receipt=>receipt.amounts.RSD===800000));
assert.doesNotMatch(JSON.stringify(firstView),/Борис|PRIVATE-ATHLETE-TWO|DO-NOT-DELIVER-NOTE|Непубличная|trainingPeaksId|revision|"owner":/iu);
assert.doesNotMatch(JSON.stringify(secondView),/Анна|800000|Силовая/iu);
assert.equal((await http('/api/me?client='+second.client,{cookie:a})).status,400);
assert.equal((await http('/api/guides/'+second.workout+'/step',{cookie:a})).status,404);
for(const key of ['kickstand-rdl','step','seated-calf-raise','farmer-carry','deadbug']){
  const image=await http('/api/guides/'+first.workout+'/'+key,{cookie:a});
  assert.equal(image.status,200,image.ok?undefined:await image.text());
  assert.equal(image.headers.get('Content-Type'),'image/webp');
  assert.equal(image.headers.get('Cache-Control'),'private, no-store');
}
assert.equal((await http('/exercise-guides/step.webp',{cookie:a})).status,404);
for(const name of ['trail_sync_read_v2','trail_athlete_portal_coach_results','trail_athlete_portal_source']){
  const params=name.endsWith('v2')?{}:name.endsWith('_source')?
    {p_user:'00000000-0000-4000-8000-000000000000',p_session:'00000000-0000-4000-8000-000000000000',p_week:stage.week}:
    {p_client_id:second.client,p_week:stage.week};
  const denied=await rpc(name,aToken,params);
  assert.ok([401,403,404].includes(denied.status),String(denied.status));
}
assert.equal((await http('/api/result',{method:'POST',cookie:a,body:{workout:second.workout,status:'completed',comment:'чужой'}})).status,404);
const saved=await http('/api/result',{method:'POST',cookie:a,body:{workout:first.workout,status:'partial',comment:'Два подхода'}});
assert.equal(saved.status,200,await saved.clone().text());
const results=await rpc('trail_athlete_portal_coach_results',stage.ownerToken,{p_client_id:first.client,p_week:stage.week});
assert.equal(results.status,200,await results.clone().text());
assert.deepEqual((await results.json()).map(item=>item.comment),['Два подхода']);
const question={request:crypto.randomUUID(),coach:firstView.coaches[0].id,text:'Как перенести тестовую тренировку?'};
const submitted=await http('/api/question',{method:'POST',cookie:a,body:question});
assert.equal(submitted.status,201,await submitted.clone().text());
assert.equal((await http('/api/question',{method:'POST',cookie:a,body:question})).status,200);
assert.equal((await mail('/coach-answer','POST')).status,204);
assert.equal((await read(a)).questions[0].answer.text,'Ответ тренера на стенде');
assert.deepEqual((await read(b)).questions,[]);
assert.equal((await mail('/move','POST')).status,204);
assert.notEqual((await read(a)).calendar.sessions.find(item=>item.kind==='group').start,
  firstView.calendar.sessions.find(item=>item.kind==='group').start);
assert.equal((await mail('/cancel','POST')).status,204);
assert.equal((await read(a)).calendar.sessions.find(item=>item.kind==='group').cancelled,true);
assert.equal((await mail('/cancel','POST')).status,204);
const delivered=await (await mail('/notices?email='+encodeURIComponent(first.email))).json();
assert.deepEqual(delivered.map(item=>item.subject),['Изменилось расписание THE.TRAIL','Тренировка THE.TRAIL отменена']);
assert.deepEqual(await (await mail('/notices?email='+encodeURIComponent(second.email))).json(),[]);
assert.equal((await mail('/revoke','POST')).status,204);
assert.equal((await http('/api/me',{cookie:a})).status,403);
assert.equal((await http('/api/guides/'+first.workout+'/step',{cookie:a})).status,403);
assert.equal((await http('/api/auth/refresh',{method:'POST',body:{},cookie:a})).status,403);
assert.ok((await read(b)).calendar.sessions.length);
const logout=await http('/api/auth/logout',{method:'POST',body:{},cookie:b});
assert.equal(logout.status,200);
assert.ok(logout.headers.getSetCookie().every(value=>value.includes('Max-Age=0')));
assert.ok([401,403].includes((await http('/api/me',{cookie:b})).status));
console.log('Verified two independent email OTP sessions, scoped calendar and billing, private images, import, athlete result, coach answer, calendar move and cancellation with two test notifications, revocation and logout.');

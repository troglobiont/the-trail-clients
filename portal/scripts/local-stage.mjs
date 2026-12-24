import {createHmac,randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createServer as createTCPServer} from 'node:net';
import {openSync} from 'node:fs';
import {mkdtemp,readFile,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {answerCoachQuestion,createClient,emptyState} from '../../src/core.js';
import {cloudData} from '../../src/cloud-state.js';
import {saveOperation,saveService} from '../../src/accounting.js';
import {addDays,localDate} from '../../src/model-utils.js';
import {athleteWeekStart} from '../../src/training-calendar-ui.js';
import {servePortal} from './local-http.mjs';
import {calendarPublisher} from '../calendar-publisher.mjs';

const tools=resolve(process.argv[2]||'.');
const base=Number(process.env.TRAIL_STAGE_PORT||4260);
if(!process.argv[2]||!Number.isInteger(base)||base<1024||base>65529)
  throw Error('Supply the isolated Finance toolchain directory and an optional local port');
const {default:postgres}=await import(pathToFileURL(join(tools,'postgresjs/src/index.js')));
const directory=await mkdtemp(join(tmpdir(),'trail-athlete-stage-'));
const listen='127.0.0.1',dbPort=base+1,authPort=base+2,restPort=base+3,smtpPort=base+4,mailPort=base+5;
const authURL='http://'+listen+':'+authPort,restURL='http://'+listen+':'+restPort;
const password=randomBytes(24).toString('hex'),apiPassword=randomBytes(24).toString('hex');
const secret=randomBytes(48).toString('hex');
const dsn='postgres://postgres:'+password+'@'+listen+':'+dbPort+'/postgres';
const dbData=join(directory,'data'),passwordFile=join(directory,'pg-init');
const running=[],servers=[];
let db, stopping=false;
const records=new Map(),notices=new Map();
const today=localDate(),week=athleteWeekStart(today),period=today.slice(0,7);
const startOfPeriod=period+'-01';
const email1='athlete-one@example.com',email2='athlete-two@example.com',ownerEmail='staff-owner@example.com';
const staffPassword=randomBytes(24).toString('hex');
const closedBeta=process.env.TRAIL_STAGE_LEADS==='true';
const controlKey=randomBytes(24).toString('hex');
const publicOrigin=process.env.TRAIL_STAGE_HTTPS_URL;
const previewPassword=publicOrigin?randomBytes(30).toString('base64url'):undefined;
const resultTitle='Силовая и гребля · тест';
const otherTitle='Индивидуальный бег · тест';
const otherMarker='PRIVATE-ATHLETE-TWO';
const allGuides=['kickstand-rdl','step','seated-calf-raise','farmer-carry','deadbug'];
const previewInbox=process.env.TRAIL_STAGE_PREVIEW_INBOX==='true'&&previewPassword?()=>{
  const rows=[[email1,'Анна Синтетическая'],[email2,'Борис Синтетический']].map(([email,name])=>{
    const code=records.get(email)?.match(/TRAIL OTP\s+(?:<[^>]+>\s*)*(\d{6})/)?.[1];
    return `<li>${name} (${email.replace('@',' @ ')}) — ${code?`<strong>${code}</strong>`:'нет нового письма'}</li>`;
  }).join('');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>THE.TRAIL · Тестовая почта</title></head><body><h1>Тестовая почта</h1><p>Запросите код в кабинете, затем обновите эту страницу. Здесь показываются письма только двух вымышленных спортсменов.</p><ul>${rows}</ul><p><a href="/">Кабинет спортсмена</a></p></body></html>`;
}:undefined;

function jwt(role) {
  const header=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url');
  const exp=Math.floor(Date.now()/1000)+86400;
  const body=Buffer.from(JSON.stringify({role,aud:'authenticated',exp})).toString('base64url');
  return header+'.'+body+'.'+createHmac('sha256',secret).update(header+'.'+body).digest('base64url');
}
const adminToken=jwt('service_role'),anonToken=jwt('anon');
function spawnTool(path,args,name,env={}) {
  const fd=openSync(join(directory,name+'.log'),'a',0o600);
  const child=spawn(path,args,{env:{...process.env,...env},stdio:['ignore',fd,fd]});
  running.push(child);
}
async function until(check,name) {
  for(let i=0;i<100;i++){
    try{if(await check())return;}catch{}
    if(running.some(child=>child.exitCode!==null))throw Error(name+' exited. Logs: '+directory);
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error(name+' did not become available');
}
function open(server,port){
  servers.push(server);
  return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,listen,resolve);});
}
async function stop(){
  if(stopping)return;stopping=true;
  for(const server of servers) server.close();
  if(db)await db.end({timeout:1}).catch(()=>{});
  for(const child of running.reverse())if(child.exitCode===null)child.kill('SIGTERM');
}
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>void stop());
function smtpServer() {
  return createTCPServer(socket=>{
    socket.setTimeout(12000,()=>socket.destroy());
    socket.setEncoding('utf8');socket.write('220 localhost stage mailbox\r\n');
    let pending='',recipient,reading=false,lines=[];
    socket.on('data',chunk=>{
      pending+=chunk;
      while(pending.includes('\n')){
        const newline=pending.indexOf('\n'),line=pending.slice(0,newline).trimEnd();
        pending=pending.slice(newline+1);
        if(reading){
          if(line==='.') {
            if(recipient)records.set(recipient,lines.join('\n'));
            reading=false;socket.write('250 accepted\r\n');
          } else lines.push(line);
        } else if(/^EHLO|^HELO/i.test(line))socket.write('250 localhost\r\n');
        else if(/^MAIL FROM:/i.test(line)){recipient=undefined;lines=[];socket.write('250 from\r\n');}
        else if(/^RCPT TO:/i.test(line)){recipient=line.match(/<([^>]+)>/)?.[1].toLowerCase();socket.write('250 to\r\n');}
        else if(line.toUpperCase()==='DATA'){reading=true;socket.write('354 end with dot\r\n');}
        else if(line.toUpperCase()==='QUIT')socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
    socket.on('error',()=>{});
  });
}
async function auth(path,payload,admin=false) {
  const response=await fetch(authURL+path,{method:'POST',headers:{'Content-Type':'application/json',
    ...(admin&&{Authorization:'Bearer '+adminToken})},body:JSON.stringify(payload)});
  if(!response.ok)throw Error('Local Auth '+path+' returned '+response.status+' '+await response.text());
  return response.json();
}
async function rest(path,token,body) {
  const response=await fetch(restURL+'/rpc/'+path,{method:'POST',headers:{'Content-Type':'application/json',
    Authorization:'Bearer '+token},body:JSON.stringify(body)});
  if(!response.ok)throw Error('Local Data API '+path+' returned '+response.status+' '+await response.text());
  return response.json();
}

try {
  await writeFile(passwordFile,password+'\n',{mode:0o600});
  const init=spawnSync(join(tools,'postgres/bin/initdb'),['-D',dbData,'-U','postgres','--pwfile='+passwordFile,
    '--auth-local=trust','--auth-host=scram-sha-256','--encoding=UTF8','--locale=C'],{encoding:'utf8'});
  await unlink(passwordFile);
  if(init.status!==0)throw Error(init.stderr);
  spawnTool(join(tools,'postgres/bin/postgres'),['-D',dbData,'-h',listen,'-p',String(dbPort),'-c','unix_socket_directories='],'postgres');
  db=postgres(dsn,{max:1,connect_timeout:1,onnotice:()=>{}});
  await until(async()=>Boolean(await db`select 1`),'PostgreSQL');
  await db.unsafe('create role anon; create role authenticated; create role service_role noinherit; create schema auth; alter role postgres set search_path=auth,public;');

  let owner,athlete1,activeClient;
  await open(smtpServer(),smtpPort);
  await open(createServer(async(req,res)=>{
    const url=new URL(req.url,'http://'+listen+':'+mailPort);
    if(url.pathname==='/template'){
      res.writeHead(200,{'Content-Type':'text/html'}).end('<p>TRAIL OTP {{ .Token }}</p>');return;
    }
    if(req.headers.authorization!=='Bearer '+controlKey){res.writeHead(403).end();return;}
    if(url.pathname==='/code'){
      const email=url.searchParams.get('email');
      const message=records.get(email);
      const code=message?.match(/TRAIL OTP\s+(?:<[^>]+>\s*)*(\d{6})/)?.[1];
      if(!code){res.writeHead(404).end();return;}
      records.delete(email);
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({code}));return;
    }
    if(req.method==='POST'&&url.pathname==='/revoke'){
      await db`update trail_private.athlete_portal_grants set revoked_at=now() where athlete_user=${athlete1.id}`;
      res.writeHead(204).end();return;
    }
    if(req.method==='POST'&&url.pathname==='/coach-answer'){
      const [{data,revision}]=await db`select data, revision from trail_private.sync_state where owner=${owner.id}`;
      const state={...data,settings:{waitDays:2},events:Object.values(data.events)};
      const task=Object.values(state.tasks).find(t=>t.clientId===activeClient.id&&t.kind==='athlete-question');
      if(!task){res.writeHead(404).end();return;}
      answerCoachQuestion(state,task.id,'Ответ тренера на стенде','owner-coach');
      const update={...data,tasks:state.tasks,events:Object.fromEntries(state.events.map(event=>[event.id,event]))};
      const rows=await db`update trail_private.sync_state set data=${db.json(update)},revision=revision+1 where owner=${owner.id} and revision=${revision} returning revision`;
      res.writeHead(rows.length?204:409).end();return;
    }
    if(url.pathname==='/notices'&&req.method==='GET'){
      const recipient=url.searchParams.get('email');
      const letters=[...notices.values()].filter(message=>message.email===recipient).map(({subject,body})=>({subject,body}));
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(letters));return;
    }
    if(req.method==='POST'&&['/move','/cancel'].includes(url.pathname)){
      const origin=publicOrigin||'http://'+listen+':'+base;
      const rpc=(name,payload)=>rest(name,adminToken,payload);
      const publisher=calendarPublisher({owner:owner.id,origin,rpc,send:async message=>{notices.set(message.id,message);}});
      try{
        const previous=await rpc('trail_athlete_portal_calendar_input',{p_owner:owner.id});
        const events=previous.calendar.events.map(event=>{
          if(event.id!=='club-one')return event;
          if(url.pathname==='/cancel')return {...event,cancelled:true};
          return {...event,start:new Date(Date.parse(event.start)+3600000).toISOString(),
            end:new Date(Date.parse(event.end)+3600000).toISOString()};
        });
        await publisher.publish({...previous.calendar,events});
        await publisher.deliver();
        res.writeHead(204).end();
      }catch(error){
        console.error(error.message);
        res.writeHead(503).end();
      }
      return;
    }
    res.writeHead(404).end();
  }),mailPort);

  const authEnvironment={
    API_EXTERNAL_URL:authURL,GOTRUE_SITE_URL:'http://'+listen+':'+base,GOTRUE_API_HOST:listen,GOTRUE_API_PORT:String(authPort),
    GOTRUE_DB_DATABASE_URL:dsn,GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_NAMESPACE:'auth',
    GOTRUE_DB_MIGRATIONS_PATH:join(tools,'auth/migrations'),GOTRUE_JWT_SECRET:secret,
    GOTRUE_JWT_AUD:'authenticated',GOTRUE_JWT_DEFAULT_GROUP_NAME:'authenticated',
    GOTRUE_JWT_ADMIN_ROLES:'service_role',GOTRUE_JWT_EXP:'1800',GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',
    GOTRUE_MAILER_AUTOCONFIRM:'false',GOTRUE_DISABLE_SIGNUP:'true',
    GOTRUE_SMTP_HOST:listen,GOTRUE_SMTP_PORT:String(smtpPort),GOTRUE_SMTP_ADMIN_EMAIL:'no-reply@example.com',
    GOTRUE_SMTP_MAX_FREQUENCY:'1s',GOTRUE_MAILER_TEMPLATES_MAGIC_LINK:'http://'+listen+':'+mailPort+'/template',
  };
  const authTool=join(tools,'auth/auth'),migrationLog=openSync(join(directory,'auth-migrate.log'),'a',0o600);
  const migrate=spawnSync(authTool,['migrate'],{env:{...process.env,...authEnvironment},stdio:['ignore',migrationLog,migrationLog]});
  if(migrate.status!==0)throw Error('Auth migration failed. Logs: '+directory);
  spawnTool(authTool,['serve'],'auth',authEnvironment);
  await until(async()=> (await fetch(authURL+'/health')).ok,'Supabase Auth');

  await db.unsafe(`
    create or replace function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub',
        nullif(current_setting('request.jwt.claim.sub',true),''))::uuid
    $$;
    grant usage on schema auth to authenticated;
    create role portal_api_local noinherit login password '${apiPassword}';
    grant anon, authenticated, service_role to portal_api_local;
  `);
  for(const file of ['trail-sync.sql','partners-sync.sql','training-week-publication.sql','training-week-import.sql','athlete-portal.sql','athlete-portal-notices.sql','knowledge-base.sql','knowledge-access.sql','knowledge-portal.sql','assessment-knowledge.sql','assessment-portal.sql']){
    await db.unsafe(await readFile(new URL('../../server/'+file,import.meta.url),'utf8'));
  }
  for(const [email,password] of [[ownerEmail,staffPassword],[email1,randomBytes(24).toString('hex')],[email2,randomBytes(24).toString('hex')]]) {
    const user=await auth('/admin/users',{email,password,email_confirm:true},true);
    if(email===ownerEmail)owner=user;
    if(email===email1)athlete1=user;
  }

  const state=emptyState();
  const coach=createClient(state,{name:'Олег Тестовый',role:'Тренер'},startOfPeriod);
  activeClient=createClient(state,{name:'Анна Синтетическая',coachId:coach.id},startOfPeriod);
  const other=createClient(state,{name:'Борис Синтетический',coachId:coach.id},startOfPeriod);
  activeClient.athlete={trainingPeaksId:'101'};
  other.athlete={trainingPeaksId:'102'};
  const group=saveService(state,{clientId:activeClient.id,kind:'belgrade',block:'belgrade',startsOn:startOfPeriod,endsOn:null,
    rate:800000,currency:'RSD',day:1,place:null,reminder:true});
  saveService(state,{clientId:other.id,kind:'online',block:'online',startsOn:startOfPeriod,endsOn:null,
    rate:1900000,currency:'RUB',day:1,place:null,reminder:true});
  saveOperation(state,{kind:'payment',date:startOfPeriod,currency:'RSD',amount:800000,payer:'Непубличная служебная запись',
    note:'DO-NOT-DELIVER-NOTE',allocations:[{serviceId:group.id,month:period,part:800000,credit:800000}]});
  await db`insert into trail_private.sync_accounts(owner) values (${owner.id})`;
  await db`insert into trail_private.sync_state(owner,data) values(${owner.id},${db.json(cloudData(state))})`;
  await db`insert into trail_private.knowledge_rules(owner,audience,subject,allowed) values(${owner.id},'coach','owner-coach',true)`;
  await db`insert into trail_private.knowledge_catalog(section,material_id,position,material) values('principles','P01',0,${db.json({id:'P01',title:'Учебная статья стенда',category:'Тест',body:'SYNTHETIC-ATHLETE-MATERIAL'})})`;
  await db`insert into trail_private.knowledge_materials(section,material_id,title,body) values('principles','P01','Учебная статья стенда','SYNTHETIC-COACH-MATERIAL')`;
  await db`insert into trail_private.knowledge_catalog(section,material_id,position,material) values('assessment','test-4-4',0,${db.json({id:'test-4-4',title:'Синтетический тест',category:'Тест',goal:'Учебная цель'})})`;
  await db`insert into trail_private.knowledge_materials(section,material_id,title,body) values('assessment','test-4-4','Синтетический тест','SYNTHETIC-COACH-MATERIAL')`;
  const fixtureRecord={id:'synthetic-assessment',kind:'journal',clientId:activeClient.id,day:today,title:'Синтетический тест',text:'Результат',createdAt:new Date().toISOString(),assessment:{schemaVersion:1,testId:'test-4-4',title:'Синтетический тест',status:'confirmed',label:'ЧСС',value:'177',unit:'уд/мин',note:'Тест',confirmedBy:'owner-coach',confirmedAt:new Date().toISOString()}};
  await db`update trail_private.sync_state set data=jsonb_set(data,array['records','synthetic-assessment'],${db.json(fixtureRecord)}) where owner=${owner.id}`;
  const upcoming=addDays(today,1);
  const start=upcoming+'T08:00:00Z',end=upcoming+'T09:00:00Z';
  const calendar=[{id:'club-one',title:'Группа · Калемегдан · Олег',location:'Калемегдан',kind:'group',
    start,end,coachName:'Олег',rosterCoachName:'Олег',bookingRequired:true}];
  await db`insert into trail_private.athlete_portal_calendars(owner,from_day,through_day,events)
    values(${owner.id},${week},${addDays(week,27)},${db.json(calendar)})`;

  spawnTool(join(tools,'rest/postgrest'),[],'postgrest',{
    DYLD_LIBRARY_PATH:join(tools,'postgres/lib'),
    PGRST_DB_URI:'postgres://portal_api_local:'+apiPassword+'@'+listen+':'+dbPort+'/postgres',
    PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_SERVER_HOST:listen,PGRST_SERVER_PORT:String(restPort),
    PGRST_JWT_SECRET:secret,PGRST_JWT_AUD:'authenticated',
  });
  const staff=await auth('/token?grant_type=password',{email:ownerEmail,password:staffPassword});
  await until(async()=>Boolean((await fetch(restURL+'/')).ok),'PostgREST');
  await rest('trail_athlete_portal_access',staff.access_token,{p_client_id:activeClient.id,p_email:email1});
  if(closedBeta){
    await db.unsafe(await readFile(new URL('../../server/athlete-portal-leads.sql',import.meta.url),'utf8'));
    await db`insert into trail_private.beta_superadmin values(${owner.id},${athlete1.id},${email1})`;
    await db`insert into trail_private.beta_admissions(owner,email,client_id) values
      (${owner.id},${email2},${other.id}),(${owner.id},'new-lead@example.com',null),(${owner.id},'other-mail@example.com',null)`;
  }else await rest('trail_athlete_portal_access',staff.access_token,{p_client_id:other.id,p_email:email2});
  const pack=(athleteId,sessions)=>({format:'the-trail-athlete-training-week',schemaVersion:1,
    athleteId,weekStart:week,checkedAt:new Date().toISOString(),sessions});
  const loaded=await rest('trail_training_week_import',staff.access_token,{p_weeks:[
    pack('101',[{id:'701',day:today,title:resultTitle,
      description:'10 минут гребли. Два спокойных подхода каждого упражнения.',exerciseGuides:allGuides}]),
    pack('102',[{id:'702',day:today,title:otherTitle,description:otherMarker,exerciseGuides:['step']}]),
  ]});
  if(JSON.stringify(loaded)!=='["published","published"]')throw Error('Existing import did not publish both test weeks');

  const sendCode=async({email,body})=>records.set(email,'TRAIL OTP '+body.slice(-6));
  const {server,origin}=await servePortal({port:base,authURL,restURL,authKey:anonToken,gatewayToken:adminToken,publicOrigin,previewPassword,previewInbox,closedBeta,sendCode});
  servers.push(server);
  const sessionPath=join(directory,'session.json');
  await writeFile(sessionPath,JSON.stringify({origin,mailbox:'http://'+listen+':'+mailPort,controlKey,restURL,ownerToken:staff.access_token,
    ...(previewPassword&&{preview:{username:'trial',password:previewPassword},previewInbox:Boolean(previewInbox)}),
    first:{email:email1,client:activeClient.id,title:resultTitle,workout:week+'.701'},
    second:{email:email2,client:other.id,title:otherTitle,workout:week+'.702'},week}),{mode:0o600});
  console.log('Local portal '+origin+' · isolated session file '+sessionPath);
} catch(error) {
  console.error(error.message);
  await stop();
  process.exitCode=1;
}

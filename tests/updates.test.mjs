import test from 'node:test';
import assert from 'node:assert/strict';
import {compareVersions,validateManifest,createUpdater,APP_ID,classifyUpdateError,readPublicRelease} from '../src/updates.js';
import {activateNativeUpdate,downloadDirectUpdate,downloadNativeUpdate} from '../mobile/update-bridge.js';
const manifest={schemaVersion:1,appId:APP_ID,version:'0.1.1',minNativeVersion:'0.1.0',nativeRuntime:1,bundle:{url:'https://github.com/troglobiont/the-trail-clients/releases/download/v0.1.1/THE-TRAIL-Clients-update.zip',sha256:'a'.repeat(64)}};
function fixture(overrides={}){const calls=[];const bridge={native:true,async readRelease(){return {manifest:JSON.stringify(manifest),assetId:123,tag:'v0.1.1'};},async info(){return {nativeVersion:'0.1.0',runtime:1};},async downloadUpdate(m,progress){calls.push('download');progress(70);return {id:'bundle-1',version:m.version,checksum:m.bundle.sha256};},async applyUpdate(){calls.push('apply');},...overrides};const updater=createUpdater({version:'0.1.0',bridge,flush:async()=>{calls.push('save');}});return {updater,calls};}
test('versions compare numerically; foreign ID and URL rejected',()=>{assert.equal(compareVersions('0.10.0','0.9.0'),1);assert.throws(()=>validateManifest({...manifest,appId:'other'}));assert.throws(()=>validateManifest({...manifest,bundle:{...manifest.bundle,url:'https://evil.test/update.zip'}}));});
test('only inspect never installs; update saves before download and before apply',async()=>{const {updater,calls}=fixture();await updater.check();assert.equal(updater.state().status,'available');assert.deepEqual(calls,['save']);calls.length=0;await updater.update();assert.deepEqual(calls,['save','download','save','apply']);assert.equal(updater.state().status,'applying');});
test('incompatible native runtime never downloads or applies',async()=>{const {updater,calls}=fixture({async info(){return {nativeVersion:'0.1.0',runtime:2};}});await updater.update();assert.equal(updater.state().error,'native-required');assert.deepEqual(calls,['save']);});
test('checksum mismatch preserves current application',async()=>{const {updater,calls}=fixture({async downloadUpdate(){return {id:'bad',version:'0.1.1',checksum:'b'.repeat(64)};}});await updater.update();assert.equal(updater.state().error,'checksum');assert.ok(!calls.includes('apply'));});
test('double update calls use a single in-flight operation',async()=>{const {updater,calls}=fixture();await Promise.all([updater.update(),updater.update()]);assert.equal(calls.filter(c=>c==='apply').length,1);});
test('clicking update during background checking still downloads and applies',async()=>{const {updater,calls}=fixture();await Promise.all([updater.check(),updater.update(),updater.update()]);assert.equal(calls.filter(c=>c==='download').length,1);assert.equal(calls.filter(c=>c==='apply').length,1);assert.equal(updater.state().status,'applying');});
test('private repository access error is explicit, no false success',async()=>{const {updater,calls}=fixture({async readRelease(){throw Error('github-auth');}});await updater.update();assert.equal(updater.state().status,'error');assert.equal(updater.state().error,'github-auth');assert.ok(!calls.includes('download'));});
test('asset ID bridge error identifies archive stage instead of claiming internet failure',async()=>{const {updater,calls}=fixture({async downloadUpdate(){throw Error('update-asset-id');}});await updater.update();assert.equal(updater.state().error,'asset-id');assert.equal(updater.state().step,'download');assert.ok(!calls.includes('apply'));});
test('disk, GitHub limits, TLS, and timeout failures remain distinct',()=>{
  for(const [text,expected] of [['update-rate-limit','rate-limit'],['update-asset-http-404','release-missing'],['update-forbidden','forbidden'],['insufficient_disk_space','storage'],['SSLHandshakeException','tls'],['Read timed out','timeout']])assert.equal(classifyUpdateError(Error(text),'download'),expected);
  assert.equal(classifyUpdateError(Error('disk full'),'save'),'save');
});
test('public update uses release files with no token, REST asset ID or REST tag',async()=>{
  const {updater,calls}=fixture({
    readRelease:()=>readPublicRelease(async options=>{
      assert.match(options.url,/github\.com\/troglobiont\/the-trail-clients\/releases\/latest\/download\/version\.json$/);
      assert.equal(options.headers,undefined);
      return {status:200,url:'https://release-assets.githubusercontent.com/object',data:manifest};
    }),
    async downloadUpdate(m){
      assert.equal(m.direct,true);assert.equal(m.assetId,undefined);assert.equal(m.bundle.url,manifest.bundle.url);
      calls.push('download');return {id:'bundle-1',version:m.version,checksum:m.bundle.sha256};
    }
  });
  await updater.update();
  assert.deepEqual(calls,['save','download','save','apply']);
});
test('public update rejects unrelated origins, malformed manifests and missing releases',async()=>{
  await assert.rejects(readPublicRelease(async()=>({status:200,url:'https://other.test/version.json',data:manifest})),/manifest/);
  await assert.rejects(readPublicRelease(async()=>({status:404})),/release-missing/);
  const {updater,calls}=fixture({async readRelease(){return {manifest:'<html>',direct:true};}});
  await updater.update();
  assert.equal(updater.state().error,'manifest');
  assert.ok(!calls.includes('apply'));
});

const bundle={id:'verified-bundle',version:manifest.version,checksum:manifest.bundle.sha256,status:'pending'};

test('the Android download failure requests a fresh redirect for the same archive',async()=>{
  const downloads=[];
  const androidError=Error('Failed to download from: '+manifest.bundle.url);
  assert.equal(classifyUpdateError(androidError,'download'),'archive-download');
  const plugin={
    async list(){return {bundles:[]};},
    async addListener(){return {remove(){}};},
    async download(options){
      downloads.push(options);
      if(downloads.length===1)throw androidError;
      return bundle;
    }
  };
  assert.equal(await downloadDirectUpdate(plugin,manifest,()=>{}),bundle);
  assert.equal(downloads.length,2);
  assert.deepEqual(downloads[0],{version:manifest.version,url:manifest.bundle.url,checksum:manifest.bundle.sha256});
  assert.equal(downloads[1].version,downloads[0].version);
  assert.equal(downloads[1].checksum,downloads[0].checksum);
  const retry=new URL(downloads[1].url);
  assert.match(retry.searchParams.get('retry'),/^\d+$/u);
  retry.search='';
  assert.equal(retry.href,manifest.bundle.url);
});

test('a checksum mismatch is rejected without retry',async()=>{
  let downloaded=0;
  const plugin={
    async list(){return {bundles:[]};},
    async addListener(){return {remove(){}};},
    async download(){downloaded++;return {...bundle,checksum:'b'.repeat(64)};}
  };
  await assert.rejects(downloadDirectUpdate(plugin,manifest,()=>{}),/checksum/);
  assert.equal(downloaded,1);
});

test('a verified download event can finish even when the Android download call and listener cleanup never return',async()=>{
  const progress=[];
  let notify, removed=false;
  const plugin={
    async list(){return {bundles:[]};},
    async addListener(_, callback){notify=callback;return {remove(){removed=true;return new Promise(()=>{});}};},
    download(){
      notify({bundle:{...bundle,checksum:'b'.repeat(64)},percent:100});
      notify({bundle,percent:100});
      return new Promise(()=>{});
    }
  };
  assert.deepEqual(await downloadNativeUpdate(plugin,manifest,manifest.bundle.url,n=>progress.push(n),100),bundle);
  assert.deepEqual(progress,[99,99]);
  assert.equal(removed,true);
});

test('retry reuses an already verified bundle, and an unfinished download allows another attempt',async()=>{
  const plugin={
    async list(){return {bundles:[bundle]};},
    download(){assert.fail('Do not download an already verified bundle');}
  };
  assert.equal(await downloadNativeUpdate(plugin,manifest,manifest.bundle.url,()=>{},100),bundle);
  plugin.list=async()=>({bundles:[{...bundle,status:'downloading'}]});
  plugin.addListener=async()=>({remove(){}});
  plugin.download=()=>new Promise(()=>{});
  await assert.rejects(downloadNativeUpdate(plugin,manifest,manifest.bundle.url,()=>{},5),/update-download-timeout/);
  assert.equal(classifyUpdateError(Error('update-download-timeout'),'download'),'download-timeout');
});

test('activation queues the bundle and retries navigation only once the new files are served',async()=>{
  const events=[];
  let reads=0;
  const plugin={
    async next({id}){events.push('next '+id);},
    async reload(){events.push('reload');}
  };
  const page={
    saveUpdate(version){events.push('save '+version);},
    async servedVersion(){return ++reads===1?'0.1.0':bundle.version;},
    reloadFresh(){events.push('fresh page');}
  };
  // The test page stays alive on purpose to check the deadline after attempted navigation.
  await assert.rejects(activateNativeUpdate(plugin,bundle,page,{delay:1,timeout:45}),/update-apply/);
  assert.deepEqual(events,['save '+bundle.version,'next '+bundle.id,'reload','fresh page']);
  assert.equal(reads,2);
  assert.equal(classifyUpdateError(Error('Reload failed'),'apply'),'apply');
});

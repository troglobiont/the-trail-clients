import {createHash} from 'node:crypto';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const path=fileURLToPath(new URL('../',import.meta.url));
const dist=join(path,'dist');
const staticDir=join(dist,'public');
await rm(dist,{recursive:true,force:true});
await mkdir(staticDir,{recursive:true});
const front=await build({entryPoints:[join(path,'app.mjs')],bundle:true,write:false,
  format:'esm',platform:'browser',target:['safari16','chrome110'],minify:true});
const js=front.outputFiles[0].contents, css=await readFile(join(path,'portal.css'));
const version=createHash('sha256').update(js).update(css).update(await readFile(join(path,'index.html')))
  .update(await readFile(join(path,'sw-source.js'))).digest('hex').slice(0,12);
const appJS='portal.'+version+'.js',appCSS='portal.'+version+'.css';
const icon=join(path,'../mobile/android/app/src/main/res/drawable-nodpi/trail_logo.png');
for(const size of [192,512]){
  const args=process.platform==='darwin'?['-z',String(size),String(size),icon,'--out',join(staticDir,'icon-'+size+'.png')]:
    [icon,'-resize',size+'x'+size,join(staticDir,'icon-'+size+'.png')];
  execFileSync(process.platform==='darwin'?'sips':'convert',args,{stdio:'ignore'});
}
await Promise.all([
  writeFile(join(staticDir,appJS),js),
  writeFile(join(staticDir,appCSS),css),
  writeFile(join(staticDir,'index.html'),(await readFile(join(path,'index.html'),'utf8')).replaceAll('__BUILD__',version)),
  writeFile(join(staticDir,'manifest.webmanifest'),JSON.stringify({
    id:'/',name:'THE.TRAIL · Кабинет спортсмена',short_name:'THE.TRAIL',lang:'ru',start_url:'/',scope:'/',
    display:'standalone',theme_color:'#305642',background_color:'#faf8f2',
    icons:[192,512].map(size=>({src:'/icon-'+size+'.png',sizes:size+'x'+size,type:'image/png'})),
  })),
  writeFile(join(staticDir,'sw.js'),(await readFile(join(path,'sw-source.js'),'utf8')).replaceAll('__BUILD__',version)),
  build({entryPoints:[join(path,'worker.mjs')],outfile:join(dist,'worker.mjs'),bundle:true,
    format:'esm',platform:'browser',target:'es2022',minify:true,loader:{'.webp':'binary'}}),
]);
console.log('THE.TRAIL athlete portal '+version);

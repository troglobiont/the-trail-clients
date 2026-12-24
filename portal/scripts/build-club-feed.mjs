import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const [tokenFile,outfile]=process.argv.slice(2);
if(!tokenFile||!outfile)throw Error('Usage: node build-club-feed.mjs <private-token-file> <output.ts>');
const token=(await readFile(tokenFile,'utf8')).trim();
if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Expected a random 32-byte base64url feed token');
const tokenHash=createHash('sha256').update(token).digest('hex');
const source=`import {clubCalendarFeed,clubCalendarReader} from './server/club-calendar-feed.js';
const readEvents=clubCalendarReader(()=>globalThis.Deno.env.get('TRAIL_GOOGLE_CALENDAR'));
globalThis.Deno.serve(async request=>{
  try{return await clubCalendarFeed(request,{readEvents,tokenHash:'${tokenHash}'});}
  catch{return new Response(null,{status:503});}
});`;
// Exclude the existing calendar function's standalone Deno entry point from this bundle.
await build({stdin:{contents:source,resolveDir:fileURLToPath(new URL('../../',import.meta.url))},
  bundle:true,platform:'browser',format:'esm',target:'es2022',define:{Deno:'undefined'},treeShaking:true,minify:true,outfile});

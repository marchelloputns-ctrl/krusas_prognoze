import {mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fromArrayBuffer} from 'geotiff';
import {build} from 'vite';
import {dateFromMetadata,getRadarCatalog,projectionFor,radarImageMetadata} from '../lib/radar.mjs';

const maxFrameBytes=16*1024*1024;
const maxFrameAgeMs=90*60_000;

async function downloadFrame(sourceUrl){
 const response=await fetch(sourceUrl,{redirect:'error',signal:AbortSignal.timeout(30_000)});
 if(!response.ok)throw Error(`OPERA krātuve atbildēja ar HTTP ${response.status}.`);
 const body=await response.arrayBuffer();
 if(!body.byteLength||body.byteLength>maxFrameBytes)throw Error('OPERA faila izmērs neatbilst gaidītajam.');
 const image=await (await fromArrayBuffer(body)).getImage();
 const {observedAt}=radarImageMetadata(image,sourceUrl);
 projectionFor(image);
 const age=Date.now()-Date.parse(observedAt);
 if(observedAt!==dateFromMetadata({},sourceUrl)||age>maxFrameAgeMs||age< -5*60_000){
  throw Error('OPERA faila novērojuma laiks ir nederīgs vai pārāk vecs.');
 }
 return {body,observedAt};
}

const [, , output]=process.argv;
if(!output)throw Error('Norādi sagatavotās GitHub Pages lapas mapi.');
const destination=resolve(output);
const {urls,url:catalogUrl}=await getRadarCatalog();
const sourceUrl=urls[0];
const {body,observedAt}=await downloadFrame(sourceUrl);
const asset='opera-'+observedAt.slice(0,16).replace(/[-:]/g,'')+'.tiff';
const radarDirectory=join(destination,'radar');
await mkdir(radarDirectory,{recursive:true});
await writeFile(join(radarDirectory,asset),Buffer.from(body));
await writeFile(join(radarDirectory,'latest.json'),JSON.stringify({asset,observedAt,sourceUrl,catalogUrl})+'\n');

await build({
 configFile:false,
 publicDir:false,
 build:{
  outDir:destination,
  emptyOutDir:false,
  lib:{
   entry:fileURLToPath(new URL('./pages-radar-client.mjs',import.meta.url)),
   formats:['es'],
   fileName:()=>'radar-client.mjs',
  },
  license:{fileName:'radar-dependencies.txt'},
 },
});
console.log(`OPERA DBZH: ${observedAt} · ${body.byteLength} bytes`);

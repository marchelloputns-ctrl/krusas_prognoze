import {execFile} from 'node:child_process';
import {appendFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {fromArrayBuffer} from 'geotiff';
import {build} from 'vite';
import {
 MAX_RADAR_FILE_BYTES,RADAR_FRESH_MS,dateFromMetadata,getRadarCatalog,projectionFor,radarImageMetadata,recentRadarSlots,sampleImage,
} from '../lib/radar.mjs';
import {publishMesh} from './pages-radar-mesh.mjs';
import {getKaiaFrames,kaiaCatalogUrl} from './pages-radar-kaia.mjs';

const pagesOrigin='https://marchelloputns-ctrl.github.io';
const run=promisify(execFile);
const convertScript=fileURLToPath(new URL('./pages-radar-odim.py',import.meta.url));

async function convertOdim(body,observedAt,provider='opera'){
 const dir=await mkdtemp(join(tmpdir(),'opera-'));
 try{
  const input=join(dir,'source.h5'),output=join(dir,'dbzh.tiff');
  await writeFile(input,Buffer.from(body));
  await run('/usr/bin/python3',[convertScript,input,output,observedAt,provider],{timeout:20_000});
  const bytes=await readFile(output);
  return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
 }finally{await rm(dir,{recursive:true,force:true});}
}

async function publishKaia(candidate,radarDirectory){
 try{
  const response=await fetch(candidate.sourceUrl,{headers:{Origin:pagesOrigin},redirect:'error',signal:AbortSignal.timeout(15_000)});
  if(!response.ok)throw Error(`KAIA HTTP ${response.status}.`);
  const source=await response.arrayBuffer();
  if(!source.byteLength||source.byteLength>3*MAX_RADAR_FILE_BYTES)throw Error('Nederīgs KAIA kadra izmērs.');
  const body=await convertOdim(source,candidate.observedAt,'kaia');
  const image=await (await fromArrayBuffer(body)).getImage();
  const {observedAt,meta}=radarImageMetadata(image,candidate.sourceUrl,{provider:'kaia'});
  const {status,dbz}=await sampleImage(image,56.889,23.958);
  const valmiera=await sampleImage(image,57.54,25.43);
  const asset='kaia-'+observedAt.replace(/[-:]/g,'').slice(0,15)+'.tiff';
  await writeFile(join(radarDirectory,asset),Buffer.from(body));
  console.log(`${meta.prodname} ${observedAt} · Jaunmārupe: ${status} ${dbz??''} · Valmiera: ${valmiera.status} ${valmiera.dbz??''} · CORS ${response.headers.get('access-control-allow-origin')??'absent'}`);
  return {asset,observedAt,provider:'kaia',sourceUrl:candidate.sourceUrl,catalogUrl:kaiaCatalogUrl};
 }catch(error){
  console.warn(`KAIA ${candidate.observedAt}: ${error.message}`);
  return null;
 }
}

async function downloadFrame(sourceUrl){
 const response=await fetch(sourceUrl,{
  headers:{Origin:pagesOrigin},redirect:'error',signal:AbortSignal.timeout(30_000),
 });
 if(!response.ok)throw Error(`OPERA krātuve atbildēja ar HTTP ${response.status}.`);
 let body=await response.arrayBuffer();
 if(!body.byteLength||body.byteLength>MAX_RADAR_FILE_BYTES)throw Error('OPERA faila izmērs neatbilst gaidītajam.');
 if(sourceUrl.endsWith('.h5'))body=await convertOdim(body,dateFromMetadata({},sourceUrl));
 const image=await (await fromArrayBuffer(body)).getImage();
 const {observedAt}=radarImageMetadata(image,sourceUrl);
 projectionFor(image);
 const age=Date.now()-Date.parse(observedAt);
 if(observedAt!==dateFromMetadata({},sourceUrl)||age>90*60_000||age< -5*60_000){
  throw Error('OPERA faila novērojuma laiks ir nederīgs vai pārāk vecs.');
 }
 return {body,observedAt,cors:response.headers.get('access-control-allow-origin')};
}

async function publishSlot(slot,radarDirectory,catalogUrl){
 for(const sourceUrl of slot.urls){
  try{
   const {body,observedAt,cors}=await downloadFrame(sourceUrl);
   const asset='opera-'+observedAt.slice(0,16).replace(/[-:]/g,'')+'.tiff';
   await writeFile(join(radarDirectory,asset),Buffer.from(body));
   console.log(`OPERA DBZH: ${observedAt} · ${body.byteLength} bytes · ${new URL(sourceUrl).hostname} · CORS ${cors??'absent'}`);
   return {asset,observedAt,sourceUrl,catalogUrl};
  }catch(error){
   console.warn(`OPERA ${slot.observedAt} · ${new URL(sourceUrl).hostname} · ${error.message}`);
  }
 }
 return null;
}

const [, , output]=process.argv;
if(!output)throw Error('Norādi sagatavotās GitHub Pages lapas mapi.');
const destination=resolve(output);
const radarDirectory=join(destination,'radar');
await mkdir(radarDirectory,{recursive:true});
const meshPublication=publishMesh(radarDirectory);

let catalog;
try{
 catalog=await getRadarCatalog({server:true});
 console.log(`OPERA catalogue: ${catalog.urls.filter(url=>url.endsWith('.tiff')).length} GeoTIFF, ${catalog.urls.filter(url=>url.endsWith('.h5')).length} ODIM HDF5.`);
}catch(error){
 console.warn(error.message);
}
const slots=recentRadarSlots(catalog?.urls??[]);
const isFresh=frame=>Date.now()-Date.parse(frame.observedAt)<=RADAR_FRESH_MS;
let frames=(await Promise.all(slots.map(slot=>publishSlot(slot,radarDirectory,catalog.url)))).filter(Boolean);
if(!frames.some(isFresh)){
 try{
  const preflight=await fetch(kaiaCatalogUrl,{method:'OPTIONS',headers:{
   Origin:pagesOrigin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type',
  },signal:AbortSignal.timeout(5000)});
  console.log(`KAIA catalogue CORS: HTTP ${preflight.status} · origin ${preflight.headers.get('access-control-allow-origin')??'absent'} · methods ${preflight.headers.get('access-control-allow-methods')??'absent'}`);
 }catch(error){console.warn('KAIA CORS check: '+error.message);}

 for(const phenomenon of ['VOL','CAP']){
  try{
   const reserve=await getKaiaFrames(Date.now(),phenomenon);
   console.log(`KAIA Sürgavere catalogue: ${reserve.length} recent ${phenomenon} frames.`);
   const results=await Promise.all(reserve.map(frame=>publishKaia(frame,radarDirectory)));
   frames=[...frames,...results.filter(Boolean)].sort((a,b)=>b.observedAt.localeCompare(a.observedAt));
   if(results.filter(Boolean).some(isFresh))break;
  }catch(error){console.warn(error.message);}
 }
}
await writeFile(join(radarDirectory,'latest.json'),JSON.stringify({...frames[0],frames})+'\n');
if(process.env.GITHUB_OUTPUT){
 const hasFreshRadar=frames.some(isFresh);
 await appendFile(process.env.GITHUB_OUTPUT,`has_fresh_radar=${hasFreshRadar}\n`);
}

await meshPublication;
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

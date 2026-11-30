import {execFile} from 'node:child_process';
import {appendFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {fromArrayBuffer} from 'geotiff';
import {build} from 'vite';
import {
 MAX_RADAR_FILE_BYTES,RADAR_FRESH_MS,dateFromMetadata,getRadarCatalog,projectionFor,radarImageMetadata,recentRadarSlots,
} from '../lib/radar.mjs';

const pagesOrigin='https://marchelloputns-ctrl.github.io';
const run=promisify(execFile);
const convertScript=fileURLToPath(new URL('./pages-radar-odim.py',import.meta.url));

async function convertOdim(body,observedAt){
 const dir=await mkdtemp(join(tmpdir(),'opera-'));
 try{
  const input=join(dir,'source.h5'),output=join(dir,'dbzh.tiff');
  await writeFile(input,Buffer.from(body));
  await run('/usr/bin/python3',[convertScript,input,output,observedAt],{timeout:20_000});
  const bytes=await readFile(output);
  return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
 }finally{await rm(dir,{recursive:true,force:true});}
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

let catalog;
try{
 catalog=await getRadarCatalog({server:true});
 console.log(`OPERA catalogue: ${catalog.urls.filter(url=>url.endsWith('.tiff')).length} GeoTIFF, ${catalog.urls.filter(url=>url.endsWith('.h5')).length} ODIM HDF5.`);
}catch(error){
 console.warn(error.message);
}
const slots=recentRadarSlots(catalog?.urls??[]);
const frames=(await Promise.all(slots.map(slot=>publishSlot(slot,radarDirectory,catalog.url)))).filter(Boolean);
await writeFile(join(radarDirectory,'latest.json'),JSON.stringify({...frames[0],frames})+'\n');
if(process.env.GITHUB_OUTPUT){
 const hasFreshRadar=frames.some(frame=>Date.now()-Date.parse(frame.observedAt)<=RADAR_FRESH_MS);
 await appendFile(process.env.GITHUB_OUTPUT,`has_fresh_radar=${hasFreshRadar}\n`);
}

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

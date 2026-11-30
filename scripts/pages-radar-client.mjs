import {dateFromMetadata,isRadarFile,readRadarFrame} from '../lib/radar.mjs';

const moduleUrl=import.meta.url;
const radarDirectory=new URL('radar/',moduleUrl);
const maxFrameAgeMs=90*60_000;
let cachedFrame=null;
let manifestRequest=null;

async function latestFrame(refresh=false){
 if(!refresh&&cachedFrame&&Date.now()-cachedFrame.loadedAt<60_000)return cachedFrame.frame;
 if(manifestRequest)return manifestRequest;
 manifestRequest=(async()=>{
  const response=await fetch(new URL('latest.json',radarDirectory),{
   cache:'no-cache',signal:AbortSignal.timeout(10_000)
  });
  if(!response.ok)throw Error(`GitHub Pages OPERA kadra katalogs atbildēja ar HTTP ${response.status}.`);
  const frame=await response.json();
  if(!isRadarFile(frame.sourceUrl)||frame.observedAt!==dateFromMetadata({},frame.sourceUrl)){
   throw Error('Publicētajam OPERA kadram ir nederīga izcelsmes informācija.');
  }
  const expectedAsset='opera-'+frame.observedAt.slice(0,16).replace(/[-:]/g,'')+'.tiff';
  if(frame.asset!==expectedAsset)throw Error('OPERA kadra nosaukums neatbilst novērojuma laikam.');
  cachedFrame={frame,loadedAt:Date.now()};
  return frame;
 })().finally(()=>{manifestRequest=null});
 return manifestRequest;
}

async function readFrame(frame,lat,lon,signal){
 const age=Date.now()-Date.parse(frame.observedAt);
 const provenance={fileUrl:frame.sourceUrl,catalogUrl:frame.catalogUrl,access:'GitHub Pages · OPERA kadrs'};
 if(!Number.isFinite(age)||age< -5*60_000)throw Error('Publicētā OPERA kadra laiks nav derīgs.');
 if(age>maxFrameAgeMs){
  return {...provenance,status:'stale',dbz:null,observedAt:frame.observedAt,fetchedAt:new Date().toISOString(),latitude:lat,longitude:lon};
 }
 const result=await readRadarFrame(new URL(frame.asset,radarDirectory).href,lat,lon,signal);
 if(result.observedAt!==frame.observedAt)throw Error('OPERA faila novērojuma laiks neatbilst katalogam.');
 return {...result,...provenance};
}

export async function readPublishedRadar(lat,lon,signal){
 const frame=await latestFrame();
 signal?.throwIfAborted();
 try{return await readFrame(frame,lat,lon,signal)}
 catch(error){
  if(!error.message.includes('HTTP 404'))throw error;
  // A cached manifest can point to a snapshot that a new Pages deployment replaced.
  const updated=await latestFrame(true);
  if(updated.asset===frame.asset)throw error;
  return await readFrame(updated,lat,lon,signal);
 }
}

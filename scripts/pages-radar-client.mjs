import {
 RADAR_FRESH_MS,RADAR_LOOKBACK_MS,dateFromMetadata,getRadarCatalog,isRadarFile,readRadarFrame,recentRadarSlots,
} from '../lib/radar.mjs';

const directory=new URL('radar/',import.meta.url);
let cachedManifest=null;
let manifestRequest=null;

function validateFrame(frame){
 if(frame.provider==='kaia'){
  const url=/^https:\/\/avaandmed\.keskkonnaportaal\.ee\/api\/lists\/active\/items\/[1-9]\d*\/files\/[1-9]\d*$/;
  const expected='kaia-'+frame.observedAt.replace(/[-:]/g,'').slice(0,15)+'.tiff';
  if(!url.test(frame.sourceUrl)||!Number.isFinite(Date.parse(frame.observedAt))||frame.asset!==expected){
   throw Error('KAIA kadram ir nederīga izcelsmes informācija.');
  }
  return frame;
 }
 if(!isRadarFile(frame.sourceUrl)||frame.observedAt!==dateFromMetadata({},frame.sourceUrl)){
  throw Error('Publicētajam OPERA kadram ir nederīga izcelsmes informācija.');
 }
 const expectedAsset='opera-'+frame.observedAt.slice(0,16).replace(/[-:]/g,'')+'.tiff';
 if(frame.asset!==expectedAsset)throw Error('OPERA kadra nosaukums neatbilst novērojuma laikam.');
 return frame;
}

async function getManifest(refresh=false){
 if(!refresh&&cachedManifest&&Date.now()-cachedManifest.loadedAt<60_000)return cachedManifest.frames;
 if(manifestRequest)return manifestRequest;
 manifestRequest=(async()=>{
  const response=await fetch(new URL('latest.json',directory),{
   cache:'no-cache',signal:AbortSignal.timeout(8_000),
  });
  if(!response.ok)throw Error(`GitHub Pages OPERA katalogs atbildēja ar HTTP ${response.status}.`);
  const manifest=await response.json();
  const frames=(manifest.frames??(manifest.asset?[manifest]:[])).map(validateFrame);
  cachedManifest={frames,loadedAt:Date.now()};
  return frames;
 })().finally(()=>{manifestRequest=null});
 return manifestRequest;
}

function provenance(frame,access){
 return {fileUrl:frame.sourceUrl,catalogUrl:frame.catalogUrl,access};
}

async function sampleFrame(frame,lat,lon,signal){
 signal?.throwIfAborted();
 const local=Boolean(frame.asset);
 const url=local?new URL(frame.asset,directory).href:frame.sourceUrl;
 const result=await readRadarFrame(url,lat,lon,signal,{full:!local,provider:frame.provider});
 if(result.observedAt!==frame.observedAt)throw Error('OPERA faila laiks neatbilst katalogam.');
 const access=frame.provider==='kaia'?'GitHub Pages · Sürgavere / KAIA':
  local?'GitHub Pages · OPERA kadrs':'Tiešā rezerves piekļuve · EUMETNET ORD';
 return {...result,...provenance(frame,access)};
}

const isFresh=frame=>{
 const age=Date.now()-Date.parse(frame?.observedAt);
 return age>= -5*60_000&&age<=RADAR_FRESH_MS;
};

async function sampleSlot(slot,lat,lon,signal){
 for(const sourceUrl of slot.urls){
  try{return await sampleFrame({...slot,sourceUrl},lat,lon,signal)}
  catch(error){signal?.throwIfAborted();}
 }
 return null;
}

async function directSlots(){
 const catalog=await getRadarCatalog();
 return recentRadarSlots(catalog.urls.filter(url=>url.endsWith('.tiff'))).map(slot=>({...slot,catalogUrl:catalog.url}));
}

export async function readPublishedRadar(lat,lon,signal){
 let latest;
 let fallbackResult;
 try{
  [latest]=await getManifest();
  if(isFresh(latest)){
   try{fallbackResult=await sampleFrame(latest,lat,lon,signal)}
   catch(error){
    if(!error.message.includes('HTTP 404'))throw error;
    const [updated]=await getManifest(true);
    if(updated?.asset!==latest.asset&&isFresh(updated)){
     latest=updated;
     fallbackResult=await sampleFrame(latest,lat,lon,signal);
    }
   }
   if(fallbackResult&&(latest.provider!=='kaia'||['ok','undetect'].includes(fallbackResult.status)))return fallbackResult;
  }
 }catch(error){signal?.throwIfAborted();}
 // A delayed Pages deployment is independent of the real-time ORD catalogue.
 try{
  const slots=(await directSlots()).filter(isFresh);
  for(const slot of slots.slice(0,2)){
   const result=await sampleSlot(slot,lat,lon,signal);
   if(result)return result;
  }
 }catch(error){signal?.throwIfAborted();}
 if(fallbackResult)return fallbackResult;
 if(latest&&!isFresh(latest)){
  const access=latest.provider==='kaia'?'GitHub Pages · pēdējais Sürgavere kadrs':'GitHub Pages · pēdējais publicētais OPERA kadrs';
  return {...provenance(latest,access),provider:latest.provider,
   status:'stale',dbz:null,observedAt:latest.observedAt,fetchedAt:new Date().toISOString(),latitude:lat,longitude:lon};
 }
 throw Error('Neizdevās nolasīt aktuālu kadru no GitHub Pages vai EUMETNET rezerves krātuvēm.');
}

export async function readRadarHistory(lat,lon,signal){
 const minTime=Date.now()-RADAR_LOOKBACK_MS;
 const local=(await getManifest().catch(()=>[])).filter(frame=>Date.parse(frame.observedAt)>=minTime);
 const readLocal=async()=>Promise.allSettled(local.map(frame=>sampleFrame(frame,lat,lon,signal)));
 let results=await readLocal();
 if(!results.some(result=>result.status==='fulfilled'&&isFresh(result.value))){
  const slots=await directSlots().catch(()=>[]);
  const alreadyRead=new Set(results.flatMap(result=>result.status==='fulfilled'?[result.value.observedAt]:[]));
  const direct=await Promise.allSettled(slots.filter(slot=>!alreadyRead.has(slot.observedAt)).map(slot=>sampleSlot(slot,lat,lon,signal)));
  results=results.concat(direct);
 }
 signal?.throwIfAborted();
 const samples=results.flatMap(result=>result.status==='fulfilled'&&result.value?[result.value]:[]);
 const isValue=sample=>['ok','undetect'].includes(sample.status);
 const provider=samples.find(sample=>sample.provider==='opera'&&isFresh(sample)&&isValue(sample))?.provider
  ??samples.find(sample=>sample.provider==='kaia'&&isValue(sample))?.provider;
 return samples.filter(sample=>!provider||sample.provider===provider).sort((a,b)=>a.observedAt.localeCompare(b.observedAt));
}

import {fromArrayBuffer,fromCustomClient} from 'geotiff';
import proj4 from 'proj4';

const GATEWAY='https://api.meteogate.eu/eu-eumetnet-weather-radar/collections/observations/locations/0-20010-0-OPERA';
const BACKUP_GATEWAY='https://radar-backup.meteogate.eu/api/collections/observations/locations/0-20010-0-OPERA';
const STORES=[
 'https://s3.waw3-1.cloudferro.com/openradar-24h',
 'https://object-store.os-api.cci1.ecmwf.int/openradar-24h-backup',
];
export const RADAR_FRESH_MS=30*60_000;
export const RADAR_LOOKBACK_MS=60*60_000;
export const MAX_RADAR_FILE_BYTES=16*1024*1024;
let catalogCache=null,catalogPromise=null,imageCache=null,imagePromise=null,gatewayRetryAfter=0;

export function dateFromMetadata(meta,url){
 const date=meta.enddate||meta.date,time=meta.endtime||meta.time;
 if(/^\d{8}$/.test(date||'')&&/^\d{6}$/.test(time||''))return `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}T${time.slice(0,2)}:${time.slice(2,4)}:${time.slice(4,6)}Z`;
 const m=url.match(/OPERA@(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})@/);
 if(!m)throw Error('Radara failam trūkst nolasāma novērojuma laika.');
 return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`;
}
export function isRadarFile(url){
 try{
  const object=new URL(url);
  if(object.username||object.password||object.search||object.hash)return false;
  const store=STORES.find(base=>object.href.startsWith(base+'/'));
  if(!store)return false;
  const key=object.href.slice(store.length+1);
  const match=/^(\d{4})\/(\d{2})\/(\d{2})\/OPERA\/COMP\/OPERA@(\d{8})T\d{4}@0@DBZH\.(?:tiff|h5)$/.exec(key);
  return Boolean(match)&&match[1]+match[2]+match[3]===match[4];
 }catch{return false}
}
const sortedFiles=links=>[...new Set(links.filter(isRadarFile))].sort((a,b)=>
 dateFromMetadata({},b).localeCompare(dateFromMetadata({},a))||Number(b.endsWith('.tiff'))-Number(a.endsWith('.tiff')));

// Keep one observation per 15-minute interval and retain matching mirrors for retries.
export function recentRadarSlots(urls,now=Date.now()){
 const slots=new Map();
 for(const url of sortedFiles(urls)){
  const observedAt=dateFromMetadata({},url),time=Date.parse(observedAt);
  if(time<now-RADAR_LOOKBACK_MS||time>now+5*60_000)continue;
  const interval=Math.floor(time/(15*60_000));
  if(!slots.has(interval))slots.set(interval,{observedAt,urls:[]});
  const slot=slots.get(interval);
  if(slot.observedAt===observedAt)slot.urls.push(url);
 }
 return [...slots.values()].slice(0,5);
}

async function gatewayCatalog(now,endpoint=GATEWAY,format='GeoTIFF'){
 const url=new URL(endpoint);
 url.search=new URLSearchParams({f:'CoverageJSON',standard_name:'DBZH',format,method:'comp',datetime:new Date(now-90*60000).toISOString()+'/'+new Date(now).toISOString()});
 const r=await fetch(url,{signal:AbortSignal.timeout(8000)});
 if(r.status===429){gatewayRetryAfter=now+10*60000;throw Error('Sasniegts MeteoGate anonīmo pieprasījumu limits.');}
 if(r.status===204)throw Error('Pēdējās 90 minūtēs avotā nav radara kadru.');
 if(!r.ok)throw Error(`MeteoGate HTTP ${r.status}.`);
 const j=await r.json();
 // CoverageJSON range values are placeholders; only the linked DBZH pixels are used.
 const links=[...(j.links||[]),...(j.coverages||[]).flatMap(c=>c.links||[])];
 const urls=sortedFiles(links.map(l=>l.href));
 if(!urls.length)throw Error('Avots neatgrieza DBZH GeoTIFF failus.');
 return {urls,url:url.href,access:'MeteoGate API'};
}

// The provider explicitly documents anonymous listing of this public ORD bucket.
// At UTC midnight the search covers both calendar days, with a bounded 90-min window.
async function bucketCatalog(storage,now){
 const start=new Date(now-90*60000),end=new Date(now);
 const days=[...new Set([start.toISOString().slice(0,10),end.toISOString().slice(0,10)])];
 const groups=await Promise.all(days.map(async day=>{
  const prefix=day.replaceAll('-','/')+'/OPERA/COMP/';
  const lower=day===start.toISOString().slice(0,10)?start:new Date(day+'T00:00:00Z');
  const marker=lower.toISOString().slice(0,16).replaceAll('-','').replace(':','');
  const url=new URL(storage);
  url.search=new URLSearchParams({'list-type':'2',prefix,'start-after':prefix+'OPERA@'+marker,'max-keys':'1000'});
  const r=await fetch(url,{signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error(`ORD failu katalogs HTTP ${r.status}.`);
  const xml=await r.text();
  if(/<IsTruncated>true<\/IsTruncated>/.test(xml))throw Error('ORD katalogs ir nepilnīgs.');
  // Only strictly validated OPERA DBZH object keys are accepted, never arbitrary URLs.
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m=>storage+'/'+m[1]);
 }));
 const urls=sortedFiles(groups.flat()).filter(url=>{const t=Date.parse(dateFromMetadata({},url));return t>=start.getTime()&&t<=now+5*60000});
 if(!urls.length)throw Error('Pēdējās 90 minūtēs ORD krātuvē nav radara kadru.');
 return {urls,url:storage,access:'EUMETNET ORD tiešā piekļuve'};
}
export async function directCatalog(now=Date.now()){
 const outcomes=await Promise.allSettled(STORES.map(store=>bucketCatalog(store,now)));
 const catalogs=outcomes.flatMap(outcome=>outcome.status==='fulfilled'?[outcome.value]:[]);
 const urls=sortedFiles(catalogs.flatMap(result=>result.urls));
 if(!urls.length){
  const failures=outcomes.map((outcome,i)=>`${new URL(STORES[i]).hostname}: ${outcome.reason?.message??'nav DBZH kadru'}`);
  throw Error(failures.join(' · '));
 }
 return {...catalogs.find(result=>result.urls.includes(urls[0])),urls};
}
export async function getRadarCatalog({server=false}={}){
 if(catalogCache&&Date.now()-catalogCache.at<120000)return catalogCache;
 if(catalogPromise)return catalogPromise;
 catalogPromise=(async()=>{
  const now=Date.now();
  const direct=directCatalog(now);
  const gateway=now>=gatewayRetryAfter?gatewayCatalog(now).catch(error=>{
   gatewayRetryAfter=Math.max(gatewayRetryAfter,now+5*60_000);
   throw error;
  }):null;
  const lookups=gateway?[gateway,direct]:[direct];
  if(server)lookups.push(gatewayCatalog(now,BACKUP_GATEWAY,'ODIM'));
  const outcomes=await Promise.allSettled(lookups);
  const results=outcomes.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
  const urls=sortedFiles(results.flatMap(result=>result.urls)).filter(url=>server||url.endsWith('.tiff'));
  if(!urls.length)throw Error(outcomes.map(result=>result.reason?.message).filter(Boolean).join(' · ')||'Nav pārlūkā nolasāma OPERA GeoTIFF kadra.');
  catalogCache={...results.find(result=>result.urls.includes(urls[0])),urls,at:Date.now()};
  return catalogCache;
 })().finally(()=>{catalogPromise=null});
 return catalogPromise;
}
export function projectionFor(image){
 const k=image.getGeoKeys();
 if(k.ProjCoordTransGeoKey!==10||k.ProjLinearUnitsGeoKey!==9001)throw Error('Radara avots mainījis projekciju; nolasīšana apturēta.');
 const vals=[k.ProjCenterLatGeoKey,k.ProjCenterLongGeoKey,k.ProjFalseEastingGeoKey,k.ProjFalseNorthingGeoKey];
 if(!vals.every(Number.isFinite))throw Error('Trūkst radara projekcijas metadatu.');
 return `+proj=laea +lat_0=${vals[0]} +lon_0=${vals[1]} +x_0=${vals[2]} +y_0=${vals[3]} +ellps=WGS84 +units=m +no_defs`;
}
export async function sampleImage(image,lat,lon,signal){
 const projection=projectionFor(image),origin=image.getOrigin(),resolution=image.getResolution();
 const xy=proj4('EPSG:4326',projection,[lon,lat]);
 if(!xy?.every(Number.isFinite))return {pixel:null,resolution:Math.abs(resolution[0]),status:'outside',dbz:null};
 const x=Math.floor((xy[0]-origin[0])/resolution[0]),y=Math.floor((xy[1]-origin[1])/resolution[1]);
 const base={pixel:{x,y},resolution:Math.abs(resolution[0])};
 if(x<0||y<0||x>=image.getWidth()||y>=image.getHeight())return {...base,status:'outside',dbz:null};
 const timeout=AbortSignal.timeout(20000);
 const rasters=await image.readRasters({window:[x,y,x+1,y+1],samples:[0],signal:signal?AbortSignal.any([signal,timeout]):timeout});
 const raw=rasters[0][0],meta=image.getGDALMetadata(0)||{},nodata=image.getGDALNoData();
 if(raw===nodata)return {...base,status:'nodata',dbz:null};
 const undetect=meta.undetect;
 if((String(undetect).toLowerCase()==='nan'&&Number.isNaN(raw))||(undetect!==undefined&&Number.isFinite(Number(undetect))&&raw===Number(undetect)))return {...base,status:'undetect',dbz:null};
 if(!Number.isFinite(raw))return {...base,status:'nodata',dbz:null};
 const scale=meta.SCALE!==undefined?Number(meta.SCALE):1,offset=meta.OFFSET!==undefined?Number(meta.OFFSET):0;
 const dbz=raw*scale+offset;
 if(!Number.isFinite(dbz)||dbz< -100||dbz>100)throw Error('Negaidīta radara vērtība; tā nav izmantota punktos.');
 return {...base,status:'ok',dbz:Number(dbz.toFixed(2))};
}
export function radarImageMetadata(image,url,{provider='opera'}={}){
 const meta=image.getGDALMetadata()||{},band=image.getGDALMetadata(0)||{};
 const products=provider==='kaia'?['CAPPI','PCAPPI','PPI','MAX']:['MAX'];
 if(band.DESCRIPTION!=='DBZH'||!products.includes(meta.product))throw Error('Avota fails nav paredzētais DBZH produkts.');
 const observedAt=dateFromMetadata(meta,url);
 if(!Number.isFinite(Date.parse(observedAt)))throw Error('Radara novērojuma laiks nav derīgs.');
 return {meta,observedAt};
}
async function loadImage(url,provider){
 if(imageCache?.url===url)return imageCache;
 if(imagePromise?.url===url)return imagePromise.promise;
 const promise=(async()=>{
  // Timeouts belong to each HTTP request so cached image readers remain reusable.
  const client={async request({headers,signal}={}){
   const timeout=AbortSignal.timeout(12000);
   const r=await fetch(url,{headers,signal:signal?AbortSignal.any([signal,timeout]):timeout});
   if(r.status!==206)throw Error(`Radara faila daļas pieprasījums HTTP ${r.status}.`);
   return {ok:r.ok,status:r.status,getHeader:n=>r.headers.get(n),getData:()=>r.arrayBuffer()};
  }};
  const tif=await fromCustomClient(client,{allowFullFile:false,blockSize:65536,cacheSize:32});
  const image=await tif.getImage();
  imageCache={url,image,...radarImageMetadata(image,url,{provider})};return imageCache;
 })();
 imagePromise={url,promise};try{return await promise}finally{imagePromise=null}
}
async function stage(name,task){try{return await task()}catch(error){throw new Error(`${name}: ${error instanceof Error?error.message:String(error)}`,{cause:error});}}
export async function readRadarFrame(url,lat,lon,signal,{full=false,provider='opera'}={}){
 const loaded=await stage('Radara faila ielāde',async()=>{
  if(!full)return loadImage(url,provider);
  if(!isRadarFile(url)||!url.endsWith('.tiff'))throw Error('Neparedzēts DBZH GeoTIFF avots.');
  const timeout=AbortSignal.timeout(12_000);
  const response=await fetch(url,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok)throw Error(`ORD krātuve atbildēja ar HTTP ${response.status}.`);
  const bytes=await response.arrayBuffer();
  if(!bytes.byteLength||bytes.byteLength>MAX_RADAR_FILE_BYTES)throw Error('Nederīgs DBZH faila izmērs.');
  const image=await (await fromArrayBuffer(bytes)).getImage();
  return {image,url,...radarImageMetadata(image,url)};
 });
 signal?.throwIfAborted();
 const sample=await stage('Radara pikseļa nolasīšana',()=>sampleImage(loaded.image,lat,lon,signal));
 return {...sample,observedAt:loaded.observedAt,scanStart:loaded.meta.startdate&&loaded.meta.starttime?dateFromMetadata({date:loaded.meta.startdate,time:loaded.meta.starttime},loaded.url):null,fetchedAt:new Date().toISOString(),source:provider==='kaia'?'Keskkonnaagentuur · Sürgavere':'EUMETNET OPERA CIRRUS / MeteoGate',provider,product:loaded.meta.prodname||'Maximum reflectivity composite',license:'CC BY 4.0',latitude:lat,longitude:lon};
}
export async function radarAt(lat,lon){
 const list=await stage('Radara katalogs',getRadarCatalog);
 return {...await readRadarFrame(list.urls[0],lat,lon),fileUrl:list.urls[0],catalogUrl:list.url,access:list.access};
}

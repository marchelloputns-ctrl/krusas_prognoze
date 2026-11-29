import {fromCustomClient} from 'geotiff';
import proj4 from 'proj4';

const GATEWAY='https://api.meteogate.eu/eu-eumetnet-weather-radar/collections/observations/locations/0-20010-0-OPERA';
const STORAGE='https://s3.waw3-1.cloudferro.com/openradar-24h';
let catalogCache=null,catalogPromise=null,imageCache=null,imagePromise=null,gatewayRetryAfter=0;

export function dateFromMetadata(meta,url){
 const date=meta.enddate||meta.date,time=meta.endtime||meta.time;
 if(/^\d{8}$/.test(date||'')&&/^\d{6}$/.test(time||''))return `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}T${time.slice(0,2)}:${time.slice(2,4)}:${time.slice(4,6)}Z`;
 const m=url.match(/OPERA@(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})@/);
 if(!m)throw Error('Radara failam trūkst nolasāma novērojuma laika.');
 return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`;
}
function safeFile(url){try{const u=new URL(url);return u.origin==='https://s3.waw3-1.cloudferro.com'&&u.pathname.startsWith('/openradar-24h/')&&/\/OPERA\/COMP\/OPERA@\d{8}T\d{4}@0@DBZH\.tiff$/.test(u.pathname);}catch{return false}}
const sortedFiles=links=>[...new Set(links.filter(safeFile))].sort().reverse();

async function gatewayCatalog(now){
 const url=new URL(GATEWAY);
 url.search=new URLSearchParams({f:'CoverageJSON',standard_name:'DBZH',format:'GeoTIFF',method:'comp',datetime:new Date(now-90*60000).toISOString()+'/'+new Date(now).toISOString()});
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
export async function directCatalog(now=Date.now()){
 const start=new Date(now-90*60000),end=new Date(now);
 const days=[...new Set([start.toISOString().slice(0,10),end.toISOString().slice(0,10)])];
 const groups=await Promise.all(days.map(async day=>{
  const prefix=day.replaceAll('-','/')+'/OPERA/COMP/';
  const lower=day===start.toISOString().slice(0,10)?start:new Date(day+'T00:00:00Z');
  const marker=lower.toISOString().slice(0,16).replaceAll('-','').replace(':','');
  const url=new URL(STORAGE);
  url.search=new URLSearchParams({'list-type':'2',prefix,'start-after':prefix+'OPERA@'+marker,'max-keys':'1000'});
  const r=await fetch(url,{signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error(`ORD failu katalogs HTTP ${r.status}.`);
  const xml=await r.text();
  if(/<IsTruncated>true<\/IsTruncated>/.test(xml))throw Error('ORD katalogs ir nepilnīgs.');
  // Only strictly validated OPERA DBZH object keys are accepted, never arbitrary URLs.
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m=>STORAGE+'/'+m[1]);
 }));
 const urls=sortedFiles(groups.flat()).filter(url=>{const t=Date.parse(dateFromMetadata({},url));return t>=start.getTime()&&t<=now+5*60000});
 if(!urls.length)throw Error('Pēdējās 90 minūtēs ORD krātuvē nav radara kadru.');
 return {urls,url:STORAGE,access:'EUMETNET ORD tiešā piekļuve'};
}
async function catalog(){
 if(catalogCache&&Date.now()-catalogCache.at<120000)return catalogCache;
 if(catalogPromise)return catalogPromise;
 catalogPromise=(async()=>{
  const now=Date.now();let result;
  if(now>=gatewayRetryAfter){try{result=await gatewayCatalog(now)}catch{gatewayRetryAfter=Math.max(gatewayRetryAfter,now+5*60000)}}
  if(!result)result=await directCatalog(now);
  catalogCache={...result,at:Date.now()};return catalogCache;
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
export async function sampleImage(image,lat,lon){
 const projection=projectionFor(image),origin=image.getOrigin(),resolution=image.getResolution();
 const xy=proj4('EPSG:4326',projection,[lon,lat]);
 if(!xy?.every(Number.isFinite))return {pixel:null,resolution:Math.abs(resolution[0]),status:'outside',dbz:null};
 const x=Math.floor((xy[0]-origin[0])/resolution[0]),y=Math.floor((xy[1]-origin[1])/resolution[1]);
 const base={pixel:{x,y},resolution:Math.abs(resolution[0])};
 if(x<0||y<0||x>=image.getWidth()||y>=image.getHeight())return {...base,status:'outside',dbz:null};
 const rasters=await image.readRasters({window:[x,y,x+1,y+1],samples:[0],signal:AbortSignal.timeout(20000)});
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
async function loadImage(url){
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
  const image=await tif.getImage(),meta=image.getGDALMetadata()||{},band=image.getGDALMetadata(0)||{};
  if(band.DESCRIPTION!=='DBZH'||meta.product!=='MAX')throw Error('Avota fails nav paredzētais maksimālās atstarojamības produkts.');
  imageCache={url,image,meta,observedAt:dateFromMetadata(meta,url)};return imageCache;
 })();
 imagePromise={url,promise};try{return await promise}finally{imagePromise=null}
}
async function stage(name,task){try{return await task()}catch(error){throw new Error(`${name}: ${error instanceof Error?error.message:String(error)}`,{cause:error});}}
export async function radarAt(lat,lon){
 const list=await stage('Radara katalogs',catalog);
 const loaded=await stage('Radara faila ielāde',()=>loadImage(list.urls[0]));
 const sample=await stage('Radara pikseļa nolasīšana',()=>sampleImage(loaded.image,lat,lon));
 return {...sample,observedAt:loaded.observedAt,scanStart:loaded.meta.startdate&&loaded.meta.starttime?dateFromMetadata({date:loaded.meta.startdate,time:loaded.meta.starttime},loaded.url):null,fetchedAt:new Date().toISOString(),fileUrl:loaded.url,catalogUrl:list.url,access:list.access,source:'EUMETNET OPERA CIRRUS / MeteoGate',product:loaded.meta.prodname||'Maximum reflectivity composite',license:'CC BY 4.0',latitude:lat,longitude:lon};
}

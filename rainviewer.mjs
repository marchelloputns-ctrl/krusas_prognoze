const catalogUrl='https://api.rainviewer.com/public/weather-maps.json';
const host='https://tilecache.rainviewer.com';
const zoom=7,size=256;
const recentMs=60*60_000;
const currentMs=30*60_000;

// RainViewer Universal Blue, rain colors for −10 through 65 dBZ.
const palette=[
 '63615914','66635a19','69665c1e','6c685d24','6f6b5f29','726e612e','75706234','78736439',
 '7c75653e','7f786744','827b6949','857d6a4e','88806c54','8b826d59','8e856f5e','92887164',
 '9e93756e','aa9e7978','b6a97e82','c2b4828c','cec08796','d2c48ba0','d6c88faa','dacc93b4',
 'ded097be','88ddeeff','6cd1ebff','51c5e8ff','36bae5ff','1baee2ff','00a3e0ff','009ad5ff',
 '0091caff','0088bfff','007fb4ff','0077aaff','0070a3ff','00699cff','006295ff','005b8eff',
 '005588ff','005180ff','004e78ff','004a70ff','004768ff','ffee00ff','ffe000ff','ffd200ff',
 'ffc500ff','ffb700ff','ffaa00ff','ff9f00ff','ff9500ff','ff8b00ff','ff8100ff','ff4400ff',
 'f23600ff','e62800ff','d91b00ff','cd0d00ff','c10000ff','a80000ff','8f0000ff','760000ff',
 '5d0000ff','ffaaffff','ff9fffff','ff95ffff','ff8bffff','ff81ffff','ff77ffff','ff6cffff',
 'ff62ffff','ff58ffff','ff4effff','ffffffff',
].map(hex=>hex.match(/../g).map(channel=>parseInt(channel,16)));

export function estimateReflectivity([red,green,blue,alpha]){
 if(alpha===0)return {dbz:null,lowerBound:false};
 const candidates=palette.flatMap(([r,g,b,a],index)=>{
  if(a!==alpha)return [];
  const error=Math.ceil(255/(2*a));
  return [Math.abs(r-red),Math.abs(g-green),Math.abs(b-blue)].every(delta=>delta<=error)
   ?[index-10]:[];
 });
 if(candidates.length!==1)return {dbz:null,lowerBound:false};
 return {dbz:candidates[0],lowerBound:candidates[0]===65};
}

function tileFor(lat,lon){
 if(Math.abs(lat)>85.05)return null;
 const world=size*2**zoom;
 const angle=lat*Math.PI/180;
 const x=Math.min(world-1,Math.max(0,Math.floor((lon+180)/360*world)));
 const y=Math.min(world-1,Math.max(0,Math.floor((1-Math.asinh(Math.tan(angle))/Math.PI)/2*world)));
 return {path:`${size}/${zoom}/${Math.floor(x/size)}/${Math.floor(y/size)}`,x:x%size,y:y%size};
}

async function loadFrame(frame,tile,latitude,longitude,signal){
 const fileUrl=host+frame.path+'/'+tile.path+'/2/0_0.png';
 const response=await fetch(fileUrl,{redirect:'error',signal});
 if(!response.ok)throw Error(`RainViewer kadrs HTTP ${response.status}.`);
 const bitmap=await createImageBitmap(await response.blob());
 try{
  if(bitmap.width!==size||bitmap.height!==size)throw Error('Negaidīts RainViewer attēla izmērs.');
  const canvas=document.createElement('canvas');
  canvas.width=size;
  canvas.height=size;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  context.drawImage(bitmap,0,0);
  const pixel=context.getImageData(tile.x,tile.y,1,1).data;
  return {...estimateReflectivity(pixel),status:'alternate',transparent:pixel[3]===0,
   observedAt:new Date(frame.time*1000).toISOString(),fetchedAt:new Date().toISOString(),
   source:'RainViewer',access:'RainViewer · rezerves attēls',fileUrl,catalogUrl,latitude,longitude};
 }finally{bitmap.close();}
}

export async function rainViewerFrames(lat,lon,signal,{history=false}={}){
 const tile=tileFor(lat,lon);
 if(!tile)return [];
 const response=await fetch(catalogUrl,{signal,redirect:'error'});
 if(!response.ok)throw Error(`RainViewer katalogs HTTP ${response.status}.`);
 const data=await response.json();
 if(data.host!==host||!Array.isArray(data.radar?.past))throw Error('Negaidīts RainViewer katalogs.');
 const now=Date.now(),maxAge=history?recentMs:currentMs;
 const frames=data.radar.past.filter(frame=>{
  const age=now-frame.time*1000;
  return Number.isInteger(frame.time)&&age>=0&&age<=maxAge&&/^\/v2\/radar\/[a-f0-9]+$/.test(frame.path);
 }).sort((a,b)=>a.time-b.time).slice(history?-7:-1);
 const results=await Promise.allSettled(frames.map(frame=>loadFrame(frame,tile,lat,lon,signal)));
 signal?.throwIfAborted();
 return results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
}

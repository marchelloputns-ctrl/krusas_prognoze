const base='https://avaandmed.keskkonnaportaal.ee/api/lists/active/items';
export const kaiaCatalogUrl=base+'/query';

// Public Sürgavere CAP reflectivity products published by the Estonian Environment Agency.
export async function getKaiaFrames(now=Date.now(),phenomenon='CAP'){
 const newerThan=new Date(now-60*60_000).toISOString();
 const isEqual=(field,value)=>({isEqual:{field,value}});
 const response=await fetch(kaiaCatalogUrl,{
  method:'POST',
  headers:{'Content-Type':'application/json'},
  body:JSON.stringify({
   filter:{and:{children:[
    isEqual('$contentType','0102FB01'),
    isEqual('Phenomenon',phenomenon),
    isEqual('Radar','Sürgavere radar (SUR)'),
    {greaterThan:{field:'Timestamp',value:newerThan}},
   ]}},
   pageSize:20,includeFileMetadata:true,fields:['Timestamp','Radar','Phenomenon'],
  }),
  redirect:'error',signal:AbortSignal.timeout(12_000),
 });
 if(!response.ok)throw Error(`KAIA API HTTP ${response.status}.`);
 const data=await response.json();
 const frames=(data.documents??[]).flatMap(doc=>{
  const stamp=Date.parse(doc.metadata?.Timestamp);
  if(!Number.isFinite(stamp)||stamp<Date.parse(newerThan)||stamp>now+5*60_000||!Number.isSafeInteger(doc.id)||doc.id<1)return [];
  const file=doc.fileMetadata?.find(f=>Number.isSafeInteger(f.id)&&f.id>0&&
   /^(?:sur|eesur|eesyr)\..+\.(?:cap|vol)(?:\.[\w-]+)?\.h5$/i.test(f.name??''));
  return file?[{observedAt:new Date(stamp).toISOString().replace('.000Z','Z'),sourceUrl:`${base}/${doc.id}/files/${file.id}`,stamp}]:[];
 }).sort((a,b)=>b.stamp-a.stamp);
 const bins=new Set();
 return frames.filter(frame=>{
  const bin=Math.floor(frame.stamp/(15*60_000));
  if(bins.has(bin))return false;
  bins.add(bin);
  return true;
 }).slice(0,phenomenon==='VOL'?3:5);
}

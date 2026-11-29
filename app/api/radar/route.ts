import {radarAt} from '../../../lib/radar.mjs';
export async function GET(request: Request){
 const p=new URL(request.url).searchParams,lat=Number(p.get('lat')),lon=Number(p.get('lon'));
 if(!p.get('lat')?.trim()||!p.get('lon')?.trim()||!Number.isFinite(lat)||!Number.isFinite(lon)||lat< -90||lat>90||lon< -180||lon>180)return Response.json({error:'Nederīgas WGS84 koordinātas.'},{status:400});
 try{return Response.json(await radarAt(lat,lon),{headers:{'Cache-Control':'public, max-age=60','X-Content-Type-Options':'nosniff'}});}
 catch(error){return Response.json({error:error instanceof Error?error.message:'Radara avots nav sasniedzams.'},{status:502,headers:{'Cache-Control':'no-store'}});}
}

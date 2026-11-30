export const MODEL_VERSION='ZPD-v3-2026-10-26';
export const PROFILES=[600,500,400];
export const BASE_FIELDS=['cape','freezing_level_height','wind_speed_10m','wind_direction_10m',...PROFILES.flatMap(p=>['wind_speed','wind_direction','geopotential_height'].map(v=>`${v}_${p}hPa`))];
export const FORECAST_WEIGHTS={cape:2,li:2,flh:2,shear:1};
export const FORECAST_MAX=Object.values(FORECAST_WEIGHTS).reduce((sum,points)=>sum+points,0);
export const RADAR_MAX=2;
export const COMBINED_MAX=FORECAST_MAX+RADAR_MAX;
export const num=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
export function vector(s,d){const a=d*Math.PI/180;return [-s*Math.sin(a),-s*Math.cos(a)];}
export function shear6km(h,i,elevation){
 const s=num(h.wind_speed_10m?.[i]),d=num(h.wind_direction_10m?.[i]);if(s===null||d===null||num(elevation)===null)return null;
 const target=elevation+6000;
 const profile=PROFILES.map(p=>({z:num(h[`geopotential_height_${p}hPa`]?.[i]),s:num(h[`wind_speed_${p}hPa`]?.[i]),d:num(h[`wind_direction_${p}hPa`]?.[i])})).filter(x=>x.z!==null&&x.s!==null&&x.d!==null).sort((a,b)=>a.z-b.z);
 for(let j=0;j<profile.length-1;j++){const a=profile[j],b=profile[j+1];if(a.z<=target&&target<=b.z&&b.z>a.z){const v0=vector(s,d),va=vector(a.s,a.d),vb=vector(b.s,b.d),f=(target-a.z)/(b.z-a.z);return Math.hypot(va[0]+f*(vb[0]-va[0])-v0[0],va[1]+f*(vb[1]-va[1])-v0[1]);}}
 return null;
}
export function calculate(h,i,elevation){
 const cape=num(h.cape?.[i]),li=num(h.lifted_index?.[i]),flh=num(h.freezing_level_height?.[i]),shear=shear6km(h,i,elevation);
 const factors=[{key:'cape',label:'CAPE',v:cape,unit:'J/kg',digits:0,hit:cape!==null&&cape>1000,hint:'Virs 1000 J/kg'},
 {key:'li',label:'Celšanās indekss · LI',v:li,unit:'',digits:1,hit:li!==null&&li<=-4,hint:'−4 vai mazāk'},
 {key:'flh',label:'0 °C izotermas augstums',v:flh,unit:'m',digits:0,hit:flh!==null&&flh<=3000,hint:'Līdz 3000 m virs jūras'},
 {key:'shear',label:'Vēja bīde · 10 m–6 km',v:shear,unit:'m/s',digits:1,hit:shear!==null&&shear>10,hint:'Virs 10 m/s'}].map(f=>{
  const max=FORECAST_WEIGHTS[f.key];
  return {...f,max,hint:`${f.hint}: +${max}`,points:f.v===null?null:f.hit?max:0};
 });
 const complete=factors.every(f=>f.v!==null);return {time:h.time[i]*1000,factors,complete,score:complete?factors.reduce((s,f)=>s+f.points,0):null};
}
export function riskLevel(s){return s<=2?0:s<=4?1:s<=6?2:3;}
export function riskLabel(s){return ['Ļoti zems','Zems','Mērens–augsts','Ļoti augsts'][riskLevel(s)];}
export function forecastUrl({lat,lon,model='gfs_global',run=null}){
 const fields=model==='gfs_global'?['lifted_index',...BASE_FIELDS]:BASE_FIELDS;
 const u=new URL(run?'https://single-runs-api.open-meteo.com/v1/forecast':'https://api.open-meteo.com/v1/forecast');
 const p={latitude:lat,longitude:lon,elevation:'nan',models:model,hourly:fields.join(','),wind_speed_unit:'ms',timezone:'UTC',timeformat:'unixtime'};
 if(run){p.run=run;p.forecast_days='3';}else{p.forecast_hours='48';p.past_hours='3';}
 u.search=new URLSearchParams(p);return u.href;
}
export function parseForecast(data){
 if(!Array.isArray(data.hourly?.time)||!data.hourly.time.length)throw Error('Avots neatgrieza stundu datus.');
 if(data.hourly.time.some(t=>num(t)===null))throw Error('Negaidīts laika formāts.');
 for(const p of ['10m',...PROFILES.map(n=>`${n}hPa`)])if(data.hourly_units?.[`wind_speed_${p}`]!=='m/s')throw Error('Avots atgrieza neparedzētas vēja mērvienības.');
 return data.hourly.time.map((_,i)=>calculate(data.hourly,i,data.elevation));
}
export function radarPoints(radar,now=Date.now()){
 if(!radar||radar.provider==='kaia'||!['ok','undetect'].includes(radar.status))return null;
 const age=(now-Date.parse(radar.observedAt))/60000;
 if(!Number.isFinite(age)||age< -5||age>30)return null;
 if(radar.status==='undetect')return 0;
 const dbz=num(radar.dbz);
 return dbz===null?null:dbz>55?RADAR_MAX:0;
}
export function combineRadar(radar,forecast,now=Date.now()){
 if(forecast?.run)return {score:null,reason:'Arhīva prognozei aktuālā radara punktus nepievieno.'};
 if(radar?.status==='stale')return {score:null,reason:'Pēdējais publicētais radara kadrs ir novecojis.'};
 if(radar?.provider==='kaia')return {score:null,reason:'Pieejams Sürgavere rezerves mērījums. Punktu summai vajadzīgs aktuāls OPERA mērījums.'};
 if(radar?.status==='alternate')return {score:null,reason:'Pieejama RainViewer rezerves karte. Punktu summai vajadzīgs aktuāls OPERA mērījums.'};
 if(radar?.status==='outside')return {score:null,reason:'Vieta ir ārpus OPERA Eiropas radara kompozīta režģa.'};
 if(radar&&forecast&&(Math.abs(radar.latitude-forecast.lat)>0.0001||Math.abs(radar.longitude-forecast.lon)>0.0001))return {score:null,reason:'Prognozei un radaram atšķiras izvēlētā vieta.'};
 if(!radar||radar.provider==='kaia'||!['ok','undetect'].includes(radar.status))return {score:null,reason:'Nav derīgu radara datu šajā vietā.'};
 const age=(now-Date.parse(radar.observedAt))/60000;
 if(!Number.isFinite(age)||age< -5||age>30)return {score:null,reason:'Radara novērojums ir pārāk vecs pašreizējam novērtējumam.'};
 const extra=radarPoints(radar,now);
 if(extra===null)return {score:null,reason:'Nav derīgas atstarojamības vērtības.'};
 if(!forecast)return {score:null,reason:'Gaida GFS prognozi.'};
 const obs=Date.parse(radar.observedAt);const row=forecast.allRows.reduce((best,r)=>!best||Math.abs(r.time-obs)<Math.abs(best.time-obs)?r:best,null);
 if(!row?.complete||Math.abs(row.time-obs)>30*60000)return {score:null,reason:'Nav pilnas GFS stundas 30 minūšu robežās no novērojuma.'};
 return {score:row.score+extra,extra,forecastTime:row.time,observedAt:radar.observedAt,row,reason:'Saskaņoti dati'};
}

import {MODEL_VERSION,FORECAST_WEIGHTS,FORECAST_MAX,RADAR_MAX,COMBINED_MAX,forecastUrl,parseForecast,riskLevel,riskLabel,radarPoints,combineRadar} from './model.mjs?v=live-radar-1';
import {estimateHail,isFreshMeshTime} from './hail-mesh.mjs';
import {countryForPoint,showCountryFlag} from './country.mjs';
import {drawHailstone} from './hail-grauds.mjs?v=outline-1';
const $=id=>document.getElementById(id);
const exportButton=$('export');
const gridMeta=$('gridMeta');
const riskPanel=$('category').closest('.riskPanel');
const formatter=new Intl.DateTimeFormat('lv-LV',{timeZone:'Europe/Riga',timeZoneName:'shortOffset',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
const stamp=t=>t&&Number.isFinite(new Date(t).getTime())?formatter.format(new Date(t)):'—';
const colors=['#83c8df','#9ad5b2','#efc466','#ff9d7a'];
const display=(v,unit='',n=0)=>typeof v!=='number'||!Number.isFinite(v)?'Nav datu':new Intl.NumberFormat('lv-LV',{maximumFractionDigits:n,minimumFractionDigits:n}).format(v)+(unit?' '+unit:'');
const signed=v=>typeof v==='number'&&Number.isFinite(v)?new Intl.NumberFormat('lv-LV',{minimumFractionDigits:1,maximumFractionDigits:1,signDisplay:'exceptZero'}).format(v):'Nav datu';
const factorValue=f=>f.key==='li'?signed(f.v):display(f.v,f.unit,f.digits);
const coords=loc=>`${Math.abs(loc.lat).toFixed(4)}° ${loc.lat<0?'S':'N'} · ${Math.abs(loc.lon).toFixed(4)}° ${loc.lon<0?'W':'E'}`;
let place={lat:56.889,lon:23.958,name:'Jaunmārupe',countryCode:'LV'},mapModule=null;
let forecast=null,radar=null,radarError=null,selected=0,forecastSeq=0,radarSeq=0,compareSeq=0,searchSeq=0;
let forecastAbort=null,radarAbort=null,searchAbort=null,comparisonModels=null;
let nextRadarRefresh=0;
let hailEstimate=null,hailRequest=null,forecastIsArchive=false;

function renderHailEstimate(){
 const estimate=!forecastIsArchive&&hailEstimate&&isFreshMeshTime(hailEstimate.observedAt)?hailEstimate:null;
 $('hailResult').textContent=estimate?display(estimate.cm,'cm',1):'0 cm';
 $('hailMethod').textContent=estimate?'Eksperimentāla radara aplēse · MESH':'Nav radara aplēses';
 $('hailContext').textContent=estimate?estimate.station+' · '+stamp(estimate.observedAt):'';
 drawHailstone($('hailStone'),estimate?.cm??0);
}

async function loadHailEstimate(loc){
 hailRequest?.abort();
 const request=new AbortController();
 hailRequest=request;
 try {
  const result=await estimateHail(loc.lat,loc.lon,AbortSignal.any([request.signal,AbortSignal.timeout(18_000)]));
  if(!request.signal.aborted)hailEstimate=result;
 } catch {
  if(!request.signal.aborted)hailEstimate=null;
 } finally {
  if(hailRequest===request){hailRequest=null;renderHailEstimate();}
 }
}
let selectedSearchName='',forecastLoading=false;
function refreshRequested(){
 return selectedSearchName!==''&&$('placeSearch').value.trim()===selectedSearchName;
}
function updateSearchButton(){
 const refresh=refreshRequested();
 $('searchButton').textContent=refresh?'Atjaunot datus':'Meklēt vietu';
 $('searchButton').disabled=Boolean(searchAbort)||(refresh&&forecastLoading);
}
let radarHistory=null,historyRequest=null,radarSelection=null;
let activeMetric=null,observation=null;
const isRadarChart=()=>activeMetric==='dbz';
const radarClient=()=>import('./radar-client.mjs?v=live-radar-1');
const reserveClient=()=>import('./rainviewer.mjs');
const hasOperaValue=frame=>['ok','undetect'].includes(frame?.status);
const isRecentFrame=frame=>Date.now()-Date.parse(frame?.observedAt)<=30*60_000;
function location(){return {...place}}
function state(id,text,kind=''){const e=$(id);e.textContent=text;e.classList.remove('error','warning','ok');if(kind)e.classList.add(kind)}
function validLocation(loc){return Number.isFinite(loc.lat)&&Number.isFinite(loc.lon)&&loc.lat>=-90&&loc.lat<=90&&loc.lon>=-180&&loc.lon<=180}
function choosePlace(loc,recenter=true,userSelected=true){
 if(!validLocation(loc)){state('searchStatus','Platums jāievada no −90 līdz 90, garums no −180 līdz 180.','error');return}
 searchSeq++;searchAbort?.abort();searchAbort=null;
 historyRequest?.abort();
 historyRequest=null;radarHistory=null;radarSelection=null;
 hailEstimate=null;renderHailEstimate();
 place={lat:loc.lat,lon:loc.lon,name:loc.name||'Izvēlētais punkts',countryCode:/^[A-Z]{2}$/.test(loc.countryCode)?loc.countryCode:null};
 $('selectedPlace').textContent=place.name;$('selectedCoords').textContent=coords(place);$('lat').value=place.lat;$('lon').value=place.lon;
 $('searchResults').hidden=true;mapModule?.updateMap(place,recenter);if(isRadarChart())drawChart();
 if(userSelected){
  selectedSearchName=place.name;
  $('placeSearch').value=selectedSearchName;
 }
 if(!place.countryCode)void setPointCountry(place);
 updateSearchButton();
 renderFavorites();
 state('searchStatus','');loadForecast();loadRadar();
}
async function jsonFetch(url,signal){const r=await fetch(url,{signal});let d;try{d=await r.json()}catch{throw Error(r.status===204?'Avots šim periodam nesniedz datus.':'Avota atbilde nav nolasāma.')}if(!r.ok||d.error)throw Error(d.reason||d.error||`Avots atbildēja ar HTTP ${r.status}.`);return d}
async function searchPlaces(event){
 event.preventDefault();
 if(refreshRequested()){
  loadForecast();
  loadRadar({refresh:true});
  return;
 }
 const query=$('placeSearch').value.trim();if(query.length<2){state('searchStatus','Ievadi vismaz divus burtus.','warning');return}
 const seq=++searchSeq;searchAbort?.abort();const controller=new AbortController();searchAbort=controller;const timer=setTimeout(()=>controller.abort(),15000);
 updateSearchButton();$('searchResults').hidden=true;state('searchStatus','Meklē vietu…');
 try{
  const u=new URL('https://geocoding-api.open-meteo.com/v1/search');u.search=new URLSearchParams({name:query,count:8,language:'lv',format:'json'});
  const j=await jsonFetch(u,controller.signal);if(seq!==searchSeq)return;
  const results=(j.results||[]).filter(p=>validLocation({lat:p.latitude,lon:p.longitude}));
  if(!results.length){state('searchStatus','Vieta nav atrasta. Precizē nosaukumu vai izvēlies punktu kartē.','warning');return}
  $('searchResults').replaceChildren(...results.map(p=>{const b=document.createElement('button');b.type='button';b.className='searchResult';const name=document.createElement('strong');name.textContent=p.name;const detail=document.createElement('small');detail.textContent=[p.admin1,p.country,coords({lat:p.latitude,lon:p.longitude})].filter(Boolean).join(' · ');b.append(name,detail);b.onclick=()=>{searchSeq++;$('placeSearch').value=p.name;choosePlace({lat:p.latitude,lon:p.longitude,name:[p.name,p.country].filter(Boolean).join(', '),countryCode:p.country_code})};return b}));
  $('searchResults').hidden=false;state('searchStatus',`Atrastas ${results.length} vietas. Izvēlies atbilstošo.`);
 }catch(e){if(seq===searchSeq)state('searchStatus',e.name==='AbortError'?'Meklēšana neatbildēja laikā. Izvēlies punktu kartē.':e.message,'error')}
 finally{
  clearTimeout(timer);
  if(searchAbort===controller)searchAbort=null;
  updateSearchButton();
 }
}
const metricLabels={cape:'CAPE:',li:'Celšanās indekss (LI)',flh:'0 °C izotermas augstums:',shear:'Vēja bīde (10 m–6 km)'};
function placeholderMetrics(){
 const labels=Object.values(metricLabels);
 $('metrics').replaceChildren(...labels.map(label=>{const e=document.createElement('article');e.className='metric';const l=document.createElement('span');l.className='label';l.textContent=label;const b=document.createElement('b');b.textContent='—';const s=document.createElement('small');s.textContent='Gaida GFS datus';e.append(l,b,s);return e}));
}
function renderBreakdown(id,factors){
 const table=$(id);
 table.tBodies[0].replaceChildren(...factors.map(factor=>{
  const row=document.createElement('tr');
  const label=document.createElement('th');
  label.scope='row';
  label.textContent=factor.label;
  row.append(label);
  row.insertCell().textContent=factorValue(factor);
  row.insertCell().textContent=factor.points===null?`— / ${factor.max}`:`${factor.points} / ${factor.max}`;
  return row;
 }));
 table.hidden=factors.length===0;
}
function resetForecast(redraw=true){forecast=null;$('compareObservation').disabled=true;renderObservation();comparisonModels=null;compareSeq++;$('comparison').replaceChildren();$('score').textContent='—';$('category').textContent='Ielādē datus…';riskPanel.style.removeProperty('--forecast-risk-color');$('needle').hidden=true;$('resultTime').textContent='—';$('factorTime').textContent='—';if(gridMeta)gridMeta.textContent='—';placeholderMetrics();if(exportButton)exportButton.disabled=true;$('compare').disabled=true;$('liRaw').hidden=true;$('liAudit').textContent='—';$('forecastBreakdownNote').textContent='Gaida GFS datus.';renderBreakdown('forecastBreakdown',[]);updateCombined();if(redraw)drawChart()}
function selectHour(i){
 if(!forecast)return;selected=i;
 const r=forecast.rows[i];
 const time=stamp(r.time)+' · Latvijas laiks';
 $('resultTime').textContent='GFS · '+time;$('factorTime').textContent='Prognozes stunda: '+time;$('score').textContent=r.complete?r.score:'—';
 $('category').textContent=r.complete?riskLabel(r.score)+' risks':'Nepilnīgi dati';riskPanel.style.setProperty('--forecast-risk-color',r.complete?colors[riskLevel(r.score)]:'#b8c9d4');
 $('needle').hidden=!r.complete;$('needle').style.left=`${Math.min(99,(r.score??0)/FORECAST_MAX*100)}%`;
 const lead=forecast.run?` Prognozes termiņš: +${Math.round((r.time-Date.parse(forecast.run+'Z'))/3600000)} h.`:'';
 $('explain').textContent=(r.complete?'Četru GFS faktoru summa; pētnieciska punktu skala.':'Trūkst obligātu rādītāju — pilna punktu summa nav pieejama.')+lead;
 $('metrics').replaceChildren(...r.factors.map(f=>{
  const card=document.createElement('article');card.className='metric';
  const top=document.createElement('div');top.className='metricTop';const label=document.createElement('span');label.className='label';label.textContent=metricLabels[f.key]??f.label;
  const kind=document.createElement('span');kind.className='kind';kind.textContent='PROGNOZE';top.append(label,kind);
  const value=document.createElement('b');value.textContent=factorValue(f);
  const point=document.createElement('span');point.className='point'+(f.points?'':' no');point.textContent=f.points===null?'Trūkst datu':`${f.points?'+':''}${f.points} ${f.points===1?'punkts':'punkti'}`;
  const hint=document.createElement('small');hint.textContent=f.hint;
  const source=document.createElement('a');source.className='metricSource';source.href=f.key==='li'?'#sources':'https://open-meteo.com/en/docs/gfs-api';source.textContent=f.key==='li'?'NOAA GFS 0.25° · LI avots ↗':'NOAA GFS · Open‑Meteo ↗';if(f.key!=='li'){source.target='_blank';source.rel='noopener'}
  const toggle=document.createElement('button');
  toggle.type='button';toggle.className='metricToggle';toggle.dataset.metric=f.key;
  toggle.setAttribute('aria-label',`${f.label} grafiks`);toggle.setAttribute('aria-controls','factorChart');
  toggle.setAttribute('aria-pressed',String(activeMetric===f.key));
  card.append(toggle,top,value,point,hint,source);return card;
 }));
 $('forecastBreakdownNote').textContent=r.complete?`${stamp(r.time)} · ${r.score} / ${FORECAST_MAX} punkti`:`${stamp(r.time)} · Trūkst obligātu rādītāju pilnai summai.`;
 renderBreakdown('forecastBreakdown',r.factors);
 const li=r.factors.find(f=>f.key==='li');$('liAudit').textContent=`Izvēlētā vērtība: ${signed(li.v)} · derīgums ${new Date(r.time).toISOString()} · saņemts ${stamp(forecast.fetchedAt)} · ${coords(forecast)}.`;
 updateChartSelection('score');
 if(activeMetric&&!isRadarChart())updateChartSelection(activeMetric);
 renderObservation();
 if(comparisonModels)renderComparison();
}
function reserveValue(frame){
 if(frame.transparent)return 'Kartē nav redzamas atbalss';
 if(frame.dbz===null)return 'Vērtība nav nolasāma';
 return (frame.lowerBound?'≥ ':'≈ ')+display(frame.dbz,'dBZ');
}

function seriesRows(metric){
 if(metric==='dbz'){
  return (radarHistory?.frames??[]).map(frame=>({
   time:Date.parse(frame.observedAt),
   v:frame.status==='undetect'?0:frame.dbz,
   unit:'dBZ',digits:1,undetect:frame.status==='undetect',
   reserve:frame.status==='alternate'?reserveValue(frame):null,
  }));
 }
 return (forecast?.rows??[]).map(row=>{
  if(metric==='score')return {
   time:row.time,v:row.score,unit:'punkti',digits:0,level:row.complete?riskLevel(row.score):null,
  };
  const factor=row.factors.find(item=>item.key===metric);
  return {time:row.time,v:factor.v,unit:factor.unit,digits:factor.digits};
 });
}

function seriesValue(row,metric){
 if(row.reserve)return row.reserve;
 if(row.undetect)return '0 dBZ · zem noteikšanas sliekšņa';
 if(metric==='li')return signed(row.v);
 return display(row.v,row.unit,row.digits);
}

function chartField(metric,name){
 return $((metric==='score'?'score':'factor')+name);
}

function updateChartSelection(metric,rows=seriesRows(metric)){
 const index=metric==='dbz'?rows.findIndex(row=>row.time===radarSelection):selected;
 const row=rows[index];
 const current=metric==='score'&&!forecast?.run&&row?.time===Math.floor(Date.now()/3600000)*3600000;
 const name=current?'Aktuālā prognozes stunda':metric==='dbz'?'Radara kadrs':'Izvēlētā prognozes stunda';
 chartField(metric,'Badge').textContent=row?`${name} · ${stamp(row.time)}`:'Gaida datus';
 chartField(metric,'Value').textContent=row?seriesValue(row,metric):'';
 chartField(metric,'Bars').querySelectorAll('button').forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
}

function drawSeries(metric){
 const rows=seriesRows(metric),isRadar=metric==='dbz';
 const first=radarHistory?.frames[0];
 const source=first?.status==='alternate'?'RainViewer rezerves kartes':first?.provider==='kaia'?'Sürgavere (KAIA) novērojumi':'OPERA novērojumi';
 chartField(metric,'Help').textContent=isRadar
  ?`${source} pēdējā stundā. Klikšķini uz stabiņa, lai apskatītu kadra vērtību.`
  :'Klikšķini uz stabiņa, lai izvēlētos prognozes stundu. Laiki norādīti pēc Latvijas laika.';
 const bars=chartField(metric,'Bars');
 bars.classList.toggle('radarSeries',isRadar);
 chartField(metric,'Plot').hidden=!rows.length;
 const empty=chartField(metric,'Empty');
 empty.hidden=Boolean(rows.length);
 empty.textContent=isRadar
  ?radarHistory?'Pēdējā stundā neizdevās ielādēt radara kadrus šai vietai.':'Ielādē radara novērojumus…'
  :forecast?'Šim rādītājam nav prognozes datu.':'Gaida GFS prognozi.';
 const values=rows.map(row=>row.v).filter(Number.isFinite);
 const min=Math.min(0,...values),max=metric==='score'?FORECAST_MAX:Math.max(0,...values);
 const top=max===min?1:max;
 const y=value=>(top-value)/(top-min)*100;
 bars.style.setProperty('--chart-zero',y(0)+'%');
 if(metric!=='score'){
  chartField(metric,'Min').textContent=display(min,rows[0]?.unit,min%1?1:0);
  chartField(metric,'Max').textContent=display(top,rows[0]?.unit,top%1?1:0);
 }
 bars.replaceChildren(...rows.map((row,i)=>{
  const button=document.createElement('button');
  button.type='button';
  button.className='seriesBar';
  button.title=stamp(row.time)+' · '+seriesValue(row,metric);
  button.setAttribute('aria-label',button.title);
  if(row.level!==null&&row.level!==undefined)button.dataset.level=row.level;
  const fill=document.createElement('span');
  fill.className='seriesFill';
  fill.setAttribute('aria-hidden','true');
  if(Number.isFinite(row.v)){
   const valueY=y(row.v),baseline=y(0);
   fill.style.setProperty('--bar-top',Math.min(97,valueY,baseline)+'%');
   fill.style.setProperty('--bar-height',Math.abs(valueY-baseline)+'%');
  }else button.dataset.missing='';
  button.append(fill);
  button.onclick=()=>{
   if(isRadar){radarSelection=row.time;updateChartSelection(metric,rows);}
   else selectHour(i);
  };
  return button;
 }));
 chartField(metric,'Start').textContent=rows.length?stamp(rows[0].time):'—';
 chartField(metric,'End').textContent=rows.length?stamp(rows.at(-1).time):'—';
 updateChartSelection(metric,rows);
}

function drawChart(){
 drawSeries('score');
 if(activeMetric)drawSeries(activeMetric);
}

function toggleMetric(button){
 const key=button.dataset.metric;
 activeMetric=activeMetric===key?null:key;
 document.querySelectorAll('.metricToggle').forEach(toggle=>{
  toggle.setAttribute('aria-pressed',String(toggle.dataset.metric===activeMetric));
 });
 $('factorChart').hidden=!activeMetric;
 if(!activeMetric)return;
 $('factorTitle').textContent=button.closest('.metric').querySelector('.label').textContent;
 drawSeries(activeMetric);
 if(isRadarChart())loadRadarHistory();
}

async function loadRadarHistory(){
 if(historyRequest||(radarHistory&&Date.now()-radarHistory.loadedAt<4*60_000))return;
 const loc=location(),controller=new AbortController();
 historyRequest=controller;
 try{
  let frames=[];
  if(radar?.status!=='alternate'){
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(25_000)]);
   try{
    const {readRadarHistory}=await radarClient();
    frames=await readRadarHistory(loc.lat,loc.lon,signal);
   }catch(error){controller.signal.throwIfAborted();}
  }
  if(!frames.some(frame=>hasOperaValue(frame)&&isRecentFrame(frame))){
   const {rainViewerFrames}=await reserveClient();
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)]);
   const reserve=await rainViewerFrames(loc.lat,loc.lon,signal,{history:true});
   if(reserve.length)frames=reserve;
  }
  if(controller.signal.aborted)return;
  radarHistory={frames,loadedAt:Date.now()};
  if(!frames.some(frame=>Date.parse(frame.observedAt)===radarSelection)){
   radarSelection=Date.parse(frames.at(-1)?.observedAt);
  }
 }catch(error){
  if(controller.signal.aborted)return;
  radarHistory={frames:[],loadedAt:Date.now()};
 }finally{
  if(historyRequest===controller){
   historyRequest=null;
   if(isRadarChart())drawChart();
  }
 }
}
const archiveHelp=$('archiveStatus').textContent;
function setForecastMode(run){
 forecastIsArchive=Boolean(run);
 $('modeBadge').textContent=run?'GFS arhīva prognoze':'GFS prognoze';
 $('backToLive').hidden=!run;
 renderHailEstimate();
}
async function loadForecast(run=null,{fromArchive=false}={}){
 const loc=location(),seq=++forecastSeq;forecastAbort?.abort();const controller=new AbortController();forecastAbort=controller;const timer=setTimeout(()=>controller.abort(),45000);
 const previousTime=forecast?.run===run?forecast.rows[selected]?.time:null;
 const keepForecast=fromArchive&&forecast?.lat===loc.lat&&forecast?.lon===loc.lon;
 const loadingMessage=run?'Ielādē konkrēto GFS aprēķinu…':'Ielādē GFS prognozi…';
 forecastLoading=true;updateSearchButton();
 if(!keepForecast){setForecastMode(run);resetForecast()}
 renderResultPlace(loc);
 $('archiveLoad').disabled=true;
 $('backToLive').disabled=true;
 state('status',loadingMessage);
 state('archiveStatus',fromArchive?loadingMessage:archiveHelp);
 try{
  const url=forecastUrl({...loc,run}),raw=await jsonFetch(url,controller.signal);if(seq!==forecastSeq)return;
  const allRows=parseForecast(raw),start=run?Date.parse(run+'Z'):Math.floor(Date.now()/3600000)*3600000,rows=allRows.filter(r=>r.time>=start&&r.time<start+48*3600000);
  if(!rows.length)throw Error('Avots neatgrieza izvēlētajam laikam atbilstošus datus.');
  if(keepForecast){resetForecast(false);setForecastMode(run)}
  forecast={...loc,run,model:'gfs_global',raw,url,allRows,rows,fetchedAt:new Date().toISOString(),version:MODEL_VERSION};
  const index=rows.findIndex(row=>row.time===previousTime);
  selectHour(index<0?0:index);
  drawChart();
  const complete=rows.filter(r=>r.complete).length;state('status',`GFS · saņemts ${stamp(forecast.fetchedAt)}${run?' · inicializēts '+run.replace('T',' ')+' UTC':''} · ${complete}/${rows.length} stundas ar pilniem datiem${complete?'':' · Avotā trūkst vajadzīgo rādītāju.'}`,complete===rows.length?'ok':'warning');
  if(gridMeta)gridMeta.textContent=`GFS režģa punkts: ${coords({lat:raw.latitude,lon:raw.longitude})} · virsmas augstums ${display(raw.elevation,'m')} · aprēķini UTC, attēlojums Europe/Riga.`;
  const liUrl=new URL(url);liUrl.searchParams.set('hourly','lifted_index');$('liRaw').href=liUrl.href;$('liRaw').hidden=false;if(exportButton)exportButton.disabled=false;$('compare').disabled=false;
  if(fromArchive)state('archiveStatus',run?`Ielādēts GFS aprēķins no ${run.replace('T',' ')} UTC.`:'Ielādēta aktuālā GFS prognoze.');
 }catch(e){
  if(seq!==forecastSeq)return;
  const message=e.name==='AbortError'?'Datu avots neatbildēja laikā. Mēģini vēlreiz.':e.message;
  state('status',message,'error');
  if(fromArchive)state('archiveStatus',keepForecast?message+' Joprojām redzama iepriekš ielādētā prognoze.':message,'error');
  if(keepForecast)return;
  $('category').textContent='Prognoze nav pieejama';$('explain').textContent='Atjauno pieprasījumu vai izvēlies citu vietu vai laiku.';$('forecastBreakdownNote').textContent='GFS prognozes dati nav pieejami.';$('scoreEmpty').textContent='GFS prognoze nav pieejama.';if(activeMetric&&!isRadarChart())$('factorEmpty').textContent='GFS prognoze nav pieejama.'}
 finally{clearTimeout(timer);if(seq===forecastSeq){forecastLoading=false;updateSearchButton();$('archiveLoad').disabled=false;$('backToLive').disabled=false;updateCombined()}}
}
function renderResultPlace(loc){
 $('resultTitle').textContent=loc.name;
 showCountryFlag($('resultFlag'),loc.countryCode);
}
async function setPointCountry(selectedPlace){
 try {
  const code=await countryForPoint(selectedPlace.lat,selectedPlace.lon);
  if(place!==selectedPlace||!code)return;
  selectedPlace.countryCode=code;
  renderResultPlace(selectedPlace);
  mapModule?.updateMap(selectedPlace,false);
 } catch {
  // The neutral flag stays visible if country boundaries cannot be loaded.
 }
}
function updateCombined(){
 const result=combineRadar(radar,forecast);
 $('combined').textContent=result.score??'—';
 $('observedTime').textContent=stamp(radar?.status==='alternate'||radar?.provider==='kaia'?null:radar?.observedAt);
 $('matchedTime').textContent=stamp(result.forecastTime);
 $('combinedNote').textContent=result.score===null?result.reason:`${riskLabel(result.score)} risks`;
 $('radarBreakdownNote').textContent=result.score===null?`${result.reason} Summa līdz ${COMBINED_MAX} punktiem nav pieejama.`:`${result.row.score} GFS un ${result.extra} OPERA punkti · kopā ${result.score} / ${COMBINED_MAX}.`;
 const factors=result.row?[...result.row.factors,{
  label:radar.status==='undetect'?'OPERA · zem noteikšanas sliekšņa':'OPERA radara atstarojamība',
  v:radar.status==='undetect'?0:radar.dbz,unit:'dBZ',digits:radar.status==='undetect'?0:1,points:result.extra,max:RADAR_MAX,
 }]:[];
 renderBreakdown('radarBreakdown',factors);
}
function renderRadarPoints(points){
 const badge=$('radarPoint');
 badge.textContent=points===null?'— punkti':`${points?'+':''}${points} ${points===1?'punkts':'punkti'}`;
 badge.title=points===null?'Riska punkti nav pieejami':'Novērojuma laika radara punkti';
 badge.className='point'+(points?'':' no');
}
function renderRadar(){
 renderRadarPoints(null);
 $('radarTime').textContent='—';
 if(!radar){$('radarSource').textContent='EUMETNET OPERA';$('dbz').textContent=radarError?'Nav aktuāla kadra':'—';return}
 if(radar.status==='alternate'){
  $('radarSource').textContent='RainViewer · rezerve';
  $('dbz').textContent=reserveValue(radar);
  $('radarTime').textContent=stamp(radar.observedAt)+' · kartes laiks';
  $('radarFetched').textContent=stamp(radar.fetchedAt);
  $('radarAge').textContent=`${Math.max(0,Math.round((Date.now()-Date.parse(radar.observedAt))/60_000))} min · kartes vecums`;
  $('radarGrid').textContent='RainViewer · tīmekļa kartes pikselis';
  $('radarAccess').textContent=radar.access;
  const message='RainViewer rezerves attēls. Krāsu paletes vērtība ir aptuvena. Caurspīdīgs pikselis var nozīmēt arī pārklājuma trūkumu.';
  $('radarDetail').textContent=message;
  state('radarStatus',message,'warning');
  return;
 }
 const kaia=radar.provider==='kaia';
 $('radarSource').textContent=kaia?'Sürgavere · KAIA':radar.access?.startsWith('Tiešā')?'EUMETNET OPERA · ORD rezerve':'EUMETNET OPERA';
 const age=(Date.now()-Date.parse(radar.observedAt))/60000,fresh=Number.isFinite(age)&&age<=30&&age>=-5,valid=['ok','undetect'].includes(radar.status);
 $('radarAge').textContent=Number.isFinite(age)?`${Math.max(0,Math.round(age))} min`:'—';$('radarFetched').textContent=stamp(radar.fetchedAt);$('radarTime').textContent=radar.observedAt?stamp(radar.observedAt)+' · novērojums':'—';$('radarGrid').textContent=radar.resolution?`${Math.round(radar.resolution)} m · ${kaia?'Sürgavere':'OPERA'}`:'—';$('radarAccess').textContent=radar.access||'EUMETNET OPERA';
 const last=radar.lastMeasurement;
 $('dbz').textContent=last
  ?last.status==='undetect'?'0 dBZ':display(last.dbz,'dBZ',1)
  :radar.status==='ok'?display(radar.dbz,'dBZ',1):radar.status==='undetect'?'0 dBZ':radar.status==='outside'?'Ārpus pārklājuma':radar.status==='stale'?'Nav svaiga kadra':'Nav derīga pikseļa';
 renderRadarPoints(radarPoints(radar));
 if(radar.status==='stale'){
  if(last?.observedAt)$('radarTime').textContent=stamp(last.observedAt)+' · pēdējais derīgais novērojums';
  const message=last
   ?'Rādīts pēdējais nolasāmais mērījums ar tā sākotnējo laiku. Īstermiņa vērtējumam vajadzīgs svaigs kadrs.'
   :`Pēdējais publicētais ${kaia?'Sürgavere':'OPERA'} kadrs ir vecāks par 30 minūtēm. Gaida atjaunotus datus.`;
  $('radarDetail').textContent=message;
  state('radarStatus',message,'warning');
  return;
 }
 if(kaia&&valid){
  const message=radar.status==='undetect'?'Sürgavere radarā signāls zem noteikšanas sliekšņa. Kartītē to attēlo kā 0 dBZ.':'Skaitliska atstarojamība no Sürgavere radara DBZH faila.';
  $('radarDetail').textContent=message;
  state('radarStatus',message,fresh?'ok':'warning');
  return;
 }
 const descriptions={outside:'Izvēlētais punkts ir ārpus šī Eiropas OPERA kompozīta režģa. GFS prognoze pieejama globāli; radara vērtējuma šeit nav.',nodata:'Šī kadra pikselī nav derīgu datu. Tas nav secinājums par nokrišņu vai krusas neesamību.',undetect:'Signāls zem noteikšanas sliekšņa. Kartītē tas attēlots kā 0 dBZ; avota datos precīza skaitliska vērtība nav dota. Kritērijs >55 dBZ nav izpildīts.',ok:'Maksimālā atstarojamība izvēlētās vietas pikselī. Virs 55 dBZ: +2 punkti novērojuma laika vērtējumam.'};
 $('radarDetail').textContent=descriptions[radar.status]||'Nav nolasāma radara pikseļa.';
 state('radarStatus',!valid?descriptions[radar.status]:!fresh?'Radara kadrs ir novecojis — atjauno datus.':`Radara dati saņemti · ${radar.location.name} · ${Math.max(0,Math.round(age))} min vecs kadrs`,valid&&fresh?'ok':'warning');
}
function refreshRadarAge(){
 if(hailEstimate&&!isFreshMeshTime(hailEstimate.observedAt)){hailEstimate=null;renderHailEstimate();}
 if(radar){renderRadar();updateCombined()}
 if(!document.hidden&&!radarAbort&&Date.now()>=nextRadarRefresh)loadRadar();
}
setInterval(refreshRadarAge,60000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshRadarAge()});
async function loadRadar({refresh=false}={}){
 nextRadarRefresh=Date.now()+5*60_000;
 const loc=location(),seq=++radarSeq;radarAbort?.abort();const controller=new AbortController();radarAbort=controller;const timer=setTimeout(()=>controller.abort(),55000);radar=null;radarError=null;
 void loadHailEstimate(loc);
 for(const id of ['radarTime','radarFetched','radarAge','radarGrid','radarAccess'])$(id).textContent='—';$('radarDownload').hidden=true;$('radarSep').hidden=true;$('radarRefresh').disabled=true;state('radarStatus',`Ielādē radara novērojumu: ${loc.name}…`);renderRadar();updateCombined();
 try{
  let result;
  const operaSignal=AbortSignal.any([controller.signal,AbortSignal.timeout(25_000)]);
  try{
   const {readPublishedRadar}=await radarClient();
   result=await readPublishedRadar(loc.lat,loc.lon,operaSignal,{refresh});
  }catch(error){controller.signal.throwIfAborted();}
  if(!hasOperaValue(result)){
   try{
    const {rainViewerFrames}=await reserveClient();
    const [reserve]=await rainViewerFrames(loc.lat,loc.lon,controller.signal);
    if(reserve&&(!result||reserve.dbz!==null||(result.status==='stale'&&!result.lastMeasurement)))result=reserve;
   }catch(error){controller.signal.throwIfAborted();}
  }
  if(seq!==radarSeq)return;
  if(!result)throw Error('GitHub Pages, EUMETNET ORD un RainViewer neatgrieza derīgu kadru.');
  radar={...result,location:loc};renderRadar();if(radar.fileUrl){$('radarDownload').href=radar.fileUrl;$('radarDownload').hidden=false;$('radarSep').hidden=false}
 }catch(e){if(seq!==radarSeq)return;radarError=e.name==='AbortError'?'Radara avots neatbildēja laikā. Mēģini vēlreiz.':e.message;state('radarStatus',`Radara dati nav pieejami: ${radarError}`,'error');$('radarDetail').textContent='GFS prognoze darbojas neatkarīgi no radara avota.';renderRadar()}
 finally{clearTimeout(timer);if(seq===radarSeq){radarAbort=null;$('radarRefresh').disabled=false;updateCombined();if(isRadarChart())loadRadarHistory()}}
}
function renderComparison(){
 if(!forecast||!comparisonModels)return;const r=forecast.rows[selected],root=$('comparison');root.replaceChildren();const table=document.createElement('table'),head=document.createElement('thead');head.innerHTML='<tr><th>Modelis</th><th>CAPE</th><th>LI</th><th>0 °C izotermas augstums</th><th>Vēja bīde</th><th>Punkti</th></tr>';table.append(head);const body=document.createElement('tbody');
 for(const model of [{name:'GFS',rows:forecast.allRows},...comparisonModels]){const row=model.rows?.find(x=>x.time===r.time),tr=document.createElement('tr');for(const text of [model.name,...(row?row.factors.map(factorValue):['Nav datu','—','—','—']),row?.complete?`${row.score}/${FORECAST_MAX}`:'—']){const td=document.createElement('td');td.textContent=text;tr.append(td)}body.append(tr);if(model.error){const e=document.createElement('p');e.className='small warning';e.textContent=model.name+': '+model.error;root.append(e)}}table.append(body);root.prepend(table);
}
async function compare(){
 if(!forecast)return;const seq=++compareSeq,base=forecast;$('compare').disabled=true;$('comparison').textContent='Ielādē ICON‑EU un ECMWF IFS…';
 const result=await Promise.all([{name:'ICON‑EU',id:'icon_eu'},{name:'ECMWF IFS 0.25°',id:'ecmwf_ifs025'}].map(async m=>{try{const url=forecastUrl({lat:base.lat,lon:base.lon,run:base.run,model:m.id}),raw=await jsonFetch(url,AbortSignal.timeout(45000)),rows=parseForecast(raw);return {...m,rows,raw,url,fetchedAt:new Date().toISOString(),error:rows.every(r=>r.factors.every(f=>f.v===null))?'Šajā vietā vai laikā modelis nesniedz datus.':null}}catch(e){return {...m,error:e.name==='TimeoutError'?'Avots neatbildēja laikā.':e.message}}}));
 if(seq!==compareSeq||forecast!==base)return;comparisonModels=result;renderComparison();$('compare').disabled=false;
}
async function loadCaseForecast(){
 const button=$('loadCase');
 button.disabled=true;
 state('caseForecast','Ielādē 11.06.2026. GFS aprēķinu…');
 try{
  const url=forecastUrl({lat:41.02,lon:-89.13,run:'2026-06-11T12:00:00'});
  const raw=await jsonFetch(url,AbortSignal.timeout(45000));
  const matchTime=Date.parse('2026-06-11T22:00:00Z');
  const row=parseForecast(raw).find(hour=>hour.time===matchTime);
  if(!row?.complete){
   state('caseForecast','Plkst. 22.00 UTC trūkst GFS rādītāju pilnai punktu summai.','warning');
   return;
  }
  state('caseForecast',`${row.score} / ${FORECAST_MAX} punkti · ${riskLabel(row.score).toLocaleLowerCase('lv')} risks.`,'ok');
 }catch(e){
  state('caseForecast','GFS arhīvs pašlaik nav pieejams. Mēģini vēlreiz pēc brīža.','warning');
 }finally{
  button.disabled=false;
 }
}
function download(){
 if(!forecast)return;const data={modelVersion:MODEL_VERSION,createdAt:new Date().toISOString(),location:{name:forecast.name,latitude:forecast.lat,longitude:forecast.lon},forecast:{model:forecast.model,initializationTime:forecast.run?forecast.run+'Z':null,retrievedAt:forecast.fetchedAt,url:forecast.url,raw:forecast.raw,calculated:forecast.allRows},radar,comparison:comparisonModels,method:{thresholds:{cape_gt:1000,li_lte:-4,freezingLevel_lte:3000,shear_gt:10,radar_dbz_gt:55},weights:[...Object.values(FORECAST_WEIGHTS),RADAR_MAX],maxPoints:{forecast:FORECAST_MAX,withRadar:COMBINED_MAX},shear:'10m to interpolated 6000m AGL, u/v at 600/500/400hPa; model grid elevation',radarMaximumAgeMinutes:30,radarMaximumTimeDifferenceMinutes:30,radarUndetectDisplay:'0 dBZ; display convention only, original dbz remains null',missing:'null; undetect is not numeric zero; no total if required forecast fields are missing',categories:{'0-2':'very low','3-4':'low','5-6':'moderate-high','7-9':'very high'}}};
 const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='krusas-dati-'+new Date().toISOString().replaceAll(':','-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function readLocal(key,fallback){
 try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}
}
function writeLocal(key,value){
 try{localStorage.setItem(key,JSON.stringify(value));}catch{/* Keep the current session usable. */}
}
const savedFavorites=readLocal('hail.favorites',[]);
const favorites=Array.isArray(savedFavorites)?savedFavorites.filter(item=>item&&validLocation(item)&&typeof item.name==='string'):[];
const samePlace=(left,right)=>left.lat===right.lat&&left.lon===right.lon;
function renderFavorites(){
 const group=$('quickPlaces'),save=$('saveFavorite');
 for(const button of group.querySelectorAll('button[data-place]:not([data-favorite])')){
  button.setAttribute('aria-pressed',String(button.dataset.place===`${place.lat},${place.lon}`&&button.dataset.name===place.name));
 }
 group.querySelectorAll('[data-favorite]').forEach(button=>button.remove());
 for(const item of favorites){
  const button=document.createElement('button');
  button.type='button';button.dataset.favorite='';button.dataset.place=`${item.lat},${item.lon}`;button.dataset.name=item.name;
  if(item.countryCode)button.dataset.country=item.countryCode;
  button.textContent=`★ ${item.name}`;
  button.setAttribute('aria-pressed',String(samePlace(item,place)&&item.name===place.name));
  group.insertBefore(button,save);
 }
 const saved=favorites.some(item=>samePlace(item,place));
 save.setAttribute('aria-pressed',String(saved));
 save.textContent=saved?'★ Rediģēt favorītu':'☆ Saglabāt vietu';
}
function renderObservation(){
 const row=forecast?.rows[selected];
 $('compareObservation').disabled=!row?.complete;
 const matches=row&&observation&&samePlace(observation,place)&&observation.time===row.time;
 const result=$('observationResult');
 if(!matches){
  result.textContent='';
  return;
 }
 const diameter=display(observation.diameter,'cm',2);
 result.textContent=`${place.name} · ${stamp(row.time)} · novērots ${diameter} · GFS ${row.complete?`${row.score} / ${FORECAST_MAX} punkti`:'punkti nav pieejami'}.`;
}

$('searchForm').onsubmit=searchPlaces;
$('placeSearch').addEventListener('input',updateSearchButton);
$('placeSearch').title='Ieraksti jaunu nosaukumu, lai izvēlētos citu vietu.';$('placeSearch').addEventListener('keydown',e=>{if(e.key==='Escape')$('searchResults').hidden=true});
$('quickPlaces').addEventListener('click',event=>{
 const button=event.target.closest('button[data-place]');
 if(!button)return;
 const [lat,lon]=button.dataset.place.split(',').map(Number);
 choosePlace({lat,lon,name:button.dataset.name,countryCode:button.dataset.country});
});
$('coordinateForm').onsubmit=e=>{e.preventDefault();choosePlace({lat:Number($('lat').value),lon:Number($('lon').value),name:'Izvēlētās koordinātas'})};
$('recenter').onclick=()=>mapModule?.updateMap(place,true);$('radarRefresh').onclick=()=>loadRadar({refresh:true});$('compare').onclick=compare;if(exportButton)exportButton.onclick=download;
$('archiveForm').onsubmit=e=>{e.preventDefault();const run=$('runDate').value+'T'+$('runHour').value+':00';if(Date.parse(run+'Z')>Date.now()){state('archiveStatus','Izvēlētais inicializācijas laiks vēl nav pienācis.','error');return}loadForecast(run,{fromArchive:true})};
$('forecastMax').textContent=`/ ${FORECAST_MAX}`;
$('combinedMax').textContent=`/ ${COMBINED_MAX}`;
$('loadCase').onclick=loadCaseForecast;
$('factorsHeading').closest('section').addEventListener('click',event=>{
 const button=event.target.closest('.metricToggle');
 if(button)toggleMetric(button);
});
$('observationForm').onsubmit=event=>{
 event.preventDefault();
 const row=forecast?.rows[selected],diameter=$('observationSize').valueAsNumber;
 if(!row?.complete||!Number.isFinite(diameter)||diameter<=0)return;
 observation={lat:place.lat,lon:place.lon,time:row.time,diameter};
 renderObservation();
};
const scoreTicks=$('scoreTicks');
for(let points=FORECAST_MAX;points>=0;points--){
 const tick=document.createElement('span');
 tick.textContent=points;
 scoreTicks.append(tick);
}
$('scoreBars').style.setProperty('--score-step',`${100/FORECAST_MAX}%`);
document.querySelector('a[href="#methodology"]').addEventListener('click',()=>{
 $('methodology').querySelector('details').open=true;
});
for(const [id,panel] of [['sources','sourcesDetails'],['archive','archiveDetails']]){
 document.querySelectorAll(`a[href="#${id}"]`).forEach(link=>link.addEventListener('click',()=>{$(panel).open=true;}));
 if(window.location.hash===`#${id}`)$(panel).open=true;
}
const favoriteDialog=$('favoriteDialog');
let favoritePlace=null;
$('saveFavorite').onclick=()=>{
 favoritePlace=location();
 const saved=favorites.find(item=>samePlace(item,favoritePlace));
 $('favoriteTitle').textContent=saved?'Rediģēt favorītu':'Saglabāt favorītu';
 $('favoriteName').value=(saved?.name??favoritePlace.name).slice(0,60);
 $('favoriteName').setCustomValidity('');
 $('removeFavorite').hidden=!saved;
 favoriteDialog.showModal();
 $('favoriteName').select();
};
$('favoriteName').oninput=()=>$('favoriteName').setCustomValidity('');
$('cancelFavorite').onclick=()=>favoriteDialog.close();
function storeFavorites(){
 writeLocal('hail.favorites',favorites);
 favoriteDialog.close();
 renderFavorites();
}
$('favoriteForm').onsubmit=event=>{
 event.preventDefault();
 const input=$('favoriteName'),name=input.value.trim();
 if(!name){
  input.setCustomValidity('Ievadi favorīta nosaukumu.');
  input.reportValidity();
  return;
 }
 const item={...favoritePlace,name};
 const index=favorites.findIndex(saved=>samePlace(saved,item));
 if(index<0)favorites.push(item);
 else favorites[index]=item;
 storeFavorites();
};
$('removeFavorite').onclick=()=>{
 const index=favorites.findIndex(saved=>samePlace(saved,favoritePlace));
 if(index>=0)favorites.splice(index,1);
 storeFavorites();
};
$('backToLive').onclick=()=>loadForecast(null,{fromArchive:true});$('runDate').max=new Date().toISOString().slice(0,10);$('runDate').value=new Date(Date.now()-86400000).toISOString().slice(0,10);
import('./map.mjs?v=map-flags-1').then(m=>{mapModule=m;m.initializeMap(place,choosePlace)}).catch(()=>{$('map').textContent='Karti nevar ielādēt. Izmanto vietas meklēšanu vai koordinātas.'});
choosePlace(place,false,false);

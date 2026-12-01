import {flagCodes,flagColumns,flagRows} from './vendor/countries/flag-indices.mjs';

const regions = new Intl.DisplayNames(['lv'],{type:'region'});
const flagIndex = new Map(flagCodes.map((code,index)=>[code,index]));
let bordersRequest;

export function showCountryFlag(element, code) {
  const index = flagIndex.get(code);
  element.dataset.country = index===undefined?'':code;
  element.setAttribute('aria-label', index===undefined?'Punkts kartē':regions.of(code));
  if (index===undefined) {
    element.style.removeProperty('--flag-position');
    return;
  }
  const x = (index%flagColumns)/(flagColumns-1)*100;
  const y = Math.floor(index/flagColumns)/(flagRows-1)*100;
  element.style.setProperty('--flag-position', `${x}% ${y}%`);
}

function ringContains(ring, x, y) {
  let inside = false;
  for (let i=0, j=ring.length-2; i<ring.length; j=i,i+=2) {
    const yi=ring[i+1], yj=ring[j+1];
    if ((yi>y)!==(yj>y) && x<(ring[j]-ring[i])*(y-yi)/(yj-yi)+ring[i]) inside=!inside;
  }
  return inside;
}

export function countryAtCoordinates(countries, lat, lon) {
  const x=(lon===180?-180:lon)*1000, y=lat*1000;
  for (const [code,bounds,[outline,...holes]] of countries) {
    const [west,south,east,north]=bounds;
    if (x>=west && x<=east && y>=south && y<=north &&
        ringContains(outline,x,y) && !holes.some(ring=>ringContains(ring,x,y))) return code;
  }
  return null;
}

export async function countryForPoint(lat, lon) {
  // Natural Earth 1:50m country boundaries. Coordinates stay in the browser.
  bordersRequest ??= fetch(new URL('./vendor/countries/borders.json.gz',import.meta.url), {signal:AbortSignal.timeout(12_000)})
    .then(response => {
      if (!response.ok || !response.body) throw Error('Country boundaries unavailable');
      const body=response.body.pipeThrough(new DecompressionStream('gzip'));
      return new Response(body).json();
    }).catch(error=>{bordersRequest=null;throw error;});
  return countryAtCoordinates(await bordersRequest,lat,lon);
}

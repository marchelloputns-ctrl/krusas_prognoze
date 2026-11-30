const DEG = Math.PI / 180;
const RADIUS = 6_371_000;
const EFFECTIVE_RADIUS = RADIUS * 4 / 3;
const MAX_AGE = 30 * 60_000;
// Conservative limits for this single-radar experimental product.
const MAX_RANGE = 120_000;
const MAX_GAP = 2_500;
const MISSING = -32768;
const UNDETECT = -32767;
const levels = [1000,975,950,925,900,850,800,750,700,650,600,550,500,450,400,350,300];
const clip = (value, min, max) => Math.min(max, Math.max(min, value));
const energy = dbz => 5e-6 * 10**(0.084 * dbz) * clip((dbz - 40) / 10, 0, 1);

export function isFreshMeshTime(value, now=Date.now()) {
  const age = now - Date.parse(value);
  return age >= -5 * 60_000 && age <= MAX_AGE;
}

function radarPosition(volume, lat, lon) {
  const a = volume.lat * DEG, b = lat * DEG;
  const longitude = (lon - volume.lon) * DEG;
  const half = Math.sin((b-a)/2)**2 + Math.cos(a)*Math.cos(b)*Math.sin(longitude/2)**2;
  const distance = 2 * RADIUS * Math.asin(Math.sqrt(clip(half, 0, 1)));
  const bearing = Math.atan2(Math.sin(longitude)*Math.cos(b),
    Math.cos(a)*Math.sin(b)-Math.sin(a)*Math.cos(b)*Math.cos(longitude)) / DEG;
  return {distance, bearing:(bearing + 360) % 360};
}

function gatesAtPoint(volume, distance, bearing) {
  const angle = distance / EFFECTIVE_RADIUS;
  const origin = EFFECTIVE_RADIUS + volume.altitude;
  return volume.sweeps.flatMap(sweep => {
    const elevation = sweep.elevation * DEG;
    const slant = origin * Math.sin(angle) / Math.cos(elevation + angle);
    const gate = Math.floor((slant - sweep.start) / sweep.step);
    if (gate < 0 || gate >= sweep.bins) return [];
    const ray = sweep.startAzimuths.findIndex((start, index) => {
      const span = (sweep.stopAzimuths[index] - start + 360) % 360;
      return span > 0 && span <= 3 && (bearing - start + 360) % 360 <= span;
    });
    if (ray < 0) return [];
    const height = Math.hypot(origin + slant * Math.sin(elevation), slant * Math.cos(elevation)) - EFFECTIVE_RADIUS;
    const byte = sweep.offset + 2 * (ray * sweep.bins + gate);
    return Number.isFinite(height) && Number.isSafeInteger(byte) && byte >= 0 ? [{height,byte}] : [];
  }).sort((a,b) => a.height-b.height);
}

// Witt et al. (1998), eqs. (1)–(4) and (6).
// The 0–1 weighted energy is integrated with height in metres; output is cm.
export function meshDiameter(gates, freezing, cold) {
  if (!Number.isFinite(freezing) || !Number.isFinite(cold) || cold <= freezing) return null;
  const bottom = gates.findLastIndex(gate => gate.height <= freezing);
  const lastEcho = gates.findLastIndex(gate => gate.dbz >= 40 && gate.height > freezing);
  if (bottom < 0 || lastEcho <= bottom || lastEcho === gates.length-1) return null;
  const top = gates.findIndex((gate, index) => index > lastEcho && gate.height >= cold);
  if (top < 0 || top - bottom < 3 || !(gates[top].dbz < 40)) return null;
  const weight = height => clip((height-freezing)/(cold-freezing), 0, 1);
  let integral = 0;
  for (let index = bottom; index < top; index++) {
    const lower = gates[index], upper = gates[index+1];
    const span = upper.height-lower.height;
    if (span <= 0 || span > MAX_GAP || !Number.isFinite(lower.dbz) || !Number.isFinite(upper.dbz)) return null;
    const lowerEnergy = energy(lower.dbz), upperEnergy = energy(upper.dbz);
    const weighted = height => weight(height) * (lowerEnergy + (upperEnergy-lowerEnergy)*(height-lower.height)/span);
    const bounds = [Math.max(freezing, lower.height)];
    if (lower.height < cold && cold < upper.height) bounds.push(cold);
    bounds.push(upper.height);
    for (let i=1; i<bounds.length; i++) {
      const a = bounds[i-1], b = bounds[i];
      // The product of the linear energy and height weights is quadratic per interval.
      integral += (b-a) * (weighted(a) + 4*weighted((a+b)/2) + weighted(b)) / 6;
    }
  }
  return integral > 0 ? 0.254 * Math.sqrt(0.1 * integral) : null;
}

async function temperatureHeights(lat, lon, observedAt, signal) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  const fields = ['freezing_level_height', ...levels.flatMap(level => [
    `temperature_${level}hPa`, `geopotential_height_${level}hPa`,
  ])];
  url.search = new URLSearchParams({
    latitude:lat, longitude:lon, models:'gfs_global', hourly:fields.join(','),
    timeformat:'unixtime', timezone:'UTC', past_hours:'2', forecast_hours:'2',
  });
  const reply = await fetch(url, {signal});
  if (!reply.ok) return null;
  const {hourly} = await reply.json();
  if (!hourly?.time?.length) return null;
  const instant = Date.parse(observedAt)/1000;
  const nearest = hourly.time.reduce((best,value,index) =>
    Math.abs(value-instant) < Math.abs(hourly.time[best]-instant) ? index : best, 0);
  if (Math.abs(hourly.time[nearest]-instant) > 1800) return null;
  const freezing = hourly.freezing_level_height?.[nearest];
  if (!Number.isFinite(freezing) || freezing <= 0) return null;
  const profile = levels.map(level => ({
    temp:hourly[`temperature_${level}hPa`]?.[nearest],
    height:hourly[`geopotential_height_${level}hPa`]?.[nearest],
  })).filter(point => Number.isFinite(point.temp) && Number.isFinite(point.height) && point.height >= freezing);
  for (let index=1; index<profile.length; index++) {
    const a=profile[index-1], b=profile[index];
    if (a.temp > -20 && b.temp <= -20 && b.height > a.height) {
      return {freezing,cold:a.height+(b.height-a.height)*(-20-a.temp)/(b.temp-a.temp)};
    }
  }
  return null;
}

export async function estimateHail(lat,lon,signal) {
  const base = new URL('./radar/', import.meta.url);
  // Discard distant points before downloading the angular metadata or the volume.
  if (radarPosition({lat:58.48231,lon:25.51866},lat,lon).distance > MAX_RANGE) return null;
  const reply = await fetch(new URL('mesh.json',base),{cache:'no-cache',signal});
  if (!reply.ok) return null;
  const volume = await reply.json();
  if (!isFreshMeshTime(volume.observedAt) || !/^sur-\d{8}T\d{6}\.bin$/.test(volume.asset)
    || !Array.isArray(volume.sweeps)) return null;
  const {distance,bearing} = radarPosition(volume,lat,lon);
  if (distance > MAX_RANGE) return null;
  const gates = gatesAtPoint(volume,distance,bearing);
  if (gates.length < 4) return null;
  const data = await fetch(new URL(volume.asset,base),{signal});
  if (!data.ok) return null;
  const bytes = new DataView(await data.arrayBuffer());
  const profile = gates.map(gate => {
    const raw = gate.byte+2 <= bytes.byteLength ? bytes.getInt16(gate.byte,true) : MISSING;
    return {height:gate.height,dbz:raw===MISSING?null:raw===UNDETECT?0:raw/100};
  });
  if (!profile.some(gate => gate.dbz >= 40)) return null;
  const heights = await temperatureHeights(lat,lon,volume.observedAt,signal);
  if (!heights) return null;
  const cm = meshDiameter(profile,heights.freezing,heights.cold);
  return cm===null ? null : {cm,observedAt:volume.observedAt,station:volume.station};
}

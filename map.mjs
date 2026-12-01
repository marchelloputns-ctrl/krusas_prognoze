import * as L from './vendor/leaflet/leaflet.js';
import {showCountryFlag} from './country.mjs';
let map,marker,markerFlag;
export function initializeMap(place,onSelect){
 document.getElementById('map').replaceChildren();
 map=L.map('map',{scrollWheelZoom:true,worldCopyJump:true,minZoom:2,maxZoom:17}).setView([place.lat,place.lon],9);
 const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> dalībnieki',updateWhenIdle:true,keepBuffer:1}).addTo(map);
 tiles.on('tileerror',()=>{document.getElementById('mapHelp').textContent='Kartes pamatne nav sasniedzama. Vietu vari izvēlēties ar meklēšanu vai koordinātām.'});
 const pin=document.createElement('span');
 pin.className='pinBody';
 markerFlag=document.createElement('span');
 markerFlag.className='countryFlag pinFlag';
 markerFlag.setAttribute('aria-hidden','true');
 showCountryFlag(markerFlag,place.countryCode);
 const icon=L.divIcon({className:'mapPin',html:pin,iconSize:[30,38],iconAnchor:[15,31]});
 marker=L.marker([place.lat,place.lon],{draggable:true,icon,title:'Izvēlētā vieta — pārvieto piespraudi',alt:'Izvēlētās vietas piespraude'}).addTo(map);
 marker.getElement().append(markerFlag);
 const pick=latlng=>{const wrapped=latlng.wrap();onSelect({lat:Number(wrapped.lat.toFixed(4)),lon:Number(wrapped.lng.toFixed(4)),name:'Punkts kartē'},false)};
 map.on('click',event=>pick(event.latlng));marker.on('dragend',()=>pick(marker.getLatLng()));
 new ResizeObserver(()=>map.invalidateSize()).observe(document.getElementById('map'));
}
export function updateMap(place,recenter=true){if(!map)return;marker.setLatLng([place.lat,place.lon]);showCountryFlag(markerFlag,place.countryCode);if(recenter)map.setView([Math.max(-85,Math.min(85,place.lat)),place.lon],Math.max(7,map.getZoom()),{animate:false});}

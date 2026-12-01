// The submitted hailstone illustration, resized by MESH and colored for the dashboard.
const outline = [[-.67,-.88],[.31,-.94],[.9,-.56],[1,.05],[.97,.38],[.31,.95],[-.67,.85],[-.99,.22],[-.86,-.3]];
const facets = [
  [[-.55,-.85],[-.2,-.75],[.14,-.6]], [[.31,-.94],[.14,-.6],[.21,-.26]],
  [[.21,-.26],[.6,-.12],[.9,-.56]], [[.21,-.26],[-.05,-.05],[-.33,.24],[-.45,.76]],
  [[-.99,.22],[-.62,.12],[-.33,.24]], [[.6,-.12],[.66,.3],[.36,.76]],
];

export function drawHailstone(canvas, diameter) {
  const size=160, center=size/2, boundary=68;
  const density=Math.min(window.devicePixelRatio || 1, 3);
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  canvas.width=canvas.height=Math.round(size*density);
  ctx.setTransform(density,0,0,density,0,0);
  ctx.lineWidth=1;
  ctx.strokeStyle='#8de0dc42';
  for (const fraction of [.25,.5,.75,1]) {
    ctx.beginPath();
    ctx.arc(center,center,boundary*fraction,0,2*Math.PI);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(center-boundary,center); ctx.lineTo(center+boundary,center);
  ctx.moveTo(center,center-boundary); ctx.lineTo(center,center+boundary);
  ctx.stroke();

  const hasEstimate=diameter>0;
  let scale=18;
  if (hasEstimate) {
    const radius=boundary*(.27+.66*Math.min(diameter/12,1));
    scale=radius*.74;
    const halo=ctx.createRadialGradient(center-radius*.3,center-radius*.4,0,center,center,radius);
    halo.addColorStop(0,'#8de0dc50');
    halo.addColorStop(1,'#69d8ab16');
    ctx.beginPath();
    ctx.arc(center,center,radius,0,2*Math.PI);
    ctx.fillStyle=halo;
    ctx.fill();
    ctx.strokeStyle='#69d8ab99';
    ctx.stroke();
  }

  const trace=points=>points.forEach(([x,y],i)=>{
    const point=[center+x*scale,center+y*scale];
    if (i===0) ctx.moveTo(...point);
    else ctx.lineTo(...point);
  });
  ctx.beginPath();
  trace(outline);
  ctx.closePath();
  if (hasEstimate) {
    const ice=ctx.createLinearGradient(center-scale,center-scale,center+scale,center+scale);
    ice.addColorStop(0,'#68bab6');
    ice.addColorStop(1,'#152c49');
    ctx.fillStyle=ice;
    ctx.fill();
  }
  ctx.strokeStyle=hasEstimate?'#d9f6f3':'#f1f5fa';
  ctx.lineWidth=1.5;
  ctx.lineCap=ctx.lineJoin='round';
  ctx.stroke();
  ctx.lineWidth=1;
  for (const facet of facets) {
    ctx.beginPath();
    trace(facet);
    ctx.stroke();
  }
}

// Sample cross-sections just proximal to the bracelet. Compare against the
// actual local forearm, not a fixed skin palette or the rendered watch.
const W = 96, H = 5, SPAN = 3.2;
const median = a => [...a].sort((a,b) => a-b)[a.length >> 1];
export function measureRearEdges(rgba) {
  if (rgba?.length !== W*H*4) return null;
  const left=[], right=[];
  for (let row=0; row<H; row++) {
    const color=(x,k)=>rgba[4*(row*W+x)+k];
    const ref=[0,1,2].map(k=>median([40,44,48,52,56].map(x=>color(x,k))));
    const dist=x=>Math.hypot(...ref.map((v,k)=>color(x,k)-v));
    const noise=median([38,42,46,50,54,58].map(dist));
    const edge=sign=>{
      for(let d=8; d<=42; d++) {
        const x=48+d*sign;
        const contrast=Math.hypot(...ref.map((_,k)=>color(x+sign,k)-color(x-2*sign,k)));
        if(contrast>22 && Math.min(...[0,1,2,3].map(i=>dist(x+i*sign)))>Math.max(34,noise*2.7) &&
          dist(x+2*sign)>dist(x-2*sign)+15) return x;
      }
      return null;
    };
    const l=edge(-1), r=edge(1);
    if(l!==null && r!==null){left.push(l);right.push(r);}
  }
  if(left.length<4) return null;
  const l=median(left),r=median(right);
  if(left.filter((x,i)=>Math.abs(x-l)<=4 && Math.abs(right[i]-r)<=4).length<4) return null;
  const ratio=(r-l)*SPAN/W, shift=((r+l)/2-48)*SPAN/W;
  return ratio>=.76 && ratio<=2.15 && Math.abs(shift)<=.38 ? {ratio,shift} : null;
}

export function createRearWristFit() {
  let ctx, last=-Infinity, good=-Infinity, ratio=1, shift=0, owner;
  function reset(){last=good=-Infinity;ratio=1;shift=0;owner=undefined;}
  function fit(pose,source,view,hand,now) {
    if(!pose || !source) return pose;
    if(owner!==hand || now-last>650) { reset(); owner=hand; }
    const w=source.videoWidth||source.width,h=source.videoHeight||source.height;
    if(!(w>0 && h>0)) return pose;
    const {crop,planeW,planeH,depthRatio}=view;
    const sx=w*crop.x/planeW,sy=h*crop.y/planeH;
    let ax=pose.basis.y[0]*sx,ay=-pose.basis.y[1]*sy;
    const len=Math.hypot(ax,ay);
    if(len<1e-6)return pose;
    ax/=len;ay/=len;
    const nx=-ay,ny=ax;
    const projection=b=>nx*b[0]*sx-ny*b[1]*sy;
    const width=pose.unitsPerMm*pose.wristMm*Math.hypot(projection(pose.basis.x),depthRatio*projection(pose.basis.z));
    if(!(width>=9))return pose;
    if(now-last>=180) {
      last=now;
      // Entire strip must be in the source; transparent borders are not skin edges.
      const x=w/2+pose.position[0]*sx,y=h/2-pose.position[1]*sy;
      const valid=[-.5,.5].every(n=>[-.27,-.015].every(a=>{
        const xx=x+width*(n*SPAN*nx+a*ax), yy=y+width*(n*SPAN*ny+a*ay);
        return xx>=0&&xx<w&&yy>=0&&yy<h;
      }));
      if(valid) {
        try {
          if(!ctx){const c=document.createElement("canvas");c.width=W;c.height=H;
            ctx=c.getContext("2d",{willReadFrequently:true});}
          const u=W/(SPAN*width), v=H/(.25*width);
          ctx.setTransform(u*nx,v*ax,u*ny,v*ay,W/2-u*(nx*x+ny*y),H*1.07-v*(ax*x+ay*y));
          ctx.drawImage(source,0,0);
          const m=measureRearEdges(ctx.getImageData(0,0,W,H).data);
          if(m){const alpha=now-good>450?1:.55;
            ratio+=(m.ratio-ratio)*alpha;shift+=(m.shift-shift)*alpha;good=now;}
        } catch { /* Unavailable camera pixels: keep the original fit. */ }
      }
    }
    const weight=Math.max(0,Math.min(1,(650-(now-good))/300));
    if(!weight)return pose;
    const offset=shift*weight*width;
    return {...pose, unitsPerMm:pose.unitsPerMm*(1+(ratio-1)*weight),
      position:[pose.position[0]+nx*offset/sx,pose.position[1]-ny*offset/sy,pose.position[2]]};
  }
  return {fit,reset};
}

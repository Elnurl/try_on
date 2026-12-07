import test from "node:test";
import assert from "node:assert/strict";
import { createRearWristFit, measureRearEdges } from "../app/static/watch-vto/rear-wrist-fit.js";

function strip(left=25,right=72) {
  const data=new Uint8ClampedArray(96*5*4);
  for(let y=0;y<5;y++)for(let x=0;x<96;x++){
    const inside=x>=left && x<=right;
    data.set(inside?[147,96,60,255]:[183,195,205,255],(y*96+x)*4);
  }
  return data;
}
test("requires consistent observed edges on BOTH sides, not an absolute skin color",()=>{
  assert.ok(measureRearEdges(strip()).ratio>1.5);
  assert.equal(measureRearEdges(strip(0,72)),null);
  assert.equal(measureRearEdges(strip(0,95)),null);
  const data=strip();data.fill(0,96*3*4);
  assert.equal(measureRearEdges(data),null);
});
test("rear camera correction uses source orientation/crop, throttles reads and expires without evidence",()=>{
  const prev=globalThis.document; let reads=0,data=strip(),matrix;
  const ctx={setTransform(...v){matrix=v;},drawImage(){},getImageData(){reads++;return {data};}};
  globalThis.document={createElement(){return {getContext:()=>ctx};}};
  try{
    const pose={position:[0,0,0],unitsPerMm:1,wristMm:50,basis:{x:[1,0,0],y:[0,1,0],z:[0,0,1]}};
    const fit=createRearWristFit(), frame={width:320,height:240};
    const view={crop:{x:.5,y:1},planeW:160,planeH:240,depthRatio:.65};
    const run=(time,hand="Left")=>fit.fit(pose,frame,view,hand,time);
    const corrected=run(0);
    assert.ok(corrected.unitsPerMm>1.5);
    assert.equal(corrected.basis,pose.basis);
    assert.equal(pose.unitsPerMm,1);
    // At sensor center, x in the sampling canvas is precisely the strip midpoint.
    assert.ok(Math.abs(matrix[0]*160+matrix[2]*120+matrix[4]-48)<1e-8);
    run(60);assert.equal(reads,1);
    data=strip(0,95);
    assert.equal(run(200,"Right"),pose,"a new hand cannot inherit the last width");
    data=strip();run(400);data=strip(0,95);
    run(650);assert.equal(run(1100),pose);
    fit.reset();assert.equal(run(1200),pose);
  }finally{if(prev)globalThis.document=prev;else delete globalThis.document;}
});

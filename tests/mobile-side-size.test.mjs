import test from "node:test";
import assert from "node:assert/strict";
import { createSideSize, palmProjection } from "../app/static/watch-vto/mobile-v32/side-size.js";

const face = { span: 80, breadth: .8, face: .98 };
const side = { span: 80, breadth: .13, face: .12 };
function calibrated() {
  const fit = createSideSize();
  for (const t of [0, 100, 200]) fit.observe(100, face, t);
  return fit;
}

test("turning sideways cannot collapse a calibrated watch; top views and good side sizes are unchanged", () => {
  const fit = calibrated();
  assert.equal(fit.size(38, side, 300), 94);
  assert.equal(fit.size(105, side, 300), 105);
  assert.equal(fit.size(70, face, 300), 70);
  assert.equal(fit.size(38, { ...side, span: 60 }, 300), 70.5, "a real distance change can still shrink the watch");
  assert.equal(fit.size(38, null, 300), 38);
});

test("bad side measurements do not relearn the reference; gaps and other hands cannot reuse it", () => {
  const fit = calibrated();
  for (let t = 300; t <= 1700; t += 100) {
    assert.equal(fit.size(38, side, t), 94);
    fit.observe(38, side, t);
  }
  assert.equal(fit.size(38, side, 2400), 38);
  assert.equal(createSideSize().size(38, side, 300), 38);
});

test("knuckle center is an axial ruler while the visible breadth falls during twist", () => {
  const p = [];
  p[0] = { x: .5, y: .6 };
  p[5] = { x: .4, y: .4 };
  p[9] = { x: .5, y: .35 };
  p[17] = { x: .6, y: .4 };
  const view = { crop: { x: .5, y: 1 }, planeW: 150, planeH: 300 };
  const basis = { y: [0, 1, 0], z: [0, 0, 1] };
  const broad = palmProjection(p, basis, view);
  p[5].x = .49;
  p[17].x = .51;
  const narrow = palmProjection(p, { ...basis, z: [1, 0, 0] }, view);
  assert.equal(narrow.span, broad.span);
  assert.ok(narrow.breadth < .2 * broad.breadth);
});

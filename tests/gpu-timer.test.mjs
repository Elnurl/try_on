import test from "node:test";
import assert from "node:assert/strict";
import { createGpuTimer } from "../app/static/watch-vto/gpu-timer.js";

function fixture(modern = true) {
  const state = { available: false, disjoint: false, created: 0, deleted: [], begins: 0, ends: 0 };
  const create = () => ({ id: ++state.created });
  const get = (q, key) => key === 2 ? state.available : q.id * 1500000;
  const ext = { TIME_ELAPSED_EXT: 1, QUERY_RESULT_AVAILABLE_EXT: 2, QUERY_RESULT_EXT: 3,
    GPU_DISJOINT_EXT: 4, createQueryEXT: create, deleteQueryEXT: (q) => state.deleted.push(q.id),
    getQueryObjectEXT: get, beginQueryEXT: () => { state.begins++; }, endQueryEXT: () => { state.ends++; } };
  const gl = { getExtension: () => ext, getParameter: () => state.disjoint };
  if (modern) Object.assign(gl, {
    QUERY_RESULT_AVAILABLE: 2, QUERY_RESULT: 3, createQuery: create, getQueryParameter: get,
    deleteQuery: ext.deleteQueryEXT, beginQuery: ext.beginQueryEXT, endQuery: ext.endQueryEXT,
  });
  return { state, timer: createGpuTimer(gl) };
}
for (const modern of [true, false]) {
  test(`GPU timer ${modern ? "WebGL2" : "WebGL1"} polls without waiting and bounds in-flight queries`, () => {
    const { state: s, timer } = fixture(modern);
    for (let i = 0; i < 10; i++) { timer.begin(); timer.end(); }
    assert.equal(s.created, 4);
    assert.equal(timer.poll(), null, "unavailable GPU duration is not CPU submission time");
    s.available = true;
    assert.equal(timer.poll(), 6);
    assert.deepEqual(s.deleted, [1, 2, 3, 4]);
    timer.begin(); timer.end();
    assert.equal(timer.poll(), 7.5);
    timer.dispose(); timer.dispose();
    assert.equal(new Set(s.deleted).size, s.deleted.length);
  });
  test(`GPU timer ${modern ? "WebGL2" : "WebGL1"} discards disjoint samples and cleans pending/active resources`, () => {
    const { state: s, timer } = fixture(modern);
    timer.begin(); timer.end();
    s.disjoint = true; s.available = true;
    assert.equal(timer.poll(), null);
    assert.deepEqual(s.deleted, [1]);
    s.disjoint = false;
    timer.begin(); timer.end(); timer.begin();
    timer.dispose();
    assert.equal(s.begins, s.ends);
    assert.deepEqual([...s.deleted].sort(), [1, 2, 3]);
  });
}
test("unsupported GPU timers have no effect on rendering", () => {
  for (const gl of [null, {}, { getExtension: () => null }]) {
    const timer = createGpuTimer(gl);
    timer.begin(); timer.end(); assert.equal(timer.poll(), null); timer.dispose();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { createHandLock } from "../app/static/watch-vto/mobile-v32/hand-lock.js";

test("edge-on frames with the opposite label never change the locked hand", () => {
  const lock = createHandLock();
  for (let i = 0; i < 5; i++) lock.observe("Left", 0.98, true);
  assert.equal(lock.confirmed, true);
  // The live recording had 8 consecutive edge-on frames labelled Right at 0.98-1.00.
  for (let i = 0; i < 40; i++) assert.equal(lock.observe("Right", 0.99, false), false);
  assert.equal(lock.handedness, "Left");
});

test("a confirmed lock survives a short run of flat opposite labels but yields to sustained ones", () => {
  const lock = createHandLock();
  for (let i = 0; i < 3; i++) lock.observe("Left", 0.95, true);
  for (let i = 0; i < 7; i++) assert.equal(lock.observe("Right", 0.95, true), false);
  assert.equal(lock.handedness, "Left");
  lock.observe("Left", 0.95, true);
  for (let i = 0; i < 7; i++) assert.equal(lock.observe("Right", 0.95, true), false);
  assert.equal(lock.observe("Right", 0.95, true), true);
  assert.equal(lock.handedness, "Right");
  assert.equal(lock.confirmed, false);
});

test("a lock first taken from an edge-on view is corrected by the first flat evidence", () => {
  const lock = createHandLock();
  lock.observe("Right", 0.9, false);
  for (let i = 0; i < 6; i++) lock.observe("Right", 0.9, false);
  assert.equal(lock.confirmed, false);
  assert.equal(lock.observe("Left", 0.92, true), false);
  assert.equal(lock.observe("Left", 0.92, true), true);
  assert.equal(lock.handedness, "Left");
});

test("low-confidence flat frames do not vote and reset clears the lock", () => {
  const lock = createHandLock();
  lock.observe("Left", 0.9, false);
  for (let i = 0; i < 20; i++) assert.equal(lock.observe("Right", 0.6, true), false);
  assert.equal(lock.handedness, "Left");
  lock.reset();
  assert.equal(lock.handedness, null);
  lock.observe("Right", 0.9, true);
  assert.equal(lock.handedness, "Right");
});

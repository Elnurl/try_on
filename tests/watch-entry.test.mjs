import test from "node:test";
import assert from "node:assert/strict";
import { watchEntry } from "../app/static/watch-vto/entry.js";

test("only mobile devices get the phone watch entry", () => {
  for (const device of [
    {userAgent: "Mozilla/5.0 (Linux; Android 15)"},
    {userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"},
    {userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", platform: "MacIntel", maxTouchPoints: 5},
    {userAgentData: {mobile: true}},
  ]) assert.equal(watchEntry(device), "./mobile-v31/main.js?v=31.8.1");

  for (const device of [
    {},
    {userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10},
    {userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", maxTouchPoints: 0},
    {userAgent: "Mozilla/5.0 (X11; Linux x86_64)", userAgentData: {mobile: false}},
  ]) assert.equal(watchEntry(device), "./main.js?v=36");
});

test("?phone=1 forces the phone pipeline on desktop for local checks", () => {
  assert.equal(
    watchEntry({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }, { search: "?phone=1" }),
    "./mobile-v31/main.js?v=31.8.1",
  );
});

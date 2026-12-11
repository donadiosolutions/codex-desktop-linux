"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { applyRecordReplayMainBridgePatch } = require("./patch.js");

// Retired 26.1027 map shape; handler bodies reduced to isolated stubs.
const fixture = 'const codexLinuxRecordReplayRun=globalThis.run;class Bridge{handlers={"set-remote-wsl-connections-enabled":async()=>null}}var bridge=new Bridge().handlers;';

function quietPatch(source) {
  const warn = console.warn;
  console.warn = () => {};
  try { return applyRecordReplayMainBridgePatch(source); }
  finally { console.warn = warn; }
}

test("retired exported bridge map remains unchanged", () => {
  assert.equal(quietPatch(fixture), fixture);
});

test("ambiguous and unexported bridge maps remain unchanged", () => {
  for (const source of [
    fixture + fixture.replaceAll("Bridge", "SecondBridge").replaceAll("bridge", "secondBridge").replaceAll("const codexLinuxRecordReplayRun=globalThis.run;", ""),
    fixture.replace("var bridge=new Bridge().handlers;", ""),
    fixture.replace('"set-remote-wsl-connections-enabled"', '"unrelated"'),
  ]) assert.equal(quietPatch(source), source);
});

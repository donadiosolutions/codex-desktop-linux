"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const { findMatchingBrace } = require("../../scripts/patches/lib/minified-js.js");
const {
  applyChronicleSkysightMainBridgePatch,
  chronicleControllerContract,
} = require("./patch.js");
const { applyRecordReplayMainBridgePatch } = require("../record-and-replay/patch.js");

// Opt in with the owning chunk from the verified, extracted signed package.
const signedMain = process.env.CODEX_TEST_SIGNED_MAIN_BUNDLE;
test("signed main routes Chronicle and Record & Replay requests through the window handler", { skip: !signedMain, timeout: 20_000 }, async () => {
  const raw = fs.readFileSync(signedMain, "utf8");
  assert.equal(chronicleControllerContract(raw), "current");
  const chronicle = applyChronicleSkysightMainBridgePatch(raw);
  const patched = applyRecordReplayMainBridgePatch(chronicle);
  assert.notEqual(patched, chronicle);
  assert.equal(chronicleControllerContract(patched), "patched");
  assert.equal(applyChronicleSkysightMainBridgePatch(patched), patched);
  assert.equal(applyRecordReplayMainBridgePatch(patched), patched);
  new vm.Script(patched, { filename: signedMain });

  const route = patched.match(/async handleMessage\([\w$]+,[\w$]+\)\{\/\*codex-linux-chronicle-skysight-route\*\//);
  assert.ok(route, "current window request handler");
  const routeBody = patched.indexOf("{", route.index);
  const handler = patched.slice(route.index, findMatchingBrace(patched, routeBody) + 1);
  const sender = patched.match(/sendMessageToView\([\w$]+,[\w$]+\)\{this\.chunkedMessageSender\.sendInlineMessageForView\([\w$]+,[\w$]+\)\}/);
  assert.ok(sender, "current window response sender");

  const prologue = raw.startsWith('"use strict";') ? '"use strict";'.length : 0;
  const helpersEnd = patched.indexOf(raw.slice(prologue, prologue + 100), prologue);
  assert.ok(helpersEnd > prologue, "locate emitted module helpers");
  const calls = [];
  const responses = [];
  let state = "running";
  const context = {
    process: { platform: "linux", env: { CODEX_RECORD_REPLAY_LINUX_BIN: "/recorder" } },
    require(name) {
      assert.equal(name, "node:child_process");
      return {
        execFile(bin, args, options, callback) {
          calls.push({ bin, args: Array.from(args), timeout: options.timeout });
          if (args[0] === "skysight") {
            state = { start: "running", pause: "paused", resume: "running", stop: "stopped" }[args[1]] ?? state;
          }
          callback(null, JSON.stringify({ state, is_running: state !== "stopped", ocr_available: true }), "");
        },
      };
    },
    respond: (view, message) => responses.push({ view, message }),
  };
  vm.runInNewContext(patched.slice(0, helpersEnd) +
    `class Probe{chunkedMessageSender={sendInlineMessageForView:respond};${handler}${sender[0]}}globalThis.probe=new Probe`,
    context, { timeout: 1_000 });
  for (const method of ["chronicle-permissions", "linux-record-replay-status"]) {
    await context.probe.handleMessage("renderer", {
      type: "codex-linux-bridge-request",
      requestId: method,
      url: `vscode://codex/${method}`,
      body: "{}",
    });
  }
  assert.deepEqual(responses.map(({ view, message }) => [view, message.requestId, message.responseType]), [
    ["renderer", "chronicle-permissions", "success"],
    ["renderer", "linux-record-replay-status", "success"],
  ]);
  assert.equal(JSON.parse(responses[0].message.bodyJsonString).chronicleOcrAvailable, true);
  assert.equal(JSON.parse(responses[1].message.bodyJsonString).ok, true);
  assert.deepEqual(calls.map(({ bin, args }) => [bin, args]), [
    ["/recorder", ["skysight", "status"]],
    ["/recorder", ["status"]],
  ]);

  const controller = patched.match(/class [\w$]+\{dependencies;cachedStatus=([\w$]+);desiredState="stopped"/);
  assert.ok(controller, "current Chronicle recorder controller");
  const controllerBody = patched.indexOf("{", controller.index);
  const controllerClass = patched.slice(controllerBody, findMatchingBrace(patched, controllerBody) + 1);
  context[controller[1]] = { state: "stopped", currentSegmentEventsPath: null, currentSegmentMetadataPath: null };
  vm.runInNewContext(
    `globalThis.controller=new(class ${controllerClass})({request:codexLinuxChronicleRequest,archiveLegacyChronicleSkill:async()=>{},reconcileComputerHistoryPluginInstallation(){}})`,
    context, { timeout: 1_000 },
  );
  assert.equal((await context.controller.status()).state, "running");
  assert.equal((await context.controller.enable()).state, "running");
  assert.equal((await context.controller.pause()).state, "paused");
  assert.equal((await context.controller.resume()).state, "running");
  assert.equal((await context.controller.stop()).state, "stopped");
  assert.ok(calls.every(({ timeout }) => timeout <= 15_000));
});

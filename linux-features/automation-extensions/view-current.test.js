"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { applyObservableAutomationViewPatch, matchesObservableAutomationViewContract } = require("./observable-view.js");
const fixture = require("./fixtures/current-view.json");
const source = fixture.output + fixture.handler + fixture.host;

test("current automation host supports observable view and retains migration guard", async () => {
  const patched = applyObservableAutomationViewPatch(source);
  assert.equal(applyObservableAutomationViewPatch(patched), patched);
  const item = { kind: "heartbeat", name: "A", prompt: "P", rrule: "FREQ=DAILY", status: "PAUSED" };
  const context = vm.createContext({
    eo: { TF: class {} }, em: { $Cz: () => ({}), OeD: id => id === "existing" ? item : null },
    ar: { n: "local" }, Lp: { safeParse: data => ({ success: true, data }) },
  });
  vm.runInContext(patched + ";globalThis.Host=Lb", context);
  const host = new context.Host();
  for (const native of [false, true]) {
    const call = id => native
      ? host.executeNativeUpdateTool({ hostId: "local", argumentsValue: { mode: "view", id } }, { assertCurrent() {} })
      : host.executeUpdateTool({ hostId: "local", argumentsValue: { mode: "view", id } });
    const found = (await call("existing")).response;
    assert.equal(found.success, true);
    assert.deepEqual(JSON.parse(found.contentItems[1].text), {
      automationId: "existing", mode: "view", viewStatus: "found", status: "PAUSED", snapshot: item,
    });
    const missing = (await call("missing")).response;
    assert.equal(JSON.parse(missing.contentItems[1].text).viewStatus, "not_found");
    host.habitatAutomationsService = { isLocalMigrationActive: () => true };
    assert.equal((await call("existing")).response.success, false);
    host.habitatAutomationsService = undefined;
  }
});

test("observable view preserves signed create-response instructions", () => {
  const createText = "Created automation in the app. " +
    "When scheduling updates to a specific Page or Dashboard, keep the attachment guidance.";
  const input = source.replace("Created automation in the app.", createText);
  const patched = applyObservableAutomationViewPatch(input);
  const context = vm.createContext({ eo: { TF: class {} } });
  const formatResult = vm.runInContext(patched + ";Lm", context);
  assert.equal(formatResult({ mode: "create" }).contentItems[0].text, createText);
  assert.equal(formatResult({ mode: "view" }).contentItems[0].text, "Read automation from the app.");
  assert.equal(applyObservableAutomationViewPatch(patched), patched);
});

test("current signed observable view patch stays idempotent and parses", {
  skip: !process.env.CODEX_SIGNED_EXTRACTED_APP,
}, () => {
  const dir = path.join(process.env.CODEX_SIGNED_EXTRACTED_APP, ".vite/build");
  const owners = fs.readdirSync(dir).filter(name => name.startsWith("early-bootstrap")).map(name => fs.readFileSync(path.join(dir, name), "utf8")).filter(text => text.includes("Rendered automation card in the app.") && text.includes("isLocalMigrationActive()") && text.includes("executeNativeUpdateTool="));
  assert.equal(owners.length, 1);
  const patched = applyObservableAutomationViewPatch(owners[0]);
  assert.notEqual(patched, owners[0]);
  assert.equal(applyObservableAutomationViewPatch(patched), patched);
  assert.doesNotThrow(() => new vm.Script(patched));
});

test("signed-shaped async automation storage is awaited by both view routes", async () => {
  const inline = fixture.handler.replace("async function Lw(", "async function(");
  const asyncHost = fixture.host.replace("Lw(t,e,", inline + "(t,e,").replace(
    "{item:(0,em.OeD)(e),status:(0,em.lgR)(e)}",
    "{item:await ie._.automations.getAutomation(e),status:await ie._.automations.deleteAutomation(e)}",
  );
  const input = fixture.output + asyncHost;
  const patched = applyObservableAutomationViewPatch(input);
  assert.equal(applyObservableAutomationViewPatch(patched), patched);

  const item = { kind: "heartbeat", name: "A", prompt: "P", rrule: "FREQ=DAILY", status: "PAUSED" };
  const reads = [];
  const context = vm.createContext({
    eo: { TF: class {} }, em: { $Cz: () => ({}) },
    ar: { n: "local" }, Lp: { safeParse: data => ({ success: true, data }) },
    ie: { _: { automations: { async getAutomation(id) {
      reads.push(id);
      return id === "existing" ? item : null;
    } } } },
  });
  vm.runInContext(patched + ";globalThis.Host=Lb", context);
  const host = new context.Host();
  const request = id => ({ hostId: "local", argumentsValue: { mode: "view", id } });
  const found = await host.executeUpdateTool(request("existing"));
  assert.deepEqual(JSON.parse(found.response.contentItems[1].text).snapshot, item);
  const missing = await host.executeNativeUpdateTool(request("missing"), { assertCurrent() {} });
  assert.equal(JSON.parse(missing.response.contentItems[1].text).viewStatus, "not_found");
  assert.deepEqual(reads, ["existing", "missing"]);
});

test("current view rejects broken migration guards and incomplete native delegation", () => {
  assert.throws(() => applyObservableAutomationViewPatch(source.replace("isLocalMigrationActive", "unknownMigrationState")), /did not match/);
  const patched = applyObservableAutomationViewPatch(source);
  const incomplete = patched.replace(/,view:\(\{id:e\}\)=>\(t\.assertCurrent\(\),this\.view\(\{id:e\}\)\)/u, "");
  assert.notEqual(incomplete, patched);
  assert.equal(matchesObservableAutomationViewContract(incomplete), false);
  assert.throws(() => applyObservableAutomationViewPatch(incomplete), /did not match/);
});


test("inline update handlers preserve the native and migration guards", async () => {
  const inline = fixture.handler.replace("async function Lw(", "async function(");
  const source = fixture.output + fixture.host.replace("Lw(t,e,", inline+"(t,e,");
  const patched = applyObservableAutomationViewPatch(source);
  assert.notEqual(patched, source);
  assert.equal(applyObservableAutomationViewPatch(patched), patched);
  assert.match(patched, /function codexLinuxInlineAutomationUpdate/);
  const item = {kind:"heartbeat",name:"A",prompt:"P",rrule:"FREQ=DAILY",status:"PAUSED"};
  const context=vm.createContext({eo:{TF:class{}},em:{$Cz:()=>({}),OeD:()=>item},ar:{n:"local"},Lp:{safeParse:data=>({success:true,data})}});
  vm.runInContext(patched+";globalThis.Host=Lb",context);
  const host=new context.Host();
  const request={hostId:"local",argumentsValue:{mode:"view",id:"existing"}};
  const result=await host.executeUpdateTool(request);
  assert.equal(JSON.parse(result.response.contentItems[1].text).viewStatus,"found");
  const native=await host.executeNativeUpdateTool(request,{assertCurrent(){}});
  assert.equal(JSON.parse(native.response.contentItems[1].text).viewStatus,"found");
  host.habitatAutomationsService={isLocalMigrationActive:()=>true};
  assert.equal((await host.executeUpdateTool(request)).response.success,false);
  assert.throws(()=>applyObservableAutomationViewPatch(source.replace("isLocalMigrationActive()","unknownMigrationState()")),/did not match/);
});

test("signed 26.1209 view keeps the snapshot and respects local migration and native guards", async () => {
  const { host } = require("./fixtures/upstream-26.1209-view.json");
  const patched = applyObservableAutomationViewPatch(host);
  const reads = [];
  const item = { kind: "cron", name: "Report", prompt: "Compile", rrule: "FREQ=DAILY", status: "ACTIVE" };
  const context = vm.createContext({
    i3: { _: { automations: { async getAutomation(id) { reads.push(id); return id === "existing" ? item : null; } } } },
    etK: { yW: { safeParse: data => ({ success: true, data }) } },
  });
  const Host = vm.runInContext(patched + ";AutomationHost", context);
  const service = new Host();
  const request = (id, hostId = "local") => ({ hostId, argumentsValue: { mode: "view", id } });
  const found = await service.executeUpdateTool(request("existing"));
  assert.deepEqual(JSON.parse(found.response.contentItems[1].text).snapshot, item);
  let checks = 0;
  const absent = await service.executeNativeUpdateTool(request("unknown"), { assertCurrent() { checks++; } });
  assert.equal(checks, 2);
  assert.equal(JSON.parse(absent.response.contentItems[1].text).viewStatus, "not_found");
  assert.equal((await service.executeUpdateTool(request("existing", "remote"))).response.success, false);
  for (const owner of [null, "owner"]) {
    service.habitatAutomationsService = { isLocalMigrationActive: () => true, getMigrationOwner: () => owner };
    assert.equal((await service.executeUpdateTool(request("existing"))).response.success, false);
  }
  assert.deepEqual(reads, ["existing", "unknown"]);
  assert.equal(applyObservableAutomationViewPatch(patched), patched);
});

test("signed 26.1212 view preserves the direct formatter and native lease", async () => {
  const { host } = require("./fixtures/upstream-26.1212-view.json");
  const patched = applyObservableAutomationViewPatch(host);
  assert.equal(applyObservableAutomationViewPatch(patched), patched);
  const reads = [];
  const item = { kind: "cron", name: "Report", prompt: "Compile", rrule: "FREQ=DAILY", status: "ACTIVE" };
  const deletion = { item, status: "deleted", success: true };
  const context = vm.createContext({
    nD: { _: { automations: { async getAutomation(id) { reads.push(id); return id === "existing" ? item : null; } } } },
    err: {
      y: { safeParse: data => ({ success: true, data }) },
      K: reason => ({ success: false, reason }),
      w: input => ({ success: true, input }),
    },
  });
  const Host = vm.runInContext(patched + ";AutomationHost", context);
  const service = new Host();
  const request = (id, mode = "view", hostId = "local") => ({ hostId, argumentsValue: { mode, id } });
  const found = await service.executeUpdateTool(request("existing"));
  assert.deepEqual(JSON.parse(found.response.contentItems[1].text).snapshot, item);
  let checks = 0;
  const absent = await service.executeNativeUpdateTool(request("unknown"), { assertCurrent() { checks++; } });
  assert.equal(checks, 2);
  assert.equal(JSON.parse(absent.response.contentItems[1].text).viewStatus, "not_found");
  assert.equal((await service.executeUpdateTool(request("existing", "view", "remote"))).response.reason, "unsupportedHost");

  service.delete = async () => deletion;
  const deleted = await service.executeUpdateTool(request("existing", "delete"));
  assert.equal(deleted.response.input.deletion, deletion);
  assert.equal(deleted.mutation.status, deletion.status);
  for (const [owner, reason] of [[null, "syncPending"], ["owner", "syncComplete"]]) {
    service.habitatAutomationsService = { isLocalMigrationActive: () => true, getMigrationOwner: () => owner };
    assert.equal((await service.executeUpdateTool(request("existing"))).response.reason, reason);
    const lease = { assertCurrent() {} };
    assert.equal((await service.executeNativeUpdateTool(request("existing"), lease)).response.reason, reason);
  }
  assert.deepEqual(reads, ["existing", "unknown"]);
  for (const invalid of [
    host.replace('err.w({mode:r.mode,item:t})', 'other.w({mode:r.mode,item:t})'),
    host.replace('deletion:r}', 'deletion:other}'),
    host.replace('?"syncComplete":"syncPending"', '?"syncPending":"syncComplete"'),
  ]) {
    assert.notEqual(invalid, host);
    assert.equal(matchesObservableAutomationViewContract(invalid), false);
  }
});

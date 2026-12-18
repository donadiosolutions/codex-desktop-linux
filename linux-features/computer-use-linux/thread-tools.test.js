"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const descriptors = require("./patch.js");

const fixtures = {
  "codex-app-thread-tools":
    'class Inputs{constructor(params){this.params=params}async readInputs(e,t,r,n,a,l){let{scope:u,hostId:d,requestClient:v,dynamicTools:f}=this.params,g=u?.settings,w=!!u,y="aeon"===r&&null!=u?await M.policy(u):null,T=(0,m.desktopMcp)(d);return{readCloudSubagentLimit:null!=u?async()=>(await C.limit(u))?.maxConcurrentThreadsPerSession??null:void 0,cloudThreadDefaults:null!=u?{read:()=>C.limit(u)}:void 0,hasDesktopRuntime:!0,hasDeveloperInstructions:!0,isBrowserRuntime:!1,instructionOverrides:(0,C.instructions)(g,e,{disableExposureLog:n}),readDynamicTools:async e=>{let t=await f.request(e);return T?(0,L.wrap)(t):{kind:"dynamic",tools:t}},traceRequest:e=>e}}}' +
    'globalThis.make=async host=>new Inputs({hostId:host,dynamicTools:{request:async e=>e}}).readInputs();',
  "codex-app-resume-thread-tools":
    'function resume(e,t){let r=t!==P.executor,i=(0,m.desktopMcp)(t),s=r?runtime.appServices?.managedWorktrees:void 0,o=r?new x.Dynamic(t):null;return{isBrowserRuntime:!1,usesDesktopMcp:i,readDynamicTools:null==o?void 0:e=>o.request({...e,requestedHistoryMode:"legacy"}),readCodexConfig:async()=>null}}' +
    'globalThis.make=hostId=>resume(null,hostId);',
};

const directCallFixtures = Object.fromEntries(Object.entries(fixtures).map(([id, source]) => [
  id,
  source.replace(/\(0,([\w.]+)\)\(/g, "$1("),
]));

for (const [id, source] of Object.entries(directCallFixtures)) {
  test(`${id} matches direct Desktop MCP member calls`, () => {
    const descriptor = descriptors.find(candidate => candidate.id === id);
    assert.equal(descriptor.assetMatch(source), true);
    const patched = descriptor.apply(source);
    assert.notEqual(patched, source);
    assert.equal(descriptor.assetMatch(patched), true);
    assert.equal(descriptor.apply(patched), patched);
    assert.equal(descriptor.assetMatch(source + "\n" + fixtures[id]), false);
  });
}

for (const [id, source] of Object.entries(fixtures)) {
  test(`${id} requests sibling tools only for local Desktop MCP`, async () => {
    const descriptor = descriptors.find(candidate => candidate.id === id);
    assert.ok(descriptor);
    assert.equal(descriptor.assetMatch(source), true);
    const patched = descriptor.apply(source);
    assert.notEqual(patched, source);
    assert.equal(descriptor.assetMatch(patched), true);
    assert.equal(descriptor.apply(patched), patched);
    assert.equal(descriptor.assetMatch(source + source), false);
    assert.equal(descriptor.apply(source + source), source + source);
    const context = vm.createContext({
      m: { desktopMcp: host => host === "local" },
      C: { instructions: () => ({}) },
      L: { wrap: tools => ({ tools }) },
      P: { executor: "executor" },
      runtime: {},
      x: { Dynamic: class { async request(input) { return { tools: input }; } } },
    });
    vm.runInContext(patched, context);
    for (const host of ["local", "remote"]) {
      const inputs = await context.make(host);
      const result = await inputs.readDynamicTools({ featureOverrides: { apps: true }, mode: "default" });
      const request = result.tools ?? result;
      assert.equal(request.featureOverrides.apps, true);
      assert.equal(request.featureOverrides.thread_tools, host === "local" ? true : undefined);
      assert.equal(request.mode, "default");
      if (id === "codex-app-resume-thread-tools") assert.equal(request.requestedHistoryMode, "legacy");
    }
  });
}

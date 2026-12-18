"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const fixture = require("./fixtures/current-pipe.json");
const directCallFixture = require("./fixtures/upstream-26.1212.32238-pipe.json");
const descriptors = require("./patch.js");

function currentSource() {
  return [fixture.pipeDeclaration, fixture.prepare, fixture.pipe, fixture.sync, ...fixture.callers].join(";");
}

function splitSource() {
  const pipe = fixture.pipe.replace("useWsl:e,resourcesPath", "useWsl:e,nativeNodeSource:q,resourcesPath")
    .replaceAll(/\bni\b/gu, "b.d");
  const prepare = fixture.prepare.replace("async function ov(", "async function(");
  const sync = fixture.sync.replace("async function syncPlugin(", "async function(")
    .replace("useWsl:r,resourcesPath", 'useWsl:r,nativeNodeSource:"stdio",resourcesPath');
  const callers = fixture.callers.join(";").replaceAll("await ov(", "await p.k(");
  return "exports.modules={17(e,t,r){r.d(t,{},{d:\"CODEX_APP_TOOLS_PIPE_PATH\"})}," +
    `18(e,t,r){var b=r(17);${pipe};r.d(t,{},{M:${sync},k:${prepare}})},` +
    `19(e,t,r){var p=r(18);${callers}}};`;
}

test("split export forwards the sibling pipe and synchronizes local resume callers", () => {
  const source = splitSource();
  const patch = descriptors.find(({ id }) => id === "automation-plugin-pipe").apply;
  const patched = patch(source);
  assert.match(patched, /CODEX_APP_TOOLS_PIPE_PATH:process\.env\[b\.d\]\/\*codexLinuxForwardAutomationPipe\*\//);
  assert.match(patched, /M:codexLinuxSyncInstalledAutomationPlugin,k:async function\(e\)/);
  assert.match(patched, /await codexLinuxSyncInstalledAutomationPlugin\(e\);\/\*codexLinuxSyncAutomationPluginBeforeResume\*\//);
  assert.match(patched, /await p\.k\(\{hostConfig:t,appServerVersion:s\.appServerVersion,appServerConnection:s\}\)/);
  assert.match(patched, /await p\.k\(\{hostConfig:n\.hostConfig,appServerVersion:n\.appServerVersion,appServerConnection:n\}\)/);
  assert.equal(patch(patched), patched);
  assert.doesNotThrow(() => new vm.Script(patched));
  assert.throws(() => patch(source.replace("var b=r(17)", "var b=r(77)")), /pipe patch did not match/);
  assert.throws(() => patch(source.replace("var p=r(18)", "var p=r(88)")), /synchronization patch did not match/);
  assert.throws(() => patch(patched.replace("M:codexLinuxSyncInstalledAutomationPlugin", "M:unrelated")),
    /synchronization patch did not match/);
});

test("current signed bundle forwards the Desktop pipe and synchronizes the installed plugin", () => {
  const descriptor = descriptors.find(({ id }) => id === "automation-plugin-pipe");
  assert.ok(descriptor);

  const source = currentSource();
  const patched = descriptor.apply(source);
  assert.notEqual(patched, source);
  assert.match(patched, /CODEX_APP_TOOLS_PIPE_PATH:process\.env\[ni\]\/\*codexLinuxForwardAutomationPipe\*\//);
  assert.match(patched, /CODEX_MCP_NODE_PATH=n/);
  assert.match(patched, /codexLinuxSyncAutomationPluginBeforeResume/);
  assert.match(patched, /appServerConnection:s\}\)/);
  assert.match(patched, /appServerConnection:n\}\)/);
  assert.equal(descriptor.apply(patched), patched);
});

test("current signed bundle fixture retains the computed pipe guard and WSL forwarding", () => {
  assert.match(fixture.pipe, /process\.env\[ni\]/);
  assert.match(fixture.pipe, /env_vars=\["WSL_INTEROP",ni\]/);
  assert.match(fixture.pipe, /name:ni,type:"windows-only"/);
  assert.match(fixture.sync, /config\/batchWrite/);
  assert.match(fixture.sync, /JSON\.stringify\(\{mcpServers:\{codex_app:/);
});

test("current pristine main chunk accepts the pipe patch without changing trusted input", {
  skip: !process.env.CODEX_SIGNED_EXTRACTED_APP,
}, () => {
  const dir = path.join(process.env.CODEX_SIGNED_EXTRACTED_APP, ".vite/build");
  const owners = fs.readdirSync(dir).filter(name => name.startsWith("early-bootstrap"))
    .map(name => ({ file: path.join(dir, name), source: fs.readFileSync(path.join(dir, name), "utf8") }))
    .filter(({ source }) => source.includes("pluginMcpConfigOverrides") && source.includes('"missing-pipe"'));
  assert.equal(owners.length, 1);
  const [{ file, source }] = owners;
  const patch = descriptors.find(({ id }) => id === "automation-plugin-pipe").apply;
  const patched = patch(source);
  assert.notEqual(patched, source);
  assert.equal(patch(patched), patched);
  assert.doesNotThrow(() => new vm.Script(patched));
  assert.equal(fs.readFileSync(file, "utf8"), source);
});


test("inline plugin synchronization is named without changing the original call", () => {
  const inline = fixture.sync.replace("async function syncPlugin(", "async function(");
  const source = [fixture.pipeDeclaration, fixture.prepare, fixture.pipe,
    `async function reconcile(options){await ${inline}(options)}`, ...fixture.callers].join(";");
  const patch = descriptors.find(({id}) => id === "automation-plugin-pipe").apply;
  const patched = patch(source);
  assert.notEqual(patched, source);
  assert.equal(patch(patched), patched);
  assert.match(patched, /await codexLinuxSyncInstalledAutomationPlugin\(options\)/);
  assert.match(patched, /codexLinuxSyncAutomationPluginBeforeResume/);
  assert.match(patched, /CODEX_APP_TOOLS_PIPE_PATH:process\.env\[ni\]/);
  assert.doesNotThrow(() => new vm.Script(patched));
  assert.throws(() => patch(source + `;async function another(options){await ${inline}(options)}`), /did not match/);
});

test("signed direct version check keeps both synchronization routes", () => {
  const { pipeDeclaration, prepare, pipe, sync, callers } = directCallFixture;
  const source = [pipeDeclaration, prepare, pipe,
    `async function reconcile(e){await ${sync}({appServerConnection:e.getLocalAppServerConnection(),resourcesPath:e.resourcesPath})}`,
    ...callers.map((call, index) => `async function caller${index}(){${call}}`),
  ].join(";");
  const patch = descriptors.find(({ id }) => id === "automation-plugin-pipe").apply;
  const patched = patch(source);
  assert.notEqual(patched, source);
  assert.equal(patch(patched), patched);
  assert.match(patched, /CODEX_APP_TOOLS_PIPE_PATH:process\.env\[n\$\]/);
  assert.match(patched, /await codexLinuxSyncInstalledAutomationPlugin\(e\);\/\*codexLinuxSyncAutomationPluginBeforeResume\*\/if\(tI\.uF\(e\.appServerVersion,"pluginMcpConfigOverrides"\)\)return\{\}/);
  assert.match(patched, /await codexLinuxSyncInstalledAutomationPlugin\(\{appServerConnection:e\.getLocalAppServerConnection\(\),resourcesPath:e\.resourcesPath\}\)/);
  assert.match(patched, /appServerConnection:s\}\)/);
  assert.match(patched, /appServerConnection:i\}\)/);
  assert.doesNotThrow(() => new vm.Script(patched));
  assert.throws(() => patch(source.replace("tI.uF(", "tI?.uF(")), /synchronization patch did not match/);
});

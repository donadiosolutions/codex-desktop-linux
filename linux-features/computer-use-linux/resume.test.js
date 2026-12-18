"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const url = require("node:url");
const vm = require("node:vm");
const { findMainProcessChunks } = require("../../scripts/patches/lib/assets.js");
const { escapeRegExp, findMatchingBrace } = require("../../scripts/patches/lib/minified-js.js");
const { applyUnifiedComputerUsePatch } = require("./unified.js");

const IDENT = "[A-Za-z_$][\\w$]*";

function only(source, pattern) {
  const matches = [...source.matchAll(pattern)];
  assert.equal(matches.length, 1, `Expected one official contract: ${pattern}`);
  return matches[0];
}

function oneAlias(source, pattern) {
  const aliases = new Set([...source.matchAll(pattern)].map(match => match[1]));
  assert.equal(aliases.size, 1, `Expected one official module alias: ${pattern}`);
  return [...aliases][0];
}

function owner(source, index) {
  let found;
  for (const match of source.matchAll(/(?:async )?function [A-Za-z_$][\w$]*\([^)]*\)\{/g)) {
    if (match.index > index) break;
    const end = findMatchingBrace(source, match.index + match[0].length - 1) + 1;
    if (end > index) found = source.slice(match.index, end);
  }
  assert(found, "Expected a function owning the official contract");
  return found;
}

// The rspack main process spreads code over CommonJS chunks; exactly one owns
// the unified Computer Use setup.
function signedChunks() {
  const mainProcess = findMainProcessChunks(process.env.CODEX_SIGNED_EXTRACTED_APP);
  assert(mainProcess, "Expected the official main-process chunks");
  return mainProcess.chunks.map(name => ({
    name, source: fs.readFileSync(path.join(mainProcess.buildDir, name), "utf8"),
  }));
}

function trustedServicesConstant(chunks, exportName) {
  // Resolve the cross-chunk constant export used as the trusted-services key.
  const entry = only(chunks.find(({ name }) => name === "early-bootstrap.js").source,
    new RegExp(`[,{]${escapeRegExp(exportName)}:\\(\\)=>${IDENT}\\.(${IDENT})[,}]`, "g"));
  const values = chunks.flatMap(({ source }) => [...source.matchAll(
    new RegExp(`[,{]${escapeRegExp(entry[1])}:"(NODE_REPL_[A-Z_]+)"[,}]`, "g"))]);
  assert.equal(values.length, 1);
  return values[0][1];
}

function browserAccessModule(source, index, alias, chunks) {
  const factory = [...source.slice(0, index).matchAll(new RegExp(
    `[,{]\\d+\\(${IDENT},${IDENT},(${IDENT})\\)\\{"use strict";`, "g",
  ))].at(-1);
  assert(factory, "Expected the rspack factory owning the resume call");
  const open = factory.index + factory[0].lastIndexOf("{");
  assert(findMatchingBrace(source, open) > index);
  const imported = only(source.slice(open, index), new RegExp(
    `\\b${escapeRegExp(alias)}=${escapeRegExp(factory[1])}\\((\\d+)\\)`, "g",
  ));
  const definitions = chunks.flatMap(({ source: chunk }) => [...chunk.matchAll(new RegExp(
    `[,{]${imported[1]}\\(${IDENT},${IDENT},${IDENT}\\)\\{`, "g",
  ))].map(match => ({ chunk, open: match.index + match[0].length - 1 })));
  assert.equal(definitions.length, 1, "Expected one browser access module factory");
  const [{ chunk, open: moduleOpen }] = definitions;
  const close = findMatchingBrace(chunk, moduleOpen);
  assert(close > moduleOpen);
  return chunk.slice(moduleOpen, close + 1);
}

// Run the actual packaged helper and per-thread override function with inert
// external dependencies. No Electron, app-server, profile, or network is used.
function resumeHarness(source, trustedServicesKey, chunks) {
  const builder = only(source, new RegExp(
    `function (${IDENT})\\(\\{browserBackends:(${IDENT}),deferTools:${IDENT},` +
    `confirmationPolicyConfig:${IDENT}="\\{\\}",omitCuaConfirmationPolicyBySku:${IDENT},surfaces:${IDENT},` +
    `nodeRepl:${IDENT},sharedPlugin:${IDENT}=!1,codexLinuxCuaPluginRoot\\}`,
    "g",
  ));
  const call = only(source, new RegExp(
    `(${IDENT})\\[\`mcp_servers\\.\\$\\{(${IDENT})\\.(${IDENT})\\}\`\\]=(${IDENT})\\.([\\w$]+)\\(\\{browserBackends:(${IDENT})\\.browserBackends,`, "g"));
  const buildSource = owner(source, builder.index);
  const resumeSource = owner(source, call.index);
  const selection = call[6];
  const local = only(resumeSource, new RegExp(
    `(${IDENT})="local"===(${IDENT})\\.hostConfig\\.kind`,
    "g",
  ));
  const features = only(resumeSource, new RegExp(
    `(${IDENT})=${local[1]}\\?(${IDENT})\\.(${IDENT})\\(\\):${IDENT}\\.desktopFeatureAvailability`,
    "g",
  ));
  const posture = only(resumeSource, new RegExp(
    `(${IDENT})=${local[1]}&&${features[1]}\\.browserUseTinysky\\?await (${IDENT})\\.([\\w$]+)\\(${local[2]}\\):null`,
    "g",
  ));
  const cache = only(resumeSource, new RegExp(
    `(${IDENT})=${local[1]}&&!${features[1]}\\.browserUseTinysky\\?await ${posture[2]}\\.${escapeRegExp(posture[3])}\\(${local[2]},\\{waitForReconcile:!1\\}\\):${posture[1]}`,
    "g",
  ));
  const select = only(resumeSource, new RegExp(
    `${posture[1]}\\?\\.selection\\?\\?await (${IDENT})\\.([\\w$]+)\\(`,
    "g",
  ));
  const config = only(resumeSource, new RegExp(
    `(?:let |,)${IDENT}=await (${IDENT})\\.([\\w$]+)\\(\\{\\.\\.\\.${IDENT},selection:${selection},` +
    `verifyBrowserService:${local[1]}&&null==${cache[1]}\\}\\)`,
    "g",
  ));
  const principal = only(resumeSource, new RegExp(
    `(${IDENT})=${local[1]}\\?await ${local[2]}\\.getAuthenticatedPrincipal\\(\\)\\.catch\\(\\(\\)=>null\\):null`,
    "g",
  ));
  const identity = only(resumeSource, new RegExp(`let ${IDENT}=(${IDENT})\\(${principal[1]}\\)\\?\\?(${IDENT});Object`, "g"));
  const env = only(resumeSource, new RegExp(
    `Object\\.assign\\(${IDENT}\\.env,\\{\\[(${IDENT})\\.${IDENT}\\]:${IDENT},\\[\\1\\.${IDENT}\\]:(${IDENT})\\(\\)\\.env\\[(${IDENT})\\.([\\w$]+)\\]\\?\\?"",`, "g"));
  const accessKeys = only(resumeSource, new RegExp(
    `Object\\.assign\\(${IDENT}\\.env,\\{\\[${IDENT}\\.(${IDENT})\\]:${IDENT},` +
    `\\[${IDENT}\\.(${IDENT})\\]:${IDENT}\\(\\)\\.env\\[${IDENT}\\.${IDENT}\\]\\?\\?"",\\[${IDENT}\\.(${IDENT})\\]:`, "g"));
  const accessModule = browserAccessModule(source, call.index, env[1], chunks);
  const accessConstants = new Map(accessKeys.slice(1).map(key => {
    const exported = only(accessModule, new RegExp(
      `[,{]${escapeRegExp(key)}:\\(\\)=>(${IDENT})[,}]`, "g"));
    const value = only(accessModule, new RegExp(
      `(?:let |,)${escapeRegExp(exported[1])}="(BROWSER_USE_ACCESS_[A-Z_]+)"`, "g"));
    return [key, value[1]];
  }));
  const fallback = only(resumeSource, new RegExp(`:\\{\\.\\.\\.${IDENT},\\.\\.\\.${call[4]}\\.(${IDENT})\\}\\}$`, "g"));
  const cleanup = only(resumeSource, new RegExp(
    `\\)\\),${call[4]}\\.(${IDENT})\\(${IDENT},${selection}\\.cuaReplSurfaces\\)`, "g"));
  const packageRoot = only(buildSource, new RegExp(
    `(${IDENT})\\(\\)\\.join\\((${IDENT})\\.env\\[(${IDENT})\\.(${IDENT})\\],"@oai/cua-repl"\\)`, "g"));
  const services = only(buildSource, new RegExp(`\\[(${IDENT})\\.(${IDENT})\\]:JSON\\.stringify\\(${IDENT}\\)`, "g"));
  const deleteEnvKey = only(buildSource, new RegExp(
    `\\[(${IDENT})\\.(${IDENT})\\]:\\[${IDENT}\\?\\.env\\[\\1\\.\\2\\],${IDENT},"CUA_REPL_CONFIRMATION_POLICY_CONFIG"\\]\\.filter\\(Boolean\\)\\.join`,
    "g",
  ));
  const backends = only(buildSource, new RegExp(`\\[(${IDENT})\\.(${IDENT})\\]:${builder[2]}\\.join\\(","\\)`, "g"));
  const executable = only(buildSource, new RegExp(`command:${packageRoot[2]}\\.env\\[${packageRoot[3]}\\.(${IDENT})\\]`, "g"));
  const files = [null, oneAlias(buildSource, new RegExp(`\\(0,(${IDENT})\\.readFileSync\\)\\(new URL`, "g"))];
  const fileUrls = [null, oneAlias(buildSource, new RegExp(`\\(0,(${IDENT})\\.pathToFileURL\\)`, "g"))];
  const platforms = only(buildSource, new RegExp(`(${IDENT})\\[${IDENT}\\];if\\(!${IDENT}\\)throw Error\\(\`unsupported cua_repl platform`, "g"));
  assert.equal(services[1], packageRoot[3]);

  let cached;
  let instructionsAvailable = true;
  let accessEnv = {};
  let connectionKind = "local";
  const constants = new Proxy({}, {
    get: (_, key) => key === call[3] ? "cua_repl" :
      key === services[2] ? trustedServicesKey : accessConstants.get(key) ?? String(key),
  });
  const builderGlobals = {
    [packageRoot[1]]: () => path,
    [packageRoot[3]]: constants,
    [backends[1]]: constants,
    [deleteEnvKey[1]]: constants,
    [files[1]]: {
      readFileSync: file => {
        // The packaged fallback checks `instanceof Error` in its own realm.
        if (!instructionsAvailable) throw Object.assign(new (vm.runInContext("Error", builderContext))(`missing ${file}`), { code: "ENOENT" });
        return file.pathname.endsWith("banner.js") ? 'await import("@oai/cua/tinyskyAlt");' : "instructions";
      },
    },
    [fileUrls[1]]: { pathToFileURL: url.pathToFileURL },
    [platforms[1]]: { linux: "linux" },
    URL,
    require: name => {
      assert.equal(name, "node:path");
      return path;
    },
    process: { platform: "linux", execPath: "/electron", env: { CODEX_LINUX_CUA_HOST_SOCKET: "/runtime/cua.sock" } },
  };
  const builderContext = vm.createContext(builderGlobals);
  const buildConfig = vm.runInContext(`${buildSource}\n${builder[1]}`, builderContext);
  const globals = {
    [call[2]]: constants,
    [env[1]]: constants,
    [call[4]]: { [call[5]]: buildConfig, [fallback[1]]: { "mcp_servers.cua_repl": { enabled: false } }, [cleanup[1]]: () => {} },
    [posture[2]]: { [posture[3]]: async () => cached },
    [features[2]]: { [features[3]]: () => ({ browserUseTinysky: true }) },
    [select[1]]: { [select[2]]: () => {
      if (connectionKind === "local") throw Error("Unexpected fallback instead of cached selection");
      return cached.selection;
    } },
    [config[1]]: { [config[2]]: async () => ({
      "mcp_servers.node_repl": {
        command: "/node", args: [], env: { [packageRoot[4]]: "/bundled", [executable[1]]: "/node" },
      },
    }) },
    [identity[1]]: principal => principal?.executor ?? null,
    [identity[2]]: "api-key",
    [env[2]]: () => ({ env: accessEnv }),
    [env[3]]: { [env[4]]: "browserIdentity" },
    process: builderGlobals.process,
  };
  const sharedResume = vm.runInNewContext(`(${resumeSource})`, globals);
  return async (selectionValue, { enabled = true, instructions = true, kind = "local", browserAccess = {} } = {}) => {
    cached = { selection: selectionValue, cuaReplEnabled: enabled, confirmationPolicyConfig: "{}" };
    instructionsAvailable = instructions;
    connectionKind = kind;
    accessEnv = { ...browserAccess, browserIdentity: browserAccess.BROWSER_USE_ACCESS_PIPE_PATH };
    const result = await sharedResume({
      desktopFeatureAvailability: { browserUseTinysky: true },
      appServerConnection: {
        hostConfig: { kind },
        getAuthenticatedPrincipal: async () => ({ executor: browserAccess.BROWSER_USE_ACCESS_EXECUTOR_ID ?? "test-identity" }),
      },
    });
    return result["mcp_servers.cua_repl"];
  };
}

test("official per-thread CUA overrides carry the trusted root when resuming chats", {
  skip: !process.env.CODEX_SIGNED_EXTRACTED_APP,
}, async () => {
  const chunks = signedChunks();
  const owners = chunks.filter(({ source }) => source.includes("cuaReplSurfaces:"));
  assert.equal(owners.length, 1, "Expected one chunk owning unified Computer Use");
  const source = owners[0].source;
  const patched = applyUnifiedComputerUsePatch(source);
  assert.notEqual(patched, source);
  assert.equal(applyUnifiedComputerUsePatch(patched), patched);
  assert.doesNotThrow(() => new vm.Script(patched));
  const builderStart = patched.search(new RegExp(
    `function ${IDENT}\\(\\{browserBackends:${IDENT},deferTools:${IDENT},` +
    `confirmationPolicyConfig:${IDENT}="\\{\\}",omitCuaConfirmationPolicyBySku:${IDENT},surfaces:`,
  ));
  const builderServices = only(owner(patched, builderStart),
    new RegExp(`\\[${IDENT}\\.(${IDENT})\\]:JSON\\.stringify\\(${IDENT}\\)`, "g"));
  const trustedServicesKey = trustedServicesConstant(chunks, builderServices[1]);
  assert.equal(trustedServicesKey, "NODE_REPL_TRUSTED_SERVICES");
  const resume = resumeHarness(patched, trustedServicesKey, chunks);
  for (const instructions of [true, false]) {
    for (const surfaces of [["computer"], ["browser"], ["browser", "computer"]]) {
      const cua = await resume({
        browserBackends: ["iab"], desktopFeatureAvailability: { deferCuaTools: false },
        cuaReplSurfaces: surfaces, codexLinuxCuaPluginRoot: "/trusted-plugin",
      }, { instructions });
      assert.equal(cua.enabled, true);
      assert.equal(cua.env.CUA_REPL_ENABLED_SURFACES, surfaces.join(","));
      assert.equal(cua.env.CUA_REPL_CONFIRMATION_POLICY_CONFIG, "{}");
      const native = surfaces.includes("computer");
      assert.equal(cua.env.CODEX_LINUX_CUA_HOST_SOCKET, native ? "/runtime/cua.sock" : undefined);
      assert.equal(cua.env.NODE_REPL_JS_BANNER, native ?
        'await import("@oai/cua/tinyskyAlt");await(await import("/trusted-plugin/scripts/native-client.mjs")).installLinuxComputerUse(cua);' :
        instructions ? 'await import("@oai/cua/tinyskyAlt");' : undefined);
      assert.equal(JSON.parse(cua.env.NODE_REPL_TRUSTED_SERVICES).sky,
        surfaces.includes("computer") ? "/trusted-plugin/scripts/native-service.mjs" : undefined);
      // Both the packaged instructions path and its ENOENT fallback keep the bridge.
      assert.equal(cua.env.NODE_REPL_TOOL_OVERRIDES != null, instructions);
    }
  }
  await assert.rejects(resume({
    browserBackends: ["iab"], desktopFeatureAvailability: { deferCuaTools: false }, cuaReplSurfaces: ["computer"],
  }), /Linux Computer Use trusted plugin root is unavailable/);
  const selection = {
    browserBackends: ["iab"], desktopFeatureAvailability: { deferCuaTools: false },
    cuaReplSurfaces: ["browser", "computer"], codexLinuxCuaPluginRoot: "/trusted-plugin",
  };
  for (const instructions of [true, false]) {
    for (const revision of ["first", "resumed"]) {
      const browserAccess = {
        BROWSER_USE_ACCESS_EXECUTOR_ID: `${revision}-executor`,
        BROWSER_USE_ACCESS_PIPE_PATH: `/${revision}/browser.sock`,
        BROWSER_USE_ACCESS_VERIFYING_IDENTITY: `${revision}-verification`,
      };
      const cua = await resume(selection, { instructions, browserAccess });
      for (const [key, value] of Object.entries(browserAccess)) assert.equal(cua.env[key], value);
      assert.equal(cua.env.CODEX_APP_SERVER_USE_LOCAL_DAEMON, undefined);
    }
  }
  assert.equal((await resume(selection, { enabled: false })).enabled, false);
  assert.equal((await resume(selection, { kind: "ssh" })).enabled, false);
});

test("official current split Computer Use publishes and propagates the verified plugin root", {
  skip: !process.env.CODEX_SIGNED_EXTRACTED_APP,
}, () => {
  const main = findMainProcessChunks(process.env.CODEX_SIGNED_EXTRACTED_APP);
  assert(main);
  const owners = main.chunks.map(name =>
    fs.readFileSync(path.join(main.buildDir, name), "utf8")
  ).filter(source => source.includes("cuaReplSurfaces:"));
  assert.equal(owners.length, 1);

  const source = owners[0];
  const patched = applyUnifiedComputerUsePatch(source);
  assert.notEqual(patched, source);
  assert.doesNotThrow(() => new vm.Script(patched));
  assert.equal(applyUnifiedComputerUsePatch(patched), patched);

  assert.match(patched,
    /\/\*codex-linux-current-unified-cua\*\/let codexLinuxCuaPlugin=[\w$]+&&"linux"===[\w$]+\.platform\?[\w$]+\.T\(\{marketplaceName:[\w$]+,marketplaces:[\w$]+,pluginName:[\w$]+\.jr\}\):null,codexLinuxCuaPluginRoot=codexLinuxCuaPlugin\?\.plugin\.installed\?/u);
  assert.match(patched,
    /computerUsePaths:[\w$]+\.paths,cuaReplSurfaces:[\w$]+,codexLinuxCuaPluginRoot:codexLinuxCuaPluginRoot\}/u);
  assert.match(patched,
    /function [\w$]+\(\{browserBackends:[\w$]+,deferTools:[\w$]+,confirmationPolicyConfig:[\w$]+="\{\}",omitCuaConfirmationPolicyBySku:[\w$]+,surfaces:[\w$]+,nodeRepl:[\w$]+,sharedPlugin:[\w$]+=!1,codexLinuxCuaPluginRoot\}\)\{/u);
  assert.match(patched,
    /\.sky="linux"===process\.platform\?require\("node:path"\)\.join\(codexLinuxCuaPluginRoot,"scripts","native-service\.mjs"\):"@oai\/sky\/service"/u);
  assert.match(patched,
    /NODE_REPL_JS_BANNER:'await import\("@oai\/cua\/tinyskyAlt"\);await\(await import\('\+JSON\.stringify\(require\("node:path"\)\.join\(codexLinuxCuaPluginRoot,"scripts","native-client\.mjs"\)\)\+'\)\)\.installLinuxComputerUse\(cua\);'/u);
  assert.match(patched,
    /sharedPlugin:!0,codexLinuxCuaPluginRoot:[\w$]+\}\)/u);
  const sharedPluginOwners = [...patched.matchAll(new RegExp(
    `async function (?<sync>[\\w$]+)\\((?<pluginRoot>[\\w$]+),(?<options>[\\w$]+),(?<finalRoot>[\\w$]+)=\\k<pluginRoot>\\)\\{` +
      `[\\s\\S]{0,2000}?[\\w$]+(?:\\(\\))?\\.join\\(\\k<pluginRoot>,"\\.mcp\\.json"\\)` +
      `[\\s\\S]{0,2000}?[\\w$]+\\(\\{\\.\\.\\.\\k<options>,sharedPlugin:!0,` +
      `codexLinuxCuaPluginRoot:\\k<finalRoot>\\}\\)`, "gu"))];
  assert.equal(sharedPluginOwners.length, 1);
  assert.notEqual(sharedPluginOwners[0].groups.pluginRoot, sharedPluginOwners[0].groups.options);
  const sync = escapeRegExp(sharedPluginOwners[0].groups.sync);
  assert.match(patched, new RegExp(
    String.raw`await ${sync}\((?<staged>[\w$]+),[\w$]+,(?<final>[\w$]+)\)/\*codexLinuxUnifiedCuaExecutor\*/,await \(0,[\w$]+\.rename\)\(\k<staged>,\k<final>\)`, "u"));
  assert.match(patched,
    /nodeRepl:[\w$]+,codexLinuxCuaPluginRoot:[\w$]+\.codexLinuxCuaPluginRoot\}\)/u);
  assert.doesNotMatch(patched, /codexLinuxCuaContext/u);

  for (const drifted of [
    patched.replace('"scripts","native-service.mjs"', '"scripts","changed-service.mjs"'),
    patched.replace(
      `sharedPlugin:!0,codexLinuxCuaPluginRoot:${sharedPluginOwners[0].groups.finalRoot}})`,
      `sharedPlugin:!0,codexLinuxCuaPluginRoot:${sharedPluginOwners[0].groups.options}})`,
    ),
    patched.replace(/,codexLinuxCuaPluginRoot:[\w$]+\.codexLinuxCuaPluginRoot\}\)/u, "})"),
  ]) {
    assert.notEqual(drifted, patched);
    assert.throws(() => applyUnifiedComputerUsePatch(drifted), /contract drift/u);
  }
});

"use strict";

const { escapeRegExp, findMatchingBrace } = require("../../scripts/patches/lib/minified-js.js");
const { rspackChunkFactories } = require("./rspack-factories.js");
const IDENT = "[A-Za-z_$][\\w$]*";
const MARKER = "codexLinuxSyncAutomationPluginBeforeResume";
const SYNC_NAME = "codexLinuxSyncInstalledAutomationPlugin";
const MEMBER = `${IDENT}\\.${IDENT}`;
const VERSION_CHECK = `(?:\\(0,${MEMBER}\\)|${MEMBER})\\(\\2\\.appServerVersion,"pluginMcpConfigOverrides"\\)`;
const PREPARE = new RegExp(
  `async function (${IDENT})\\((${IDENT})\\)\\{if\\("local"!==\\2\\.hostConfig\\.kind\\|\\|(${VERSION_CHECK})\\)return\\{\\};` +
    `let (${IDENT})=await (${IDENT})\\(`, "gu",
);
const PATCHED_PREPARE = new RegExp(
  `async function (${IDENT})\\((${IDENT})\\)\\{if\\("local"!==\\2\\.hostConfig\\.kind\\)return\\{\\};` +
    `await (${IDENT})\\(\\2\\);/\\*${MARKER}\\*/if\\((${VERSION_CHECK})\\)return\\{\\};` +
    `let (${IDENT})=await (${IDENT})\\(`, "gu",
);
const SPLIT_PREPARE = new RegExp(PREPARE.source.replace(`async function (${IDENT})`, `(${IDENT}):async function`), "gu");
const PATCHED_SPLIT_PREPARE = new RegExp(
  PATCHED_PREPARE.source.replace(`async function (${IDENT})`, `(${IDENT}):async function`), "gu",
);

function synchronizationOwner(source, builder) {
  const prefix = new RegExp(
    `async function (${IDENT})\\((${IDENT})\\)\\{let\\{appServerConnection:(${IDENT})\\}=\\2;` +
      `if\\("local"!==\\3\\.hostConfig\\.kind\\)return;`, "gu",
  );
  const owners = [...source.matchAll(prefix)].filter(match => {
    const open = source.indexOf("{", match.index);
    const close = findMatchingBrace(source, open);
    if (close === -1) return false;
    const body = source.slice(open, close + 1);
    return body.includes(`${builder}({useWsl:`) &&
      body.includes("JSON.stringify({mcpServers:{codex_app:") &&
      body.includes('".mcp.json"') &&
      body.includes(`${match[3]}.sendAppServerRequest("config/batchWrite",{edits:[]`);
  });
  return owners.length === 1 ? owners[0][1] : null;
}

function prepareCallers(source, name, patched) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const calls = new RegExp(
    `await ${escapedName}\\(\\{hostConfig:(${IDENT}(?:\\.hostConfig)?),` +
      `appServerVersion:(${IDENT})\\.appServerVersion${patched ? ",appServerConnection:\\2" : ""}\\}\\)`, "gu",
  );
  const matches = [...source.matchAll(calls)];
  if (matches.length !== 2) throw new Error("Automation plugin synchronization patch did not match both Desktop callers");
  if (patched) return source;
  return source.replace(calls, (_match, host, client) =>
    `await ${name}({hostConfig:${host},appServerVersion:${client}.appServerVersion,appServerConnection:${client}})`);
}

function inlineSynchronizationOwners(source, builder) {
  const pattern = new RegExp(`async function\\((${IDENT})\\)\\{let\\{appServerConnection:(${IDENT})\\}=\\1;if\\("local"!==\\2\\.hostConfig\\.kind\\)return;`, "gu");
  return [...source.matchAll(pattern)].flatMap(match => {
    const open = source.indexOf("{", match.index), close = findMatchingBrace(source, open);
    if (close < 0) return [];
    const body = source.slice(open, close + 1);
    return body.includes(`${builder}({useWsl:`) && body.includes("JSON.stringify({mcpServers:{codex_app:") &&
      body.includes('".mcp.json"') && body.includes(`${match[2]}.sendAppServerRequest("config/batchWrite",{edits:[]`)
      ? [{ start: match.index, end: close + 1, text: source.slice(match.index, close + 1) }] : [];
  });
}

function nameInlineSynchronization(source, builder, before) {
  const owners = inlineSynchronizationOwners(source, builder);
  if (owners.length !== 1 || source.includes(SYNC_NAME)) return source;
  const owner = owners[0];
  const definition = owner.text.replace("async function(", `async function ${SYNC_NAME}(`);
  const edits = [{ start: owner.start, end: owner.end, text: SYNC_NAME }, { start: before, end: before, text: definition }];
  for (const edit of edits.sort((a,b) => b.start-a.start)) source = source.slice(0, edit.start)+edit.text+source.slice(edit.end);
  return source;
}

function applySplitExportSyncPatch(source, prepares, patched, fail) {
  if (prepares.length !== 1 || (patched && source.split(MARKER).length !== 2)) fail();
  const [prepare] = prepares;
  const [exportName, argument] = prepare.slice(1);
  const builder = prepare[patched ? 6 : 5];
  const factories = rspackChunkFactories(source);
  const owner = factories.find(({ open, close }) => open < prepare.index && prepare.index < close);
  if (owner?.require == null) fail();
  const beforePrepare = source.slice(owner.open, prepare.index);
  const exportMaps = [...beforePrepare.matchAll(new RegExp(
    `${escapeRegExp(owner.require)}\\.d\\(${escapeRegExp(owner.exports)},\\{\\},\\{`, "gu",
  ))];
  if (exportMaps.length !== 1) fail();
  const map = exportMaps[0];
  const mapStart = owner.open + map.index;
  const mapOpen = mapStart + map[0].length - 1;
  const mapClose = findMatchingBrace(source, mapOpen);
  if (mapClose < prepare.index || mapClose >= owner.close) fail();
  const exportBody = source.slice(mapOpen + 1, mapClose);

  const callers = factories.flatMap(factory => {
    if (factory.require == null || factory === owner) return [];
    const body = source.slice(factory.open, factory.close);
    const imports = [...body.matchAll(new RegExp(
      `(?:let |const |var |,)(${IDENT})=${escapeRegExp(factory.require)}\\(${escapeRegExp(owner.moduleId)}\\)(?=[,;])`, "gu",
    ))];
    return imports.flatMap(([, alias]) => {
      const name = `${alias}.${exportName}`;
      return body.includes(`await ${name}({hostConfig:`) ? [{ factory, body, name }] : [];
    });
  });
  if (callers.length !== 1) fail();
  const [{ factory, body, name }] = callers;
  const patchedCallers = prepareCallers(body, name, patched);

  if (patched) {
    const definition = source.slice(owner.open, mapStart);
    if (prepare[3] !== SYNC_NAME || synchronizationOwner(definition, builder) !== SYNC_NAME ||
        [...exportBody.matchAll(new RegExp(`(?:^|,)${IDENT}:${SYNC_NAME}(?=,|$)`, "gu"))].length !== 1) fail();
    return source;
  }

  // Hoist the implementation inside its factory, keeping the original export.
  const synchronizations = inlineSynchronizationOwners(exportBody, builder);
  if (synchronizations.length !== 1 || source.includes(SYNC_NAME)) fail();
  const [sync] = synchronizations;
  if (!new RegExp(`(?:^|,)${IDENT}:$`, "u").test(exportBody.slice(0, sync.start)) ||
      !/^(?:,|$)/u.test(exportBody.slice(sync.end))) fail();
  const definition = sync.text.replace("async function(", `async function ${SYNC_NAME}(`);
  const [, , , versionCheck, config] = prepare;
  const replacement = `${exportName}:async function(${argument}){if("local"!==${argument}.hostConfig.kind)return{};` +
    `await ${SYNC_NAME}(${argument});/*${MARKER}*/if(${versionCheck})return{};let ${config}=await ${builder}(`;
  const edits = [
    { start: mapStart, end: mapStart, text: definition },
    { start: mapOpen + 1 + sync.start, end: mapOpen + 1 + sync.end, text: SYNC_NAME },
    { start: prepare.index, end: prepare.index + prepare[0].length, text: replacement },
    { start: factory.open, end: factory.close, text: patchedCallers },
  ];
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}

function applyAutomationPluginSyncPatch(source) {
  if (!source.includes("pluginMcpConfigOverrides") && !source.includes(MARKER)) return source;
  const fail = () => { throw new Error("Automation plugin synchronization patch did not match the current bundle exactly once"); };
  const hasMarker = source.includes(MARKER);
  const split = [...source.matchAll(hasMarker ? PATCHED_SPLIT_PREPARE : SPLIT_PREPARE)];
  if (split.length !== 0) return applySplitExportSyncPatch(source, split, hasMarker, fail);
  if (source.includes(MARKER)) {
    const matches = [...source.matchAll(PATCHED_PREPARE)];
    if (source.split(MARKER).length !== 2 || matches.length !== 1 ||
        synchronizationOwner(source, matches[0][6]) !== matches[0][3]) fail();
    return prepareCallers(source, matches[0][1], true);
  }
  let matches = [...source.matchAll(PREPARE)];
  if (matches.length !== 1) fail();
  source = nameInlineSynchronization(source, matches[0][5], matches[0].index);
  matches = [...source.matchAll(PREPARE)];
  const [match] = matches;
  const [, name, argument, versionCheck, config, builder] = match;
  const sync = synchronizationOwner(source, builder);
  if (sync == null) fail();
  const replacement = `async function ${name}(${argument}){if("local"!==${argument}.hostConfig.kind)return{};` +
    `await ${sync}(${argument});/*${MARKER}*/if(${versionCheck})return{};let ${config}=await ${builder}(`;
  const patched = source.slice(0, match.index) + replacement + source.slice(match.index + match[0].length);
  return prepareCallers(patched, name, false);
}

module.exports = { applyAutomationPluginSyncPatch };

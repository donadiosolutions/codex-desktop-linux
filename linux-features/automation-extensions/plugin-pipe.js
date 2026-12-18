"use strict";

const { escapeRegExp, findMatchingBrace } = require("../../scripts/patches/lib/minified-js.js");
const { applyAutomationPluginSyncPatch } = require("./plugin-sync.js");
const { rspackChunkFactories } = require("./rspack-factories.js");

const IDENT = "[A-Za-z_$][\\w$]*";
const MARKER = "codexLinuxForwardAutomationPipe";
const PIPE_NAME = "CODEX_APP_TOOLS_PIPE_PATH";
const CONFIG_FUNCTION = new RegExp(
  `async function ${IDENT}\\(\\{useWsl:${IDENT},(?:nativeNodeSource:${IDENT},)?` +
    `resourcesPath:${IDENT}=process\\.resourcesPath\\}\\)\\{` +
    `if\\(!process\\.env\\[(?<pipe>${IDENT})(?:\\.(?<exportName>${IDENT}))?\\]\\)return ${IDENT}\\("missing-pipe"\\);`, "gu",
);

function hasPipeDefinition(source, match, factories) {
  const { pipe, exportName } = match.groups;
  if (exportName == null) {
    const declaration = new RegExp(`(?:let |var |const |,)${escapeRegExp(pipe)}="${PIPE_NAME}"(?=[,;])`, "gu");
    return [...source.matchAll(declaration)].length === 1;
  }
  const owner = factories.find(({ open, close }) => open < match.index && match.index < close);
  if (owner?.require == null) return false;
  const ownerPrefix = source.slice(owner.open, match.index);
  const imports = [...ownerPrefix.matchAll(new RegExp(
    `(?:let |var |const |,)${escapeRegExp(pipe)}=${escapeRegExp(owner.require)}\\((\\d+)\\)(?=[,;])`, "gu",
  ))];
  if (imports.length !== 1) return false;
  const module = factories.find(({ moduleId }) => moduleId === imports[0][1]);
  if (module?.require == null) return false;
  const exportMap = new RegExp(
    `${escapeRegExp(module.require)}\\.d\\(${escapeRegExp(module.exports)},\\{\\},\\{([^{}]*)\\}\\)`, "gu",
  );
  const definitions = [...source.slice(module.open, module.close).matchAll(exportMap)];
  const entry = new RegExp(`(?:^|,)${escapeRegExp(exportName)}:"${PIPE_NAME}"(?=,|$)`, "gu");
  return definitions.length === 1 && [...definitions[0][1].matchAll(entry)].length === 1;
}

function findPipeContracts(source, patched) {
  const matches = [...source.matchAll(CONFIG_FUNCTION)];
  const factories = matches.some(({ groups }) => groups.exportName != null) ? rspackChunkFactories(source) : [];
  const targets = [];
  for (const match of matches) {
    if (!hasPipeDefinition(source, match, factories)) continue;
    const { pipe, exportName } = match.groups;
    const pipeExpression = exportName == null ? pipe : `${pipe}.${exportName}`;
    const open = match.index + match[0].lastIndexOf("{");
    const close = findMatchingBrace(source, open);
    if (close === -1) continue;
    const body = source.slice(open, close + 1);
    const servers = [...body.matchAll(new RegExp(`mcpServers:\\{codex_app:(${IDENT})\\}\\}=`, "gu"))];
    if (servers.length !== 1) continue;
    const server = servers[0][1];
    const insertion = `{...${server}.env,${PIPE_NAME}:process.env[${pipeExpression}]/*${MARKER}*/}`;
    const original = `${server}.env??{}`;
    const value = patched ? insertion : original;
    const environments = [...body.matchAll(new RegExp(
      `,(${IDENT})=${escapeRegExp(value)}(?=[;,])`, "gu",
    ))];
    if (environments.length !== 1 || !body.includes(`env:${environments[0][1]}}`)) continue;
    const start = open + environments[0].index + environments[0][0].length - value.length;
    targets.push({ start, original, replacement: insertion });
  }
  return targets;
}

function applyAutomationPluginPipeForwardPatch(source) {
  const markerCount = source.split(MARKER).length - 1;
  if (markerCount !== 0) {
    if (markerCount === 1 && findPipeContracts(source, true).length === 1 && findPipeContracts(source, false).length === 0) return source;
    throw new Error("Automation plugin pipe patch did not match the current bundle exactly once");
  }
  const targets = findPipeContracts(source, false);
  if (targets.length !== 1) throw new Error("Automation plugin pipe patch did not match the current bundle exactly once");
  const { start, original, replacement } = targets[0];
  return source.slice(0, start) + replacement + source.slice(start + original.length);
}

function applyAutomationPluginPipePatch(source) {
  return applyAutomationPluginSyncPatch(applyAutomationPluginPipeForwardPatch(source));
}

module.exports = { applyAutomationPluginPipePatch };

"use strict";

const { escapeRegExp, findMatchingBrace } = require("../../scripts/patches/lib/minified-js.js");

const IDENT = "[A-Za-z_$][\\w$]*";
const MEMBER = `${IDENT}\\.${IDENT}`;
const OBSERVABLE_AUTOMATION_VIEW_MARKER = "codexLinuxObservableAutomationView";

const AUTOMATION_OUTPUT_HELPER = new RegExp(
  String.raw`function (${IDENT})\((${IDENT})\)\{return\{contentItems:\[\{type:"inputText",text:null==\2\?"Rendered automation card in the app\.":` +
  String.raw`(?<view>\2\.mode==="view"\?\2\.viewStatus==="not_found"\?"Automation does not exist in the app\.":"Read automation from the app\.":)?` +
  String.raw`(?<create>"create"===\2\.mode\?"Created automation in the app\.(?:[^"\\\r\n]|\\.)*"):"update"===\2\.mode\?"Updated automation in the app\.":` +
  String.raw`"not_found"!==\2\.deleteStatus\?"Deleted automation in the app\.":"Automation already does not exist in the app\."\},` +
  String.raw`\.\.\.null==\2\?\[\]:\[\{type:"inputText",text:JSON\.stringify\(\2\)\}\]\],success:!0\}\}`, "gu",
);
const CURRENT_DELETE_HANDLER = new RegExp(
  `if\\("delete"===(?<argument>${IDENT})\\.mode\\)\\{let (?<id>${IDENT})=\\k<argument>\\.id\\?\\?"";try\\{let` +
  `(?:\\{item:${IDENT},status:${IDENT},success:${IDENT}\\}| (?<deletion>${IDENT}))` +
  `=await (?<host>${IDENT})\\.delete\\(\\{id:\\k<id>\\}\\);`, "gu",
);
const CURRENT_PRIVATE_STORE_DELETE_METHOD = new RegExp(
  `async delete\\(\\{id:(${IDENT})\\}\\)\\{return this\\.#(${IDENT})\\(\\1,null\\)\\}` +
  `async #\\2\\((${IDENT}),(${IDENT})\\)\\{\\4\\?\\.assertCurrent\\(\\);` +
  `let\\{item:(${IDENT}),status:(${IDENT})\\}=this\\.habitatAutomationsService\\?await this\\.habitatAutomationsService\\.delete\\(\\3\\):` +
  `\\{item:(?:(?<legacyRead>\\(0,(?<legacyStore>${IDENT})\\.${IDENT}\\)\\(\\3\\)),status:\\(0,\\k<legacyStore>\\.${IDENT}\\)\\(\\3\\)|` +
  `(?<asyncRead>await (?<storage>${IDENT}\\.${IDENT}\\.automations)\\.getAutomation\\(\\3\\)),status:await \\k<storage>\\.deleteAutomation\\(\\3\\))\\},`, "gu",
);
const STORE_VIEW_METHOD = new RegExp(
  `async view\\(\\{id:(${IDENT})\\}\\)\\{return\\{item:((?:await ${IDENT}\\.${IDENT}\\.automations\\.getAutomation|${IDENT}\\.${IDENT})\\(\\1\\))\\}\\}`,
  "gu",
);
const CLASS_OPEN = new RegExp(
  `class (${IDENT})(?: extends ${IDENT}\\.${IDENT})?\\{`,
  "gu",
);

function findMatchingParenthesis(source, openIndex) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (quote != null) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function enclosingHandler(source, index) {
  const prefixes = [...source.slice(0, index + 1).matchAll(
    new RegExp(`async function (${IDENT})\\((${IDENT}),`, "gu"),
  )];
  const prefix = prefixes.at(-1);
  if (prefix == null) return null;
  const parametersOpen = source.indexOf("(", prefix.index);
  const parametersClose = findMatchingParenthesis(source, parametersOpen);
  const open = parametersClose + 1;
  const close = findMatchingBrace(source, open);
  if (parametersOpen === -1 || parametersClose === -1 || source[open] !== "{" || close < index) {
    return null;
  }
  return {
    name: prefix[1],
    host: prefix[2],
    open,
    close,
    source: source.slice(prefix.index, close + 1),
  };
}

function enclosingClass(source, index) {
  const openings = [...source.slice(0, index + 1).matchAll(new RegExp(CLASS_OPEN.source, "gu"))];
  for (const opening of openings.reverse()) {
    const open = source.indexOf("{", opening.index);
    const close = findMatchingBrace(source, open);
    if (open !== -1 && close >= index) {
      return {
        name: opening[1],
        open,
        close,
        source: source.slice(opening.index, close + 1),
      };
    }
  }
  return null;
}

// The signed host rejects migrated writes before invoking the shared handler.
const MIGRATION_MESSAGE = String.raw`(?:"Local automation changes must use the Automations app after migration consent\."|null!=this\.habitatAutomationsService\.getMigrationOwner\(\)\?"No change was saved\. Sync is complete\.[^"]*":"No change was saved\. Sync hasn[^"]*")`;

const MIGRATION_CHECK = String.raw`this\.habitatAutomationsService\?\.isLocalMigrationActive\(\)\?`;
const inlineErrorResponse = text =>
  String.raw`Promise\.resolve\(\{response:\{success:!1,contentItems:\[\{type:"inputText",text:${text}\}\]\}\}\):`;
const LOCAL_UPDATE_GUARDS =
  `(?:${inlineErrorResponse(String.raw`"Automations are only supported for local threads\."`)}` +
  `${MIGRATION_CHECK}${inlineErrorResponse(MIGRATION_MESSAGE)}|` +
  `Promise\\.resolve\\(\\{response:(?<guardFormatter>${MEMBER})\\("unsupportedHost"\\)\\}\\):` +
  `${MIGRATION_CHECK}Promise\\.resolve\\(\\{response:\\k<guardFormatter>\\(` +
  String.raw`null!=this\.habitatAutomationsService\.getMigrationOwner\(\)\?"syncComplete":"syncPending"\)\}\):)`;

function classDelegatesToHandler(classContract, handlerName) {
  const currentDelegation = new RegExp(
    `executeUpdateTool\\((${IDENT})\\)\\{return this\\.#(${IDENT})\\(\\1,this\\)\\}` +
    `[\\s\\S]*?#\\2\\((${IDENT}),(${IDENT})\\)\\{return(?: \\3\\.hostId!==${IDENT}\\.${IDENT}|"local"!==\\3\\.hostId)\\?` +
    LOCAL_UPDATE_GUARDS +
    `${escapeRegExp(handlerName)}\\(\\4,\\3(?:,|\\))`, "u",
  );
  return currentDelegation.test(classContract.source);
}

function linkedStoreContract(source, storeMatches, handlerName) {
  const linked = storeMatches.flatMap((store) => {
    const owner = enclosingClass(source, store.index);
    return owner != null && classDelegatesToHandler(owner, handlerName) ? [{ store, owner }] : [];
  });
  return linked.length === 1 ? linked[0] : null;
}

function occursExactlyOnce(source, value) {
  return source.indexOf(value) !== -1 && source.indexOf(value) === source.lastIndexOf(value);
}

function observableViewBranch(argumentValue, host, outputFunction) {
  return `if(${argumentValue}.mode===\`view\`){let codexLinuxAutomationViewId=${argumentValue}.id??\`\`;try{` +
    `let{item:codexLinuxAutomationViewItem}=await ${host}.view({id:codexLinuxAutomationViewId}),` +
    "codexLinuxAutomationViewResult={automationId:codexLinuxAutomationViewId,mode:`view`," +
    "viewStatus:codexLinuxAutomationViewItem==null?`not_found`:`found`," +
    "status:codexLinuxAutomationViewItem?.status??null," +
    "snapshot:codexLinuxAutomationViewItem==null?null:{kind:codexLinuxAutomationViewItem.kind," +
    "name:codexLinuxAutomationViewItem.name,prompt:codexLinuxAutomationViewItem.prompt," +
    "rrule:codexLinuxAutomationViewItem.rrule,status:codexLinuxAutomationViewItem.status}};" +
    `return{response:${outputFunction}(codexLinuxAutomationViewResult)}}catch{return{response:{contentItems:` +
    "[{type:`inputText`,text:`Failed to view automation.`}],success:!1}}}" +
    `}/*${OBSERVABLE_AUTOMATION_VIEW_MARKER}*/`;
}

function observableViewMethod(storeId, readExpression) {
  return `async view({id:${storeId}}){return{item:${readExpression}}}`;
}

// The imported formatter intentionally reduces successful mutations to id and
// status. Format view results separately so the snapshot survives, while
// upstream retains its device-only and Page attachment instructions.
const IMPORTED_VIEW_FORMATTER = '(value=>({contentItems:[{type:"inputText",text:value.viewStatus==="not_found"?' +
  '"Automation does not exist in the app.":"Read automation from the app."},' +
  '{type:"inputText",text:JSON.stringify(value)}],success:!0}))';

function importedFormatterContract(handler) {
  const calls = [...handler.source.matchAll(new RegExp(
    `return\\{response:(\\(0,${MEMBER}\\)|${MEMBER})\\(\\)\\}`, "gu",
  ))];
  if (calls.length !== 1) return false;
  const formatter = calls[0][1];
  const deleteBranches = [...handler.source.matchAll(CURRENT_DELETE_HANDLER)];
  const writeCall = new RegExp(`${escapeRegExp(formatter)}\\(\\{mode:${IDENT}\\.mode,item:${IDENT}\\}\\)`, "u");
  if (deleteBranches.length !== 1 || !writeCall.test(handler.source)) return false;
  const { id, deletion } = deleteBranches[0].groups;
  return deletion == null
    ? handler.source.includes(`${formatter}({automationId:${id},mode:"delete",`)
    : handler.source.includes(`${formatter}({mode:"delete",id:${id},deletion:${deletion}}),` +
      `mutation:{mode:"delete",id:${id},item:${deletion}.item,status:${deletion}.status}`);
}

function currentAutomationViewContract(source) {
  const outputMatches = [...source.matchAll(AUTOMATION_OUTPUT_HELPER)];
  const handlerMatches = [...source.matchAll(new RegExp(CURRENT_DELETE_HANDLER.source, "gu"))];
  const storeMatches = [...source.matchAll(new RegExp(CURRENT_PRIVATE_STORE_DELETE_METHOD.source, "gu"))];
  if (outputMatches.length > 1 || handlerMatches.length !== 1 || storeMatches.length === 0) {
    return null;
  }

  const output = outputMatches[0];
  if (output?.groups.view != null) return null;
  const handlerMatch = handlerMatches[0];
  const handler = enclosingHandler(source, handlerMatch.index);
  if (handler == null || handler.host !== handlerMatch.groups.host) return null;
  if (output ? !handler.source.includes(`return{response:${output[1]}()}`) : !importedFormatterContract(handler)) return null;
  const linkedStore = linkedStoreContract(source, storeMatches, handler.name);
  if (linkedStore == null) return null;

  return { output, handler: handlerMatch, linkedStore };
}

function patchedAutomationViewContract(source) {
  if (source.split(OBSERVABLE_AUTOMATION_VIEW_MARKER).length !== 2) return null;
  const outputMatches = [...source.matchAll(AUTOMATION_OUTPUT_HELPER)];
  const storeMatches = [...source.matchAll(new RegExp(STORE_VIEW_METHOD.source, "gu"))];
  if (outputMatches.length > 1 || storeMatches.length === 0) return null;
  const output = outputMatches[0];
  if (output && output.groups.view == null) return null;

  const markerIndex = source.indexOf(OBSERVABLE_AUTOMATION_VIEW_MARKER);
  const handler = enclosingHandler(source, markerIndex);
  if (handler == null || (!output && !importedFormatterContract(handler))) return null;
  const viewBranch = new RegExp(
    `if\\((${IDENT})\\.mode===\`view\`\\)\\{let codexLinuxAutomationViewId=\\1\\.id\\?\\?\`\`;try\\{` +
      `let\\{item:codexLinuxAutomationViewItem\\}=await (${IDENT})\\.view\\(\\{id:codexLinuxAutomationViewId\\}\\)`,
    "u",
  ).exec(handler.source);
  if (viewBranch == null || viewBranch[2] !== handler.host) return null;
  const expectedBranch = observableViewBranch(viewBranch[1], viewBranch[2], output?.[1] ?? IMPORTED_VIEW_FORMATTER);
  if (!occursExactlyOnce(handler.source, expectedBranch)) return null;
  const linkedStore = linkedStoreContract(source, storeMatches, handler.name);
  if (linkedStore == null) return null;
  if (linkedStore.store[0] !== observableViewMethod(
    linkedStore.store[1],
    linkedStore.store[2],
  )) {
    return null;
  }
  if (linkedStore.owner.source.includes("executeNativeUpdateTool=")) {
    const nativeViews = [...linkedStore.owner.source.matchAll(new RegExp(
      `view:\\(\\{id:(${IDENT})\\}\\)=>\\((${IDENT})\\.assertCurrent\\(\\),this\\.view\\(\\{id:\\1\\}\\)\\)`, "gu",
    ))];
    if (nativeViews.length !== 1) return null;
  }
  return { output, handler, linkedStore };
}

function nameInlineViewHandler(source) {
  if (source.includes(OBSERVABLE_AUTOMATION_VIEW_MARKER)) return source;
  const handlers = [...source.matchAll(new RegExp(CURRENT_DELETE_HANDLER.source, "gu"))];
  if (handlers.length !== 1) return source;
  const owner = enclosingClass(source, handlers[0].index);
  if (owner == null) return source;
  const candidates = [...source.slice(owner.open, handlers[0].index).matchAll(/async function\(/gu)].filter(match => {
    const parameters = owner.open + match.index + "async function".length;
    const close = findMatchingParenthesis(source, parameters);
    return close >= 0 && findMatchingBrace(source, close + 1) > handlers[0].index;
  });
  if (candidates.length !== 1 || source.includes("codexLinuxInlineAutomationUpdate")) return source;
  const start = owner.open + candidates[0].index;
  const parameters = source.indexOf("(", start), closeParameters = findMatchingParenthesis(source, parameters);
  const open = closeParameters + 1, end = findMatchingBrace(source, open);
  if (closeParameters < 0 || end < handlers[0].index || end >= owner.close || source[open] !== "{") return source;
  const text = source.slice(start, end + 1), name = "codexLinuxInlineAutomationUpdate";
  // Extract only the handler behind the unchanged local-host and migration guards.
  const prefix = source.slice(owner.open, start);
  if (!new RegExp(`${LOCAL_UPDATE_GUARDS}$`, "u").test(prefix)) return source;
  const declaration = text.replace("async function(", `async function ${name}(`);
  const classStart = source.lastIndexOf(`class ${owner.name}`, owner.open);
  return source.slice(0, classStart) + declaration + source.slice(classStart, start) + name + source.slice(end + 1);
}

function matchesObservableAutomationViewContract(source) {
  source = nameInlineViewHandler(source);
  return patchedAutomationViewContract(source) != null || currentAutomationViewContract(source) != null;
}

function applyObservableAutomationViewPatch(source) {
  source = nameInlineViewHandler(source);
  if (patchedAutomationViewContract(source) != null) return source;
  const contract = currentAutomationViewContract(source);
  if (contract == null) {
    throw new Error("Observable automation view contract did not match the current or patched bundle");
  }

  const outputFunction = contract.output?.[1] ?? IMPORTED_VIEW_FORMATTER;
  if (contract.output) {
    const outputValue = contract.output[2];
    const viewText = `${outputValue}.mode==="view"?${outputValue}.viewStatus==="not_found"?` +
      '"Automation does not exist in the app.":"Read automation from the app.":';
    const replacement = contract.output[0].replace(contract.output.groups.create, create => viewText + create);
    source = source.replace(contract.output[0], () => replacement);
  }

  const { argument: argumentValue, host } = contract.handler.groups;
  const viewBranch = observableViewBranch(argumentValue, host, outputFunction);

  const store = contract.linkedStore.store;
  const { asyncRead, legacyRead } = store.groups;
  const readExpression = asyncRead ?? legacyRead.replace(/^\(0,([^)]*)\)/u, "$1");
  const viewMethod = observableViewMethod(store[3], readExpression);

  let patched = source
    .replace(contract.handler[0], viewBranch + contract.handler[0])
    .replace(contract.linkedStore.store[0], viewMethod + contract.linkedStore.store[0]);
  {
    const nativeDelete = new RegExp(`delete:\\(\\{id:(${IDENT})\\}\\)=>this\\.#${contract.linkedStore.store[2]}\\(\\1,(${IDENT})\\)`, "gu");
    const delegates = [...contract.linkedStore.owner.source.matchAll(nativeDelete)];
    if (delegates.length !== 1) throw new Error("Observable automation native view delegate is ambiguous");
    const delegate = delegates[0];
    patched = patched.replace(delegate[0], `${delegate[0]},view:({id:${delegate[1]}})=>(${delegate[2]}.assertCurrent(),this.view({id:${delegate[1]}}))`);
  }
  if (patchedAutomationViewContract(patched) == null) {
    throw new Error("Observable automation view patch did not produce the complete contract");
  }
  return patched;
}

module.exports = {
  applyObservableAutomationViewPatch,
  matchesObservableAutomationViewContract,
};

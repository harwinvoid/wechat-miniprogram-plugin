import fs from 'node:fs';
import path from 'node:path';
import {
  REGEX_PREV_CHARS,
  REGEX_PREV_WORDS,
  buildLineIndex,
  lineFromIndex as getLine,
  sanitizeJsSource,
  stripWxmlComments,
} from './text-utils.mjs';

const DEFAULT_TARO_BASE_LEVEL = 16;
const MIN_BASE_LEVEL = 1;
const MAX_BASE_LEVEL = 64;

const NON_DOM_WXML_TAGS = new Set(['block', 'template', 'wxs', 'import', 'include', 'slot']);
const VUE_VOID_TAGS = new Set([
  'br',
  'hr',
  'img',
  'input',
  'meta',
  'link',
  'source',
  'track',
  'wbr',
  'area',
  'base',
  'col',
  'embed',
  'param',
]);
const JSX_FRAGMENT_TAGS = new Set(['', 'Fragment', 'React.Fragment', 'Block']);
const INLINE_LEAF_TAGS = new Set(['text', 'Text', 'image', 'Image', 'icon', 'Icon']);
const TARO_BUILTIN_TAGS = new Set([
  'View',
  'Text',
  'Image',
  'ScrollView',
  'Swiper',
  'SwiperItem',
  'MovableArea',
  'MovableView',
  'CoverView',
  'CoverImage',
  'Icon',
  'Progress',
  'RichText',
  'Button',
  'Checkbox',
  'CheckboxGroup',
  'Editor',
  'Form',
  'Input',
  'Label',
  'Picker',
  'PickerView',
  'PickerViewColumn',
  'Radio',
  'RadioGroup',
  'Slider',
  'Switch',
  'Textarea',
  'Navigator',
  'FunctionalPageNavigator',
  'Audio',
  'Camera',
  'LivePlayer',
  'LivePusher',
  'Video',
  'Map',
  'Canvas',
  'WebView',
  'Ad',
  'OfficialAccount',
  'OpenData',
  'PageContainer',
  'RootPortal',
  'ShareElement',
  'KeyboardAccessory',
  'MatchMedia',
  'PageMeta',
  'NavigationBar',
  'CustomWrapper',
  'Slot',
  'NativeSlot',
  'Block',
  'Fragment',
]);

const EXPR_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'else',
  'do',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'export',
]);
const CONTROL_HEADER_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const BARREL_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

function extractBaseLevelFromConfig(raw) {
  const noComments = sanitizeJsSource(raw, { blankStrings: false });
  const len = noComments.length;
  let i = 0;

  while (i < len) {
    const ch = noComments[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      const start = i + 1;
      i += 1;
      while (i < len) {
        if (noComments[i] === '\\') {
          i += 2;
          continue;
        }
        if (noComments[i] === q) break;
        i += 1;
      }
      const strVal = noComments.slice(start, i);
      if (i < len) i += 1;
      if (strVal === 'baseLevel') {
        let j = i;
        while (j < len && /\s/.test(noComments[j])) j += 1;
        if (noComments[j] === ':') {
          j += 1;
          while (j < len && /\s/.test(noComments[j])) j += 1;
          const numMatch = /^(\d+)\b/.exec(noComments.slice(j, j + 16));
          if (numMatch) {
            const val = Number(numMatch[1]);
            if (Number.isInteger(val) && val >= MIN_BASE_LEVEL && val <= MAX_BASE_LEVEL) return val;
          }
        }
      }
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(noComments[i])) i += 1;
      const word = noComments.slice(start, i);
      if (word === 'baseLevel') {
        const prevChar = start > 0 ? noComments[start - 1] : '';
        if (prevChar !== '$' && prevChar !== '_') {
          let j = i;
          while (j < len && /\s/.test(noComments[j])) j += 1;
          if (noComments[j] === ':' || (noComments[j] === '=' && noComments[j + 1] !== '=')) {
            j += 1;
            while (j < len && /\s/.test(noComments[j])) j += 1;
            const numMatch = /^(\d+)\b/.exec(noComments.slice(j, j + 16));
            if (numMatch) {
              const val = Number(numMatch[1]);
              if (Number.isInteger(val) && val >= MIN_BASE_LEVEL && val <= MAX_BASE_LEVEL) return val;
            }
          }
        }
      }
      continue;
    }

    i += 1;
  }

  return null;
}

export function detectTaroBaseLevel(projectDir, meta) {
  if (!meta?.stack?.startsWith('taro-')) return null;

  const configCandidates = [];
  const pushIfExists = (p) => {
    if (p && !configCandidates.includes(p) && fs.existsSync(p)) configCandidates.push(p);
  };

  for (const name of ['prod.ts', 'prod.js', 'prod.mjs', 'prod.cjs']) {
    pushIfExists(path.join(projectDir, 'config', name));
  }
  pushIfExists(meta.taroProjectConfig);
  for (const name of ['index.ts', 'index.js', 'index.mjs', 'index.cjs', 'dev.ts', 'dev.js', 'dev.mjs', 'dev.cjs']) {
    pushIfExists(path.join(projectDir, 'config', name));
  }

  for (const cfgPath of configCandidates) {
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const val = extractBaseLevelFromConfig(raw);
      if (val !== null) {
        return { baseLevel: val, source: 'config' };
      }
    } catch {
      // ignore unreadable config
    }
  }

  if (meta.miniprogramRootExists && meta.miniprogramRoot) {
    const baseWxmlPath = path.join(meta.miniprogramRoot, 'base.wxml');
    if (fs.existsSync(baseWxmlPath)) {
      try {
        const baseWxml = fs.readFileSync(baseWxmlPath, 'utf8');
        const re = /\btmpl_(\d+)_/g;
        let maxIdx = -1;
        let m;
        while ((m = re.exec(baseWxml)) !== null) {
          const idx = Number(m[1]);
          if (idx > maxIdx) maxIdx = idx;
        }
        if (maxIdx >= 0) {
          return { baseLevel: maxIdx + 1, source: 'dist/base.wxml' };
        }
      } catch {
        // ignore unreadable base.wxml
      }
    }
  }

  return { baseLevel: DEFAULT_TARO_BASE_LEVEL, source: 'default' };
}

function findMarkupTagEnd(text, startIdx) {
  let j = startIdx;
  let quote = null;
  let mustacheDepth = 0;
  const len = text.length;

  while (j < len) {
    const ch = text[j];
    if (quote) {
      if (ch === quote) quote = null;
      j += 1;
      continue;
    }
    if (ch === '{' && text[j + 1] === '{') {
      mustacheDepth += 1;
      j += 2;
      continue;
    }
    if (ch === '}' && text[j + 1] === '}' && mustacheDepth > 0) {
      mustacheDepth -= 1;
      j += 2;
      continue;
    }
    if (mustacheDepth === 0) {
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        return j;
      }
    }
    j += 1;
  }
  return -1;
}

function extractVueSfcParts(raw) {
  const noComments = stripWxmlComments(raw);
  const len = noComments.length;
  let i = 0;
  let templateDepth = 0;
  let templateStart = -1;
  let templateSlice = null;
  const scriptChunks = [];

  while (i < len) {
    const lt = noComments.indexOf('<', i);
    if (lt === -1) break;

    if (noComments[lt + 1] === '/') {
      const gt = noComments.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeName = noComments.slice(lt + 2, gt).trim().toLowerCase();
      if (closeName === 'template' && templateDepth > 0) {
        templateDepth -= 1;
        if (templateDepth === 0 && templateStart !== -1 && templateSlice === null) {
          templateSlice = {
            slice: noComments.slice(templateStart, lt),
            baseOffset: templateStart,
          };
        }
      }
      i = gt + 1;
      continue;
    }

    const next = noComments[lt + 1];
    if (!next || !/[a-zA-Z]/.test(next)) {
      i = lt + 1;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len && /[a-zA-Z0-9_:-]/.test(noComments[nameEnd])) nameEnd += 1;
    const lowerTag = noComments.slice(lt + 1, nameEnd).toLowerCase();
    const sep = noComments[nameEnd];
    if (sep && !/[\s/>]/.test(sep)) {
      i = nameEnd;
      continue;
    }

    const gt = findMarkupTagEnd(noComments, nameEnd);
    if (gt === -1) break;
    const selfClosing = /\/\s*$/.test(noComments.slice(nameEnd, gt));

    if (templateDepth === 0 && (lowerTag === 'script' || lowerTag === 'style') && !selfClosing) {
      const closeTag = `</${lowerTag}`;
      const lowerSlice = noComments.slice(gt + 1).toLowerCase();
      const relClose = lowerSlice.indexOf(closeTag);
      if (relClose === -1) break;
      const closeStart = gt + 1 + relClose;
      if (lowerTag === 'script') {
        scriptChunks.push(noComments.slice(gt + 1, closeStart));
      }
      const closeGt = noComments.indexOf('>', closeStart + closeTag.length);
      i = closeGt === -1 ? closeStart + closeTag.length : closeGt + 1;
      continue;
    }

    if (lowerTag === 'template' && !selfClosing) {
      if (templateDepth === 0 && templateSlice === null) {
        templateStart = gt + 1;
      }
      templateDepth += 1;
    }

    i = gt + 1;
  }

  return {
    template: templateSlice,
    scriptContent: scriptChunks.join('\n'),
  };
}

function parseMarkupAttrNames(attrsText) {
  const names = [];
  const len = attrsText.length;
  let i = 0;

  while (i < len) {
    const iterStart = i;
    while (i < len && /[\s/]/.test(attrsText[i])) i += 1;
    if (i >= len) break;

    if (attrsText[i] === '{' && attrsText[i + 1] === '{') {
      const closeM = attrsText.indexOf('}}', i + 2);
      i = closeM === -1 ? len : closeM + 2;
      continue;
    }

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrsText[i])) i += 1;
    const name = attrsText.slice(nameStart, i);
    if (name) names.push(name);

    while (i < len && /\s/.test(attrsText[i])) i += 1;
    if (attrsText[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(attrsText[i])) i += 1;
      if (attrsText[i] === '"' || attrsText[i] === "'") {
        const q = attrsText[i++];
        while (i < len && attrsText[i] !== q) i += 1;
        if (i < len) i += 1;
      } else {
        let mustacheDepth = 0;
        while (i < len) {
          if (attrsText[i] === '{' && attrsText[i + 1] === '{') {
            mustacheDepth += 1;
            i += 2;
            continue;
          }
          if (attrsText[i] === '}' && attrsText[i + 1] === '}' && mustacheDepth > 0) {
            mustacheDepth -= 1;
            i += 2;
            continue;
          }
          if (mustacheDepth === 0 && /[\s/>]/.test(attrsText[i])) break;
          i += 1;
        }
      }
    }

    if (i === iterStart) i += 1;
  }

  return names;
}

function checkRedundantWrapper(frame, parentFrame, lineOffsets, redundantWrappers) {
  if (frame.childCount === 1 && frame.soleBareViewCandidate) {
    redundantWrappers.push(frame.soleBareViewCandidate);
  }
  if (!frame.isViewTag || !frame.isBareOrKeyOnly || frame.childCount !== 1) return;

  const wrapsView = frame.singleChildTag === 'view' || frame.singleChildTag === 'View';
  const keyOnlyLoopBlockOrExpr =
    frame.keyOnly &&
    frame.inLoop &&
    (frame.singleChildIsExpr || (Boolean(frame.singleChildTag) && !INLINE_LEAF_TAGS.has(frame.singleChildTag)));

  if (wrapsView || keyOnlyLoopBlockOrExpr) {
    redundantWrappers.push({
      line: getLine(lineOffsets, frame.index),
      reason: frame.keyOnly ? 'key-only loop wrapper' : 'single-child View wrapping View',
    });
  } else if (parentFrame && parentFrame.childCount === 1) {
    parentFrame.soleBareViewCandidate = {
      line: getLine(lineOffsets, frame.index),
      reason: 'sole-child bare View wrapper',
    };
  }
}

function kebabToPascalCase(tag) {
  return tag
    .split('-')
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
}

export function analyzeWxmlOrVueTemplate(content, { isVue = false, lineOffsets: providedOffsets } = {}) {
  const lineOffsets = providedOffsets || buildLineIndex(content);
  let scanText;
  let baseOffset = 0;
  let imports = new Map();
  let reExports = [];

  if (isVue) {
    const sfc = extractVueSfcParts(content);
    if (sfc.scriptContent) {
      const parsed = parseStaticImportsAndExports(sfc.scriptContent);
      imports = parsed.imports;
      reExports = parsed.reExports;
    }
    if (!sfc.template) {
      return {
        maxDepth: 0,
        deepestLine: 1,
        deepestTag: null,
        maxLoopDepth: 0,
        deepestLoopLine: 1,
        maxLoopItemDepth: 0,
        maxNestedLoopDepth: 0,
        deepestNestedLoopLine: 1,
        maxLoopNesting: 0,
        nodeCount: 0,
        customWrapperCount: 0,
        redundantWrappers: [],
        imports,
        reExports,
        componentUsages: [],
        componentMetrics: new Map(),
        defaultExportName: null,
      };
    }
    scanText = sfc.template.slice;
    baseOffset = sfc.template.baseOffset;
  } else {
    scanText = stripWxmlComments(content);
  }

  const stack = [];
  const loopStartDepths = [];
  let domDepth = 0;
  let maxDepth = 0;
  let deepestLine = 1;
  let deepestTag = null;
  let maxLoopDepth = 0;
  let deepestLoopLine = 1;
  let maxLoopItemDepth = 0;
  let maxNestedLoopDepth = 0;
  let deepestNestedLoopLine = 1;
  let maxLoopNesting = 0;
  let nodeCount = 0;
  let customWrapperCount = 0;
  const redundantWrappers = [];
  const componentUsages = [];

  const len = scanText.length;
  let i = 0;

  while (i < len) {
    // Skip text & Mustache {{...}} safely without letting `a < b` inside {{...}} mimic tags
    let hasText = false;
    while (i < len && scanText[i] !== '<') {
      if (scanText[i] === '{' && scanText[i + 1] === '{') {
        hasText = true;
        const closeM = scanText.indexOf('}}', i + 2);
        i = closeM === -1 ? len : closeM + 2;
        continue;
      }
      if (!/\s/.test(scanText[i])) hasText = true;
      i += 1;
    }
    if (hasText && stack.length > 0) {
      const parent = stack[stack.length - 1];
      parent.childCount += 1;
      parent.singleChildTag = null;
    }
    if (i >= len) break;

    const lt = i;
    if (scanText[lt + 1] === '/') {
      const gt = scanText.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeName = scanText.slice(lt + 2, gt).trim().toLowerCase();
      let matchIdx = -1;
      for (let k = stack.length - 1; k >= 0; k -= 1) {
        if (stack[k].lowerTag === closeName) {
          matchIdx = k;
          break;
        }
      }
      if (matchIdx !== -1) {
        while (stack.length > matchIdx) {
          const popped = stack.pop();
          const parentFrame = stack.length > 0 ? stack[stack.length - 1] : null;
          if (popped.countsAsDom) domDepth -= 1;
          if (popped.isLoop) loopStartDepths.pop();
          checkRedundantWrapper(popped, parentFrame, lineOffsets, redundantWrappers);
        }
      }
      i = gt + 1;
      continue;
    }

    const next = scanText[lt + 1];
    if (!next || !/[a-zA-Z]/.test(next)) {
      i = lt + 1;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len && /[a-zA-Z0-9_:-]/.test(scanText[nameEnd])) nameEnd += 1;
    const tagName = scanText.slice(lt + 1, nameEnd);
    const lowerTag = tagName.toLowerCase();
    const sep = scanText[nameEnd];
    if (sep && !/[\s/>]/.test(sep)) {
      i = nameEnd;
      continue;
    }

    const foundEnd = findMarkupTagEnd(scanText, nameEnd);
    if (foundEnd === -1) break;

    const attrsText = scanText.slice(nameEnd, foundEnd);
    const selfClosing = /\/\s*$/.test(attrsText) || (isVue && VUE_VOID_TAGS.has(lowerTag));

    // Raw <wxs> block contains JS (`a < b`, comments) rather than WXML markup
    if (!isVue && lowerTag === 'wxs' && !selfClosing) {
      const lowerRest = scanText.slice(foundEnd + 1).toLowerCase();
      const closeWxs = lowerRest.indexOf('</wxs');
      if (closeWxs === -1) break;
      const closeGt = scanText.indexOf('>', foundEnd + 1 + closeWxs + 5);
      i = closeGt === -1 ? foundEnd + 1 + closeWxs + 5 : closeGt + 1;
      continue;
    }

    const countsAsDom = !NON_DOM_WXML_TAGS.has(lowerTag);
    const isLoop = isVue ? /\bv-for\s*=/.test(attrsText) : /\bwx:for(?:-items)?\s*=/.test(attrsText);
    const attrNames = parseMarkupAttrNames(attrsText);
    const keyAttrNames = isVue ? new Set(['key', ':key', 'v-bind:key']) : new Set(['wx:key']);
    const isViewTag = lowerTag === 'view';
    const keyOnly = attrNames.length === 1 && keyAttrNames.has(attrNames[0]);
    const isBareOrKeyOnly = attrNames.length === 0 || keyOnly;

    if (stack.length > 0) {
      const parent = stack[stack.length - 1];
      parent.childCount += 1;
      parent.singleChildTag = parent.childCount === 1 ? lowerTag : null;
    }

    const nextDomDepth = countsAsDom ? domDepth + 1 : domDepth;
    if (isLoop) loopStartDepths.push(domDepth);
    const loopCount = loopStartDepths.length;
    const absIdx = baseOffset + lt;

    if (countsAsDom) {
      nodeCount += 1;
      if (lowerTag === 'custom-wrapper' || lowerTag === 'customwrapper') customWrapperCount += 1;
      if (nextDomDepth > maxDepth) {
        maxDepth = nextDomDepth;
        deepestLine = getLine(lineOffsets, absIdx);
        deepestTag = tagName;
      }
      if (loopCount > 0) {
        if (nextDomDepth > maxLoopDepth) {
          maxLoopDepth = nextDomDepth;
          deepestLoopLine = getLine(lineOffsets, absIdx);
        }
        const itemDepth = nextDomDepth - loopStartDepths[0];
        if (itemDepth > maxLoopItemDepth) maxLoopItemDepth = itemDepth;
        if (loopCount > maxLoopNesting) maxLoopNesting = loopCount;
        if (loopCount >= 2 && nextDomDepth > maxNestedLoopDepth) {
          maxNestedLoopDepth = nextDomDepth;
          deepestNestedLoopLine = getLine(lineOffsets, absIdx);
        }
      }

      if (isVue) {
        const candName = tagName.includes('-') ? kebabToPascalCase(tagName) : tagName;
        const matched = imports.get(candName) || imports.get(tagName);
        if (matched && !matched.isNamespace && !TARO_BUILTIN_TAGS.has(candName)) {
          componentUsages.push({
            name: candName,
            specifier: matched.specifier,
            importedName: matched.importedName,
            depthAtUse: domDepth,
            line: getLine(lineOffsets, absIdx),
          });
        }
      }
    }

    if (!selfClosing) {
      domDepth = nextDomDepth;
      stack.push({
        tagName,
        lowerTag,
        countsAsDom,
        isLoop,
        inLoop: loopCount > 0,
        isViewTag,
        keyOnly,
        isBareOrKeyOnly,
        childCount: 0,
        singleChildTag: null,
        singleChildIsExpr: false,
        soleBareViewCandidate: null,
        index: absIdx,
      });
    } else if (isLoop) {
      loopStartDepths.pop();
    }

    i = foundEnd + 1;
  }

  return {
    maxDepth,
    deepestLine,
    deepestTag,
    maxLoopDepth,
    deepestLoopLine,
    maxLoopItemDepth,
    maxNestedLoopDepth,
    deepestNestedLoopLine,
    maxLoopNesting,
    nodeCount,
    customWrapperCount,
    redundantWrappers,
    imports,
    reExports,
    componentUsages,
    componentMetrics: new Map(),
    defaultExportName: null,
  };
}

function readStringLiteral(src, startIdx) {
  const quote = src[startIdx];
  let i = startIdx + 1;
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === quote) {
      return { value: src.slice(startIdx + 1, i), nextIdx: i + 1 };
    }
    i += 1;
  }
  return { value: src.slice(startIdx + 1), nextIdx: src.length };
}

function parseImportClause(clause, spec, imports) {
  let rest = clause.trim();
  if (!rest) return;

  const braceStart = rest.indexOf('{');
  const starIdx = rest.indexOf('*');

  if (braceStart === -1 && starIdx === -1) {
    if (/^[A-Za-z_$][\w$]*$/.test(rest)) {
      imports.set(rest, { specifier: spec, importedName: 'default', isNamespace: false });
    }
    return;
  }

  // Optional default import before comma
  const commaIdx = rest.indexOf(',');
  if (commaIdx !== -1 && (braceStart === -1 || commaIdx < braceStart) && (starIdx === -1 || commaIdx < starIdx)) {
    const defPart = rest.slice(0, commaIdx).trim();
    if (/^[A-Za-z_$][\w$]*$/.test(defPart)) {
      imports.set(defPart, { specifier: spec, importedName: 'default', isNamespace: false });
    }
    rest = rest.slice(commaIdx + 1).trim();
  }

  const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(rest);
  if (nsMatch) {
    imports.set(nsMatch[1], { specifier: spec, importedName: '*', isNamespace: true });
    return;
  }

  const braceMatch = /\{([\s\S]*?)\}/.exec(rest);
  if (braceMatch) {
    for (const rawPart of braceMatch[1].split(',')) {
      const part = rawPart.trim();
      if (!part || /^type\s+/.test(part)) continue;
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
      if (asMatch) {
        imports.set(asMatch[2], { specifier: spec, importedName: asMatch[1], isNamespace: false });
      } else if (/^[A-Za-z_$][\w$]*$/.test(part)) {
        imports.set(part, { specifier: spec, importedName: part, isNamespace: false });
      }
    }
  }
}

export function parseStaticImportsAndExports(rawContent) {
  const clean = sanitizeJsSource(rawContent, { blankStrings: false });
  const imports = new Map();
  const reExports = [];
  const len = clean.length;
  let i = 0;
  let atStmtStart = true;

  const skipWs = (idx) => {
    let k = idx;
    while (k < len && /\s/.test(clean[k])) k += 1;
    return k;
  };

  while (i < len) {
    const ch = clean[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '}' || ch === '{') {
      atStmtStart = ch !== '{';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i = readStringLiteral(clean, i).nextIdx;
      atStmtStart = false;
      continue;
    }

    if (atStmtStart && /[A-Za-z_$]/.test(ch)) {
      const wStart = i;
      while (i < len && /[A-Za-z0-9_$]/.test(clean[i])) i += 1;
      const word = clean.slice(wStart, i);

      if (word === 'import') {
        let j = skipWs(i);
        // Ignore import(...) or import.meta or side-effect import '...'
        if (clean[j] === '(' || clean[j] === '.' || clean[j] === "'" || clean[j] === '"') {
          i = j;
          atStmtStart = false;
          continue;
        }
        // Skip `import type ...` (unless `import type from '...'` or `import type, ...`)
        if (clean.slice(j, j + 4) === 'type' && /\s|[{*]/.test(clean[j + 4] || '')) {
          const afterType = skipWs(j + 4);
          if (clean.slice(afterType, afterType + 4) !== 'from' || /\s/.test(clean[afterType + 4] || '')) {
            while (j < len && clean[j] !== ';' && clean[j] !== '\n') j += 1;
            i = j;
            atStmtStart = true;
            continue;
          }
        }

        // Scan bounded clause until `from`
        const clauseStart = j;
        let braceDepth = 0;
        let fromIdx = -1;
        while (j < len) {
          const c = clean[j];
          if (c === "'" || c === '"' || c === '`') break;
          if (c === ';' && braceDepth === 0) break;
          if (c === '{') braceDepth += 1;
          else if (c === '}' && braceDepth > 0) braceDepth -= 1;
          else if (
            braceDepth === 0 &&
            clean.slice(j, j + 4) === 'from' &&
            (j === clauseStart || /[\s}*A-Za-z0-9_$]/.test(clean[j - 1])) &&
            /[\s'"]/.test(clean[j + 4] || '')
          ) {
            fromIdx = j;
            break;
          }
          j += 1;
        }
        if (fromIdx !== -1) {
          const afterFrom = skipWs(fromIdx + 4);
          if (clean[afterFrom] === "'" || clean[afterFrom] === '"') {
            const { value: spec, nextIdx } = readStringLiteral(clean, afterFrom);
            parseImportClause(clean.slice(clauseStart, fromIdx), spec, imports);
            i = nextIdx;
            atStmtStart = false;
            continue;
          }
        }
        i = j;
        atStmtStart = false;
        continue;
      }

      if (word === 'export') {
        let j = skipWs(i);
        // Ignore `export type ...`
        if (clean.slice(j, j + 4) === 'type' && /\s|[{*]/.test(clean[j + 4] || '')) {
          i = j + 4;
          atStmtStart = false;
          continue;
        }
        if (clean[j] === '*' || clean[j] === '{') {
          const clauseStart = j;
          let braceDepth = 0;
          let fromIdx = -1;
          while (j < len) {
            const c = clean[j];
            if (c === "'" || c === '"' || c === '`') break;
            if (c === ';' && braceDepth === 0) break;
            if (c === '{') braceDepth += 1;
            else if (c === '}' && braceDepth > 0) braceDepth -= 1;
            else if (
              braceDepth === 0 &&
              clean.slice(j, j + 4) === 'from' &&
              /[\s}*]/.test(clean[j - 1] || '') &&
              /[\s'"]/.test(clean[j + 4] || '')
            ) {
              fromIdx = j;
              break;
            }
            j += 1;
          }
          if (fromIdx !== -1) {
            const afterFrom = skipWs(fromIdx + 4);
            if (clean[afterFrom] === "'" || clean[afterFrom] === '"') {
              const { value: spec, nextIdx } = readStringLiteral(clean, afterFrom);
              const clause = clean.slice(clauseStart, fromIdx).trim();
              if (clause === '*') {
                reExports.push({ type: 'all', specifier: spec });
              } else {
                const bm = /\{([\s\S]*?)\}/.exec(clause);
                if (bm) {
                  const map = new Map();
                  for (const rawPart of bm[1].split(',')) {
                    const part = rawPart.trim();
                    if (!part || /^type\s+/.test(part)) continue;
                    const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
                    if (asMatch) map.set(asMatch[2], asMatch[1]);
                    else if (/^[A-Za-z_$][\w$]*$/.test(part)) map.set(part, part);
                  }
                  reExports.push({ type: 'named', specifier: spec, names: map });
                }
              }
              i = nextIdx;
              atStmtStart = false;
              continue;
            }
          }
        }
      }

      atStmtStart = false;
      continue;
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      while (i < len && /[A-Za-z0-9_$]/.test(clean[i])) i += 1;
    } else {
      i += 1;
    }
    atStmtStart = false;
  }

  return { imports, reExports };
}

function collectClosingTagNames(content) {
  const blanked = sanitizeJsSource(content, { blankStrings: true });
  const names = new Set();
  const re = /<\/\s*([A-Za-z0-9_$.-]*)\s*>/g;
  let m;
  while ((m = re.exec(blanked)) !== null) {
    names.add(m[1]);
  }
  return names;
}

function skipBalancedBraceInHeader(src, openIdx, braceCache) {
  if (braceCache.has(openIdx)) return braceCache.get(openIdx);
  let i = openIdx + 1;
  let depth = 1;
  const len = src.length;
  while (i < len && depth > 0) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i = readStringLiteral(src, i).nextIdx;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    i += 1;
  }
  if (depth !== 0) return -1;
  braceCache.set(openIdx, i);
  return i;
}

function skipBalancedAngleArgs(src, openIdx) {
  let i = openIdx + 1;
  let depth = 1;
  const len = src.length;
  while (i < len && depth > 0) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = readStringLiteral(src, i).nextIdx;
      continue;
    }
    if (ch === '=' && src[i + 1] === '>') {
      i += 2;
      continue;
    }
    if (ch === '<') depth += 1;
    else if (ch === '>') depth -= 1;
    else if (ch === ';' || ch === '\n') return -1;
    i += 1;
  }
  return depth === 0 ? i : -1;
}

function isTsGenericLookahead(src, afterNameIdx) {
  let k = afterNameIdx;
  while (k < src.length && /\s/.test(src[k])) k += 1;
  if (k >= src.length) return false;
  const ch = src[k];
  if (ch === ',' || ch === '=') return true;
  if (src.slice(k, k + 7) === 'extends' && /\s/.test(src[k + 7] || '')) {
    return true;
  }
  return false;
}

function looksLikeGenericCallOrFnType(src, afterGtIdx) {
  let k = afterGtIdx;
  while (k < src.length && /\s/.test(src[k])) k += 1;
  if (src[k] !== '(') return false;
  let depth = 1;
  k += 1;
  while (k < src.length && depth > 0) {
    const c = src[k];
    if (c === "'" || c === '"' || c === '`') {
      k = readStringLiteral(src, k).nextIdx;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    k += 1;
  }
  if (depth !== 0) return false;
  while (k < src.length && /\s/.test(src[k])) k += 1;
  return src[k] === ':' || (src[k] === '=' && src[k + 1] === '>');
}

function prescanJsxOpenTag(content, ltIndex, closingTagNames, braceCache, inJsxChildren) {
  const len = content.length;
  if (content[ltIndex + 1] === '>') {
    if (!closingTagNames.has('')) return null;
    return { tagName: '', attrNames: [], attrSpans: [], selfClosing: false, headerEnd: ltIndex + 2 };
  }

  let nameEnd = ltIndex + 1;
  while (nameEnd < len && /[A-Za-z0-9_$.-]/.test(content[nameEnd])) nameEnd += 1;
  const tagName = content.slice(ltIndex + 1, nameEnd);
  if (!tagName || !/^[A-Za-z_$]/.test(tagName)) return null;

  let j = nameEnd;
  // Optional TS type arguments on uppercase component tag: `<List<Item> ... />`
  if (content[j] === '<' && /^[A-Z]/.test(tagName)) {
    const afterArgs = skipBalancedAngleArgs(content, j);
    if (afterArgs === -1) return null;
    j = afterArgs;
  } else {
    const sep = content[j];
    if (sep && !/[\s/>]/.test(sep)) return null;
    if (isTsGenericLookahead(content, j)) return null;
  }

  const attrNames = [];
  const attrSpans = [];
  let selfClosing = false;
  let foundEnd = -1;

  while (j < len) {
    const ch = content[j];
    if (ch === '/' && content[j + 1] === '/') {
      j += 2;
      while (j < len && content[j] !== '\n') j += 1;
      continue;
    }
    if (ch === '/' && content[j + 1] === '*') {
      j += 2;
      while (j < len && !(content[j] === '*' && content[j + 1] === '/')) j += 1;
      j += 2;
      continue;
    }
    if (/\s/.test(ch)) {
      j += 1;
      continue;
    }
    if (ch === '/' && content[j + 1] === '>') {
      selfClosing = true;
      foundEnd = j + 2;
      break;
    }
    if (ch === '>') {
      foundEnd = j + 1;
      break;
    }
    if (ch === '{') {
      attrNames.push('{...}');
      const afterBrace = skipBalancedBraceInHeader(content, j, braceCache);
      if (afterBrace === -1) return null;
      attrSpans.push({ start: j + 1, end: afterBrace - 1 });
      j = afterBrace;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const aStart = j;
      while (j < len && /[A-Za-z0-9_$:-]/.test(content[j])) j += 1;
      attrNames.push(content.slice(aStart, j));
      while (j < len && /\s/.test(content[j])) j += 1;
      if (content[j] === '=') {
        j += 1;
        while (j < len && /\s/.test(content[j])) j += 1;
        if (content[j] === '"' || content[j] === "'") {
          j = readStringLiteral(content, j).nextIdx;
        } else if (content[j] === '{') {
          const afterBrace = skipBalancedBraceInHeader(content, j, braceCache);
          if (afterBrace === -1) return null;
          attrSpans.push({ start: j + 1, end: afterBrace - 1 });
          j = afterBrace;
        } else {
          return null;
        }
      }
      continue;
    }
    return null;
  }

  if (foundEnd === -1) return null;
  if (!selfClosing && !closingTagNames.has(tagName)) return null;
  if (!selfClosing && !inJsxChildren && attrNames.length === 0 && looksLikeGenericCallOrFnType(content, foundEnd)) {
    return null;
  }

  return { tagName, attrNames, attrSpans, selfClosing, headerEnd: foundEnd };
}

function isPureCommentBraceExpr(src, openBraceIdx) {
  let k = openBraceIdx + 1;
  const len = src.length;
  while (k < len) {
    if (/\s/.test(src[k])) {
      k += 1;
      continue;
    }
    if (src[k] === '/' && src[k + 1] === '/') {
      k += 2;
      while (k < len && src[k] !== '\n') k += 1;
      continue;
    }
    if (src[k] === '/' && src[k + 1] === '*') {
      k += 2;
      while (k < len && !(src[k] === '*' && src[k + 1] === '/')) k += 1;
      k += 2;
      continue;
    }
    break;
  }
  return src[k] === '}' ? k + 1 : -1;
}

export function analyzeJsxFile(content, { lineOffsets: providedOffsets } = {}) {
  const lineOffsets = providedOffsets || buildLineIndex(content);
  const { imports, reExports } = parseStaticImportsAndExports(content);
  const closingTagNames = collectClosingTagNames(content);
  const braceCache = new Map();

  const metrics = {
    maxDepth: 0,
    deepestLine: 1,
    deepestTag: null,
    maxLoopDepth: 0,
    deepestLoopLine: 1,
    maxLoopItemDepth: 0,
    maxNestedLoopDepth: 0,
    deepestNestedLoopLine: 1,
    maxLoopNesting: 0,
    nodeCount: 0,
    customWrapperCount: 0,
    redundantWrappers: [],
    componentUsages: [],
    componentMetrics: new Map(),
    defaultExportName: null,
  };

  const declaredComponents = new Set();
  // Quick pass to register local component declarations + default export alias
  {
    const clean = sanitizeJsSource(content, { blankStrings: false });
    const declRe = /(?:^|[;\n}])\s*(?:export\s+(?:default\s+)?)?(?:function|const|let)\s+([A-Z][A-Za-z0-9_$]*)\b/g;
    let dm;
    while ((dm = declRe.exec(clean)) !== null) {
      declaredComponents.add(dm[1]);
    }
    const defFn = /\bexport\s+default\s+function\s+([A-Z][A-Za-z0-9_$]*)\b/.exec(clean);
    if (defFn) {
      metrics.defaultExportName = defFn[1];
    } else {
      const defId = /(?:^|[;\n}])\s*export\s+default\s+([A-Z][A-Za-z0-9_$]*)\s*;?/.exec(clean);
      if (defId) metrics.defaultExportName = defId[1];
    }
  }

  function ensureCompMetric(name) {
    if (!metrics.componentMetrics.has(name)) {
      metrics.componentMetrics.set(name, { maxDepth: 0, usages: [] });
    }
    return metrics.componentMetrics.get(name);
  }

  function scanRange(startIdx, endIdx, baseDepth, baseLoopStartDepths, activeCompName = null) {
    const modeStack = [
      {
        type: 'js',
        delimStack: [],
        expectExpr: true,
        lastSigChar: '',
        lastWord: '',
        prevBeforeLastWord: '',
        pendingMap: false,
      },
    ];
    const jsxStack = [];
    const loopStartDepths = [...baseLoopStartDepths];
    let domDepth = baseDepth;
    let currentCompName = activeCompName;
    let compBraceDepth = activeCompName ? 1 : 0;
    let pendingCompName = null;
    let i = startIdx;

    const currentMode = () => modeStack[modeStack.length - 1];

    function skipComment() {
      if (content[i] === '/' && content[i + 1] === '/') {
        i += 2;
        while (i < endIdx && content[i] !== '\n') i += 1;
        return true;
      }
      if (content[i] === '/' && content[i + 1] === '*') {
        i += 2;
        while (i < endIdx && !(content[i] === '*' && content[i + 1] === '/')) i += 1;
        i = Math.min(endIdx, i + 2);
        return true;
      }
      return false;
    }

    function openJsxAt(ltIndex, inJsxChildren) {
      const prescan = prescanJsxOpenTag(content, ltIndex, closingTagNames, braceCache, inJsxChildren);
      if (!prescan) return false;

      const { tagName, attrNames, attrSpans, selfClosing, headerEnd } = prescan;
      const countsAsDom = !JSX_FRAGMENT_TAGS.has(tagName);
      const nextDomDepth = countsAsDom ? domDepth + 1 : domDepth;

      if (jsxStack.length > 0) {
        const parent = jsxStack[jsxStack.length - 1];
        parent.childCount += 1;
        parent.singleChildTag = parent.childCount === 1 ? tagName : null;
      }

      if (countsAsDom) {
        metrics.nodeCount += 1;
        if (tagName === 'CustomWrapper') metrics.customWrapperCount += 1;
        if (nextDomDepth > metrics.maxDepth) {
          metrics.maxDepth = nextDomDepth;
          metrics.deepestLine = getLine(lineOffsets, ltIndex);
          metrics.deepestTag = tagName;
        }
        const relDepthHere = nextDomDepth - baseDepth;
        if (currentCompName) {
          const cm = ensureCompMetric(currentCompName);
          if (relDepthHere > cm.maxDepth) cm.maxDepth = relDepthHere;
        }

        const loopCount = loopStartDepths.length;
        if (loopCount > 0) {
          if (nextDomDepth > metrics.maxLoopDepth) {
            metrics.maxLoopDepth = nextDomDepth;
            metrics.deepestLoopLine = getLine(lineOffsets, ltIndex);
          }
          const itemDepth = nextDomDepth - loopStartDepths[0];
          if (itemDepth > metrics.maxLoopItemDepth) metrics.maxLoopItemDepth = itemDepth;
          if (loopCount > metrics.maxLoopNesting) metrics.maxLoopNesting = loopCount;
          if (loopCount >= 2 && nextDomDepth > metrics.maxNestedLoopDepth) {
            metrics.maxNestedLoopDepth = nextDomDepth;
            metrics.deepestNestedLoopLine = getLine(lineOffsets, ltIndex);
          }
        }

        const baseIdent = tagName.split('.')[0];
        if (/^[A-Z]/.test(baseIdent) && !TARO_BUILTIN_TAGS.has(baseIdent)) {
          if (imports.has(baseIdent)) {
            const imp = imports.get(baseIdent);
            const usage = {
              name: baseIdent,
              specifier: imp.specifier,
              importedName: imp.isNamespace ? tagName.split('.')[1] || baseIdent : imp.importedName,
              depthAtUse: domDepth,
              line: getLine(lineOffsets, ltIndex),
            };
            metrics.componentUsages.push(usage);
            if (currentCompName) {
              ensureCompMetric(currentCompName).usages.push({
                ...usage,
                depthAtUse: domDepth - baseDepth,
              });
            }
          } else if (declaredComponents.has(baseIdent) && baseIdent !== currentCompName) {
            const usage = {
              name: baseIdent,
              specifier: null,
              importedName: baseIdent,
              depthAtUse: domDepth,
              line: getLine(lineOffsets, ltIndex),
            };
            metrics.componentUsages.push(usage);
            if (currentCompName) {
              ensureCompMetric(currentCompName).usages.push({
                ...usage,
                depthAtUse: domDepth - baseDepth,
              });
            }
          }
        }
      }

      // Scan attribute `{...}` expressions isolated from parent's childCount
      for (const span of attrSpans) {
        scanRange(span.start, span.end, nextDomDepth, loopStartDepths, currentCompName);
      }

      if (!selfClosing) {
        const isViewTag = tagName === 'View';
        const keyOnly = attrNames.length === 1 && attrNames[0] === 'key';
        const isBareOrKeyOnly = attrNames.length === 0 || keyOnly;
        domDepth = nextDomDepth;
        const frame = {
          tagName,
          countsAsDom,
          inLoop: loopStartDepths.length > 0,
          isViewTag,
          keyOnly,
          isBareOrKeyOnly,
          childCount: 0,
          singleChildTag: null,
          singleChildIsExpr: false,
          soleBareViewCandidate: null,
          index: ltIndex,
        };
        jsxStack.push(frame);
        modeStack.push({ type: 'jsx_children', frame });
      } else {
        const top = currentMode();
        if (top.type === 'js') {
          top.expectExpr = false;
          top.lastSigChar = '>';
          top.lastWord = '';
          top.pendingMap = false;
        }
      }

      i = headerEnd;
      return true;
    }

    while (i < endIdx) {
      const mode = currentMode();

      if (mode.type === 'jsx_children') {
        const ch = content[i];
        if (/\s/.test(ch)) {
          i += 1;
          continue;
        }
        if (ch === '{') {
          const pureCommentEnd = isPureCommentBraceExpr(content, i);
          if (pureCommentEnd !== -1 && pureCommentEnd <= endIdx) {
            i = pureCommentEnd;
            continue;
          }
          mode.frame.childCount += 1;
          mode.frame.singleChildIsExpr = mode.frame.childCount === 1;
          mode.frame.singleChildTag = null;
          i += 1;
          modeStack.push({
            type: 'js',
            delimStack: [{ kind: '{', isMapCall: false, isJsxExpr: true }],
            expectExpr: true,
            lastSigChar: '{',
            lastWord: '',
            prevBeforeLastWord: '',
            pendingMap: false,
          });
          continue;
        }
        if (ch === '<' && content[i + 1] === '/') {
          const gt = content.indexOf('>', i + 2);
          if (gt === -1 || gt >= endIdx) break;
          const closeName = content.slice(i + 2, gt).trim();
          let matchIdx = -1;
          for (let k = jsxStack.length - 1; k >= 0; k -= 1) {
            if (jsxStack[k].tagName === closeName) {
              matchIdx = k;
              break;
            }
          }
          if (matchIdx !== -1) {
            while (jsxStack.length > matchIdx) {
              const popped = jsxStack.pop();
              if (modeStack.length > 1 && currentMode().type === 'jsx_children') {
                modeStack.pop();
              }
              const parentFrame = jsxStack.length > 0 ? jsxStack[jsxStack.length - 1] : null;
              if (popped.countsAsDom) domDepth -= 1;
              checkRedundantWrapper(popped, parentFrame, lineOffsets, metrics.redundantWrappers);
            }
            const parentMode = currentMode();
            if (parentMode.type === 'js') {
              parentMode.expectExpr = false;
              parentMode.lastSigChar = '>';
              parentMode.lastWord = '';
              parentMode.pendingMap = false;
            }
          }
          i = gt + 1;
          continue;
        }
        if (ch === '<') {
          if (openJsxAt(i, true)) continue;
          // Malformed `<` in JSX text — advance 1 char so parser never stalls
          mode.frame.childCount += 1;
          mode.frame.singleChildTag = null;
          i += 1;
          continue;
        }
        mode.frame.childCount += 1;
        mode.frame.singleChildTag = null;
        while (i < endIdx && content[i] !== '<' && content[i] !== '{') i += 1;
        continue;
      }

      if (mode.type === 'template') {
        const ch = content[i];
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === '`') {
          modeStack.pop();
          const outer = currentMode();
          if (outer.type === 'js') {
            outer.expectExpr = false;
            outer.lastSigChar = '`';
            outer.lastWord = '';
            outer.pendingMap = false;
          }
          i += 1;
          continue;
        }
        if (ch === '$' && content[i + 1] === '{') {
          i += 2;
          modeStack.push({
            type: 'js',
            delimStack: [{ kind: '{', isMapCall: false, isTemplateExpr: true }],
            expectExpr: true,
            lastSigChar: '{',
            lastWord: '',
            prevBeforeLastWord: '',
            pendingMap: false,
          });
          continue;
        }
        i += 1;
        continue;
      }

      // mode.type === 'js'
      const ch = content[i];

      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (skipComment()) continue;

      if (ch === "'" || ch === '"') {
        i = Math.min(endIdx, readStringLiteral(content, i).nextIdx);
        mode.expectExpr = false;
        mode.lastSigChar = ch;
        mode.lastWord = '';
        mode.pendingMap = false;
        continue;
      }

      if (ch === '`') {
        i += 1;
        modeStack.push({ type: 'template' });
        continue;
      }

      if (ch === '/' && (REGEX_PREV_CHARS.has(mode.lastSigChar) || REGEX_PREV_WORDS.has(mode.lastWord))) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < endIdx && content[j] !== '\n') {
          const rc = content[j];
          if (rc === '\\') {
            j += 2;
            continue;
          }
          if (rc === '[') inClass = true;
          else if (rc === ']') inClass = false;
          else if (rc === '/' && !inClass) {
            closed = true;
            j += 1;
            while (j < endIdx && /[a-zA-Z]/.test(content[j])) j += 1;
            break;
          }
          j += 1;
        }
        if (closed) {
          i = j;
          mode.expectExpr = false;
          mode.lastSigChar = '/';
          mode.lastWord = '';
          mode.pendingMap = false;
          continue;
        }
      }

      if (ch === '=' && content[i + 1] === '>') {
        i += 2;
        mode.expectExpr = true;
        mode.lastSigChar = '=>';
        mode.lastWord = '';
        mode.pendingMap = false;
        continue;
      }

      // Preserve pending .map/.flatMap across optional chaining `?.` and TS generic `<T>`
      if (mode.pendingMap) {
        if (ch === '?' && content[i + 1] === '.') {
          i += 2;
          continue;
        }
        if (ch === '<') {
          const afterArgs = skipBalancedAngleArgs(content, i);
          if (afterArgs !== -1 && afterArgs <= endIdx) {
            i = afterArgs;
            continue;
          }
        }
      }

      if (ch === '<' && mode.expectExpr) {
        if (openJsxAt(i, false)) continue;
      }

      if (ch === '(' || ch === '[' || ch === '{') {
        const isMapCall = ch === '(' && mode.pendingMap;
        if (isMapCall) loopStartDepths.push(domDepth);
        const isControlHeader = ch === '(' && CONTROL_HEADER_KEYWORDS.has(mode.lastWord);
        mode.delimStack.push({ kind: ch, isMapCall, isControlHeader });

        if (!activeCompName && ch === '{' && modeStack.length === 1) {
          if (currentCompName) {
            compBraceDepth += 1;
          } else if (pendingCompName) {
            currentCompName = pendingCompName;
            compBraceDepth = 1;
            pendingCompName = null;
          }
        }

        mode.expectExpr = true;
        mode.lastSigChar = ch;
        mode.lastWord = '';
        mode.prevBeforeLastWord = '';
        mode.pendingMap = false;
        i += 1;
        continue;
      }

      if (ch === ')' || ch === ']' || ch === '}') {
        const topDelim = mode.delimStack.pop();
        if (topDelim?.isMapCall) loopStartDepths.pop();

        if (!activeCompName && ch === '}' && modeStack.length === 1 && currentCompName) {
          compBraceDepth -= 1;
          if (compBraceDepth <= 0) {
            currentCompName = null;
            compBraceDepth = 0;
          }
        }

        i += 1;
        if (mode.delimStack.length === 0 && (topDelim?.isJsxExpr || topDelim?.isTemplateExpr)) {
          modeStack.pop();
          continue;
        }
        mode.expectExpr = Boolean(topDelim?.isControlHeader);
        mode.lastSigChar = topDelim?.isControlHeader ? 'ctrl)' : ch;
        mode.lastWord = '';
        mode.prevBeforeLastWord = '';
        mode.pendingMap = false;
        continue;
      }

      if (/[A-Za-z_$]/.test(ch)) {
        const start = i;
        while (i < endIdx && /[A-Za-z0-9_$]/.test(content[i])) i += 1;
        const word = content.slice(start, i);
        mode.prevBeforeLastWord = mode.lastSigChar;
        mode.lastWord = word;
        mode.lastSigChar = 'id';
        mode.pendingMap =
          (word === 'map' || word === 'flatMap') && mode.prevBeforeLastWord === '.';
        mode.expectExpr = EXPR_KEYWORDS.has(word);

        if (
          !activeCompName &&
          modeStack.length === 1 &&
          mode.delimStack.length === 0 &&
          /^[A-Z]/.test(word) &&
          declaredComponents.has(word)
        ) {
          pendingCompName = word;
        }
        continue;
      }

      if (/[0-9]/.test(ch)) {
        while (i < endIdx && /[0-9a-fA-FxXoObBn._]/.test(content[i])) i += 1;
        mode.expectExpr = false;
        mode.lastSigChar = '0';
        mode.lastWord = '';
        mode.prevBeforeLastWord = '';
        mode.pendingMap = false;
        continue;
      }

      mode.prevBeforeLastWord = '';
      mode.lastWord = '';
      mode.pendingMap = false;

      if ((ch === '+' && content[i + 1] === '+') || (ch === '-' && content[i + 1] === '-')) {
        i += 2;
        mode.lastSigChar = `${ch}${ch}`;
        mode.expectExpr = false;
        continue;
      }
      if (ch === '?' && content[i + 1] === '.') {
        i += 2;
        mode.lastSigChar = '.';
        mode.expectExpr = false;
        continue;
      }

      mode.lastSigChar = ch;
      mode.expectExpr = !')]}'.includes(ch);
      i += 1;
    }
  }

  scanRange(0, content.length, 0, [], null);

  return {
    ...metrics,
    imports,
    reExports,
  };
}

function loadPathAliases(projectDir) {
  const exactAliases = new Map();
  const wildcardAliases = [];

  for (const cfgName of ['tsconfig.json', 'jsconfig.json']) {
    const cfgPath = path.join(projectDir, cfgName);
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = sanitizeJsSource(fs.readFileSync(cfgPath, 'utf8'), { blankStrings: false }).replace(
        /,\s*([}\]])/g,
        '$1'
      );
      const parsed = JSON.parse(raw);
      const baseUrl = parsed?.compilerOptions?.baseUrl || '.';
      const paths = parsed?.compilerOptions?.paths || {};
      for (const [pattern, targets] of Object.entries(paths)) {
        if (!Array.isArray(targets) || targets.length === 0) continue;
        if (pattern.includes('*')) {
          const prefix = pattern.split('*')[0];
          const targetBases = targets.map((t) => path.resolve(projectDir, baseUrl, String(t).split('*')[0]));
          wildcardAliases.push({ prefix, targetBases });
        } else {
          const targetFiles = targets.map((t) => path.resolve(projectDir, baseUrl, String(t)));
          exactAliases.set(pattern, targetFiles);
        }
      }
      break;
    } catch {
      // ignore invalid tsconfig
    }
  }

  if (!wildcardAliases.some((a) => a.prefix === '@/')) {
    wildcardAliases.push({ prefix: '@/', targetBases: [path.resolve(projectDir, 'src')] });
  }
  // Longest prefix first (`""` wildcard `"*"` comes last)
  wildcardAliases.sort((a, b) => b.prefix.length - a.prefix.length);

  return { exactAliases, wildcardAliases };
}

function isContainedRealPath(realRoot, targetPath) {
  try {
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realRoot, realTarget);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function resolveCandidateFile(candidateBase, realProjectDir) {
  const relCheck = path.relative(realProjectDir, candidateBase);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;

  const exts = ['.tsx', '.jsx', '.vue', '.ts', '.js'];
  const bases = [candidateBase];
  // Support TS ESM imports like `./Card.js` -> `./Card.tsx`
  const jsExtMatch = /\.(?:mjs|cjs|js)$/i.exec(candidateBase);
  if (jsExtMatch) {
    bases.push(candidateBase.slice(0, -jsExtMatch[0].length));
  }

  const candidates = [];
  for (const b of bases) {
    candidates.push(b);
    for (const ext of exts) candidates.push(`${b}${ext}`);
    for (const ext of exts) candidates.push(path.join(b, `index${ext}`));
  }

  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile() && isContainedRealPath(realProjectDir, c)) {
        return fs.realpathSync(c);
      }
    } catch {
      // not found
    }
  }
  return null;
}

function resolveLocalImport(fromFileAbs, specifier, realProjectDir, aliases) {
  if (!specifier) return null;
  const candidateBases = [];

  if (specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../')) {
    candidateBases.push(path.resolve(path.dirname(fromFileAbs), specifier));
  } else if (aliases.exactAliases.has(specifier)) {
    candidateBases.push(...aliases.exactAliases.get(specifier));
  } else {
    for (const alias of aliases.wildcardAliases) {
      if (specifier.startsWith(alias.prefix)) {
        const rest = specifier.slice(alias.prefix.length);
        for (const base of alias.targetBases) {
          candidateBases.push(path.join(base, rest));
        }
        break;
      }
    }
  }

  for (const base of candidateBases) {
    const resolved = resolveCandidateFile(base, realProjectDir);
    if (resolved) return resolved;
  }
  return null;
}

function resolveBarrelTarget(targetAbs, importedName, realProjectDir, aliases, barrelCache) {
  const ext = path.extname(targetAbs).toLowerCase();
  if (!BARREL_EXTS.has(ext)) return { fileAbs: targetAbs, exportName: importedName };

  let barrelInfo = barrelCache.get(targetAbs);
  if (!barrelInfo) {
    try {
      const raw = fs.readFileSync(targetAbs, 'utf8');
      barrelInfo = parseStaticImportsAndExports(raw);
    } catch {
      barrelInfo = { imports: new Map(), reExports: [] };
    }
    barrelCache.set(targetAbs, barrelInfo);
  }

  const targetName = importedName || 'default';
  for (const reExp of barrelInfo.reExports || []) {
    if (reExp.type === 'named' && reExp.names.has(targetName)) {
      const nextAbs = resolveLocalImport(targetAbs, reExp.specifier, realProjectDir, aliases);
      if (nextAbs) {
        return { fileAbs: nextAbs, exportName: reExp.names.get(targetName) };
      }
    }
  }
  for (const reExp of barrelInfo.reExports || []) {
    if (reExp.type === 'all') {
      const nextAbs = resolveLocalImport(targetAbs, reExp.specifier, realProjectDir, aliases);
      if (nextAbs) {
        return { fileAbs: nextAbs, exportName: targetName };
      }
    }
  }

  return { fileAbs: targetAbs, exportName: targetName };
}

function getComponentSlice(analysis, exportName) {
  if (!analysis.componentMetrics || analysis.componentMetrics.size === 0) {
    return { maxDepth: analysis.maxDepth, usages: analysis.componentUsages || [] };
  }
  let lookupName = exportName;
  if (lookupName === 'default' && analysis.defaultExportName) {
    lookupName = analysis.defaultExportName;
  }
  if (lookupName && analysis.componentMetrics.has(lookupName)) {
    return analysis.componentMetrics.get(lookupName);
  }
  if (analysis.componentMetrics.size === 1 && !exportName) {
    const first = analysis.componentMetrics.values().next().value;
    return first;
  }
  return { maxDepth: analysis.maxDepth, usages: analysis.componentUsages || [] };
}

export function computeCumulativeDepths(fileAnalysesMap, projectDir) {
  let realProjectDir;
  try {
    realProjectDir = fs.realpathSync(projectDir);
  } catch {
    realProjectDir = path.resolve(projectDir);
  }
  const normalizedMap = new Map();
  for (const [k, v] of fileAnalysesMap.entries()) {
    try {
      normalizedMap.set(fs.realpathSync(k), v);
    } catch {
      normalizedMap.set(path.resolve(k), v);
    }
  }

  const aliases = loadPathAliases(realProjectDir);
  const barrelCache = new Map();
  const memo = new Map();
  const visiting = new Set();

  function dfs(fileAbs, exportName = null) {
    const memoKey = `${fileAbs}::${exportName || '*'}`;
    if (memo.has(memoKey)) return memo.get(memoKey);

    const analysis = normalizedMap.get(fileAbs);
    const rel = path.relative(realProjectDir, fileAbs).replace(/\\/g, '/');
    if (!analysis) {
      return { cumulativeDepth: 0, chain: [rel], entryLine: 1, hitCycle: false };
    }

    const slice = getComponentSlice(analysis, exportName);
    let bestDepth = slice.maxDepth;
    let bestChain = [rel];
    let bestLine = analysis.deepestLine || 1;
    let anyHitCycle = false;

    visiting.add(fileAbs);

    for (const usage of slice.usages || []) {
      let targetAbs = usage.specifier
        ? resolveLocalImport(fileAbs, usage.specifier, realProjectDir, aliases)
        : fileAbs;
      let targetExport = usage.importedName || usage.name;

      if (targetAbs && targetAbs !== fileAbs && !normalizedMap.has(targetAbs)) {
        const forwarded = resolveBarrelTarget(targetAbs, targetExport, realProjectDir, aliases, barrelCache);
        targetAbs = forwarded.fileAbs;
        targetExport = forwarded.exportName;
      } else if (targetAbs && targetAbs !== fileAbs && normalizedMap.has(targetAbs)) {
        const targetAnalysis = normalizedMap.get(targetAbs);
        if (targetAnalysis.reExports?.length > 0 && !getComponentSlice(targetAnalysis, targetExport).maxDepth) {
          const forwarded = resolveBarrelTarget(targetAbs, targetExport, realProjectDir, aliases, barrelCache);
          targetAbs = forwarded.fileAbs;
          targetExport = forwarded.exportName;
        }
      }

      if (!targetAbs || !normalizedMap.has(targetAbs)) continue;

      if (targetAbs === fileAbs) {
        // Same-file component composition (only when distinct component)
        if (targetExport && targetExport !== exportName && analysis.componentMetrics?.has(targetExport)) {
          const sameRes = getComponentSlice(analysis, targetExport);
          const total = usage.depthAtUse + sameRes.maxDepth;
          if (total > bestDepth) {
            bestDepth = total;
            bestChain = [rel];
            bestLine = usage.line || bestLine;
          }
        }
        continue;
      }

      if (visiting.has(targetAbs)) {
        anyHitCycle = true;
        continue;
      }

      const childRes = dfs(targetAbs, targetExport);
      if (childRes.hitCycle) anyHitCycle = true;
      const total = usage.depthAtUse + childRes.cumulativeDepth;
      if (total > bestDepth) {
        bestDepth = total;
        bestChain = [rel, ...childRes.chain];
        bestLine = usage.line || bestLine;
      }
    }

    visiting.delete(fileAbs);
    const result = {
      cumulativeDepth: bestDepth,
      chain: bestChain,
      entryLine: bestLine,
      hitCycle: anyHitCycle,
    };
    if (!anyHitCycle) {
      memo.set(memoKey, result);
    }
    return result;
  }

  const results = [];
  for (const [fileAbs, analysis] of normalizedMap.entries()) {
    const res = dfs(fileAbs, null);
    results.push({
      file: path.relative(realProjectDir, fileAbs).replace(/\\/g, '/'),
      localDepth: analysis.maxDepth,
      cumulativeDepth: res.cumulativeDepth,
      chain: res.chain,
      entryLine: res.entryLine,
    });
  }

  results.sort((a, b) => b.cumulativeDepth - a.cumulativeDepth || b.localDepth - a.localDepth);
  return results;
}

export function buildNestingAudit({ fileAnalysesMap, projectDir, meta, findings }) {
  const isTaroProject = Boolean(meta?.stack?.startsWith('taro-'));
  const taroBaseLevelInfo = detectTaroBaseLevel(projectDir, meta);
  const baseLevel = taroBaseLevelInfo?.baseLevel ?? DEFAULT_TARO_BASE_LEVEL;
  const cumulativeResults = computeCumulativeDepths(fileAnalysesMap, projectDir);
  const cumulativeByFile = new Map(cumulativeResults.map((r) => [r.file, r]));

  let customWrapperCount = 0;
  let maxSingleFileDepth = 0;
  let maxCumulativeDepth = 0;
  let maxLoopDepth = 0;
  const perFileStats = [];

  for (const [fileAbs, analysis] of fileAnalysesMap.entries()) {
    const rel = path.relative(projectDir, fileAbs).replace(/\\/g, '/');
    const isWxmlFile = fileAbs.endsWith('.wxml');
    const isVueFile = fileAbs.endsWith('.vue');
    const useTaroRules = isTaroProject && !isWxmlFile;

    customWrapperCount += analysis.customWrapperCount || 0;
    if (analysis.maxDepth > maxSingleFileDepth) maxSingleFileDepth = analysis.maxDepth;
    if (analysis.maxLoopDepth > maxLoopDepth) maxLoopDepth = analysis.maxLoopDepth;

    const cum = cumulativeByFile.get(rel);
    if (cum && cum.cumulativeDepth > maxCumulativeDepth) maxCumulativeDepth = cum.cumulativeDepth;

    perFileStats.push({
      file: rel,
      maxDepth: analysis.maxDepth,
      maxLoopDepth: analysis.maxLoopDepth,
      nodeCount: analysis.nodeCount,
      deepestLine: analysis.deepestLine,
    });

    // 1. Single-file + Cumulative DOM depth (merged to at most 1 PERF_DOM_DEEP_NESTING per file)
    if (useTaroRules) {
      const p1SingleThresh = Math.min(baseLevel, Math.max(6, baseLevel - 4));
      const p2SingleThresh = Math.min(8, Math.max(4, p1SingleThresh - 2));
      const p2CumThresh = Math.max(4, Math.min(baseLevel - 1, baseLevel - 5));

      const hasChain = Boolean(cum && cum.chain.length > 1 && cum.cumulativeDepth > analysis.maxDepth);
      const cumSev = hasChain
        ? cum.cumulativeDepth >= baseLevel
          ? 'P1'
          : cum.cumulativeDepth >= p2CumThresh
            ? 'P2'
            : null
        : null;
      const singleSev =
        analysis.maxDepth >= p1SingleThresh ? 'P1' : analysis.maxDepth >= p2SingleThresh ? 'P2' : null;

      const wrapperHint = isVueFile
        ? 'Flatten redundant single-child <view> wrappers, pass classes directly to UI components, avoid keeping hidden heavy tab/popup subtrees mounted, or isolate deep subtrees with <custom-wrapper>.'
        : 'Flatten redundant single-child <View> wrappers, pass className/slot class props directly to UI components, avoid keeping hidden heavy tab/popup subtrees mounted, or isolate deep subtrees with <CustomWrapper>.';

      if (cumSev === 'P1' || (cumSev === 'P2' && singleSev !== 'P1')) {
        findings.push({
          severity: cumSev,
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: cum.entryLine || analysis.deepestLine,
          message:
            cumSev === 'P1'
              ? `Cross-component cumulative DOM depth reaches ${cum.cumulativeDepth} levels (single-file=${analysis.maxDepth}; meets/exceeds Taro baseLevel=${baseLevel}; chain: ${cum.chain.join(' -> ')}), risking <comp> custom-component recursion.`
              : `Cross-component cumulative DOM depth reaches ${cum.cumulativeDepth} levels (single-file=${analysis.maxDepth}; Taro baseLevel=${baseLevel}; chain: ${cum.chain.join(' -> ')}); UI-library slot wrappers can add 2-4 extra WXML levels.`,
          suggestion: wrapperHint,
        });
      } else if (singleSev) {
        findings.push({
          severity: singleSev,
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: analysis.deepestLine,
          message:
            singleSev === 'P1'
              ? `Single-file template/JSX nesting reaches ${analysis.maxDepth} DOM levels (Taro baseLevel=${baseLevel}); UI-library slot wrappers can push rendered WXML past baseLevel and trigger <comp> custom-component recursion.`
              : `Single-file template/JSX nesting reaches ${analysis.maxDepth} DOM levels (Taro baseLevel=${baseLevel}).`,
          suggestion: wrapperHint,
        });
      }
    } else {
      if (analysis.maxDepth >= 16 || analysis.nodeCount >= 600) {
        findings.push({
          severity: 'P1',
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: analysis.deepestLine,
          message: `WXML nesting reaches ${analysis.maxDepth} levels (${analysis.nodeCount} nodes), increasing WebView layout/re-render cost.`,
          suggestion:
            'Flatten redundant <view> wrappers, replace wrapper <view> around conditionals/loops with <block>, or split heavy sections into custom components.',
        });
      } else if (analysis.maxDepth > 12 || analysis.nodeCount >= 300) {
        findings.push({
          severity: 'P2',
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: analysis.deepestLine,
          message: `WXML nesting reaches ${analysis.maxDepth} levels (${analysis.nodeCount} nodes).`,
          suggestion: 'Keep WXML depth <= 12 and total page nodes well under 1000 for smooth rendering on low-end devices.',
        });
      }
    }

    // 2. List item (.map() / wx:for / v-for) nesting depth
    const listLoopLabel = isWxmlFile ? 'wx:for' : isVueFile ? 'v-for' : '.map()';
    const listFixHint = isWxmlFile
      ? 'Remove redundant wrapper <view> nodes inside wx:for items, flatten nested item subtrees, and paginate or virtualize large lists.'
      : isVueFile
        ? 'Remove redundant wrapper <view> nodes inside v-for items, flatten nested card/row item subtrees, and paginate or virtualize large lists.'
        : 'Remove redundant wrapper <View> nodes inside list items, flatten nested card/row item subtrees, and paginate or virtualize large lists.';

    if (analysis.maxLoopDepth >= 9 || analysis.maxNestedLoopDepth >= 8) {
      const triggeredByNested = analysis.maxNestedLoopDepth >= 8 && analysis.maxLoopDepth < 9;
      findings.push({
        severity: 'P1',
        ruleId: 'PERF_LIST_ITEM_DEEP_NESTING',
        file: rel,
        line: triggeredByNested ? analysis.deepestNestedLoopLine : analysis.deepestLoopLine,
        message: `List loop (${listLoopLabel}, max loop nesting=${analysis.maxLoopNesting}) renders at DOM depth ${triggeredByNested ? analysis.maxNestedLoopDepth : analysis.maxLoopDepth}, multiplying WXML nodes and setData payload size by N items.`,
        suggestion: listFixHint,
      });
    } else if (analysis.maxLoopDepth >= 8 || (analysis.maxLoopDepth >= 6 && analysis.maxLoopItemDepth >= 4)) {
      findings.push({
        severity: 'P2',
        ruleId: 'PERF_LIST_ITEM_DEEP_NESTING',
        file: rel,
        line: analysis.deepestLoopLine,
        message: `List loop (${listLoopLabel}) renders at DOM depth ${analysis.maxLoopDepth} (item subtree depth=${analysis.maxLoopItemDepth}).`,
        suggestion:
          'Check for unnecessary inner flex/padding wrappers inside repeated list items to cut per-item node count and setData diff size.',
      });
    }

    // 3. Redundant bare / key-only <View> wrappers (capped at 3 per file)
    const wrapperTagSuggestion = isWxmlFile
      ? 'Remove the unstyled wrapper or replace it with <block> where a grouping node is needed.'
      : isVueFile
        ? 'Remove the unstyled wrapper or replace it with <template> where a grouping node is needed.'
        : 'Remove the unstyled wrapper or replace <View key={...}> with a Fragment <> / <Fragment key={...}>.';

    for (const rw of analysis.redundantWrappers.slice(0, 3)) {
      findings.push({
        severity: 'P2',
        ruleId: 'PERF_REDUNDANT_WRAPPER',
        file: rel,
        line: rw.line,
        message: `Redundant <View>/<view> (${rw.reason}) adds an unnecessary WXML layer.`,
        suggestion: wrapperTagSuggestion,
      });
    }
  }

  perFileStats.sort((a, b) => b.maxDepth - a.maxDepth || b.maxLoopDepth - a.maxLoopDepth);

  return {
    taroBaseLevel: taroBaseLevelInfo?.baseLevel ?? null,
    taroBaseLevelSource: taroBaseLevelInfo?.source ?? null,
    filesAnalyzed: fileAnalysesMap.size,
    customWrapperCount,
    maxSingleFileDepth,
    maxCumulativeDepth,
    maxLoopDepth,
    topDeepestFiles: perFileStats.slice(0, 10),
    topCumulativeRoots: cumulativeResults.slice(0, 10),
  };
}

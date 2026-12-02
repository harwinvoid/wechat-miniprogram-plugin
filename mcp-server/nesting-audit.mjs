import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TARO_BASE_LEVEL = 16;
const MIN_BASE_LEVEL = 1;
const MAX_BASE_LEVEL = 64;

const NON_DOM_WXML_TAGS = new Set(['block', 'template', 'wxs', 'import', 'include', 'slot']);
const VUE_VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'track', 'wbr', 'area', 'base', 'col', 'embed', 'param']);
const JSX_FRAGMENT_TAGS = new Set(['', 'Fragment', 'React.Fragment', 'Block']);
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

const REGEX_PREV_CHARS = new Set([
  '',
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '\n',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
  '<',
  '>',
]);
const REGEX_PREV_WORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'yield',
  'await',
  'else',
  'do',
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

function buildLineOffsets(content) {
  const offsets = [0];
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

function getLine(offsets, index) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] <= index) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

function stripJsCommentsPreserveOffsets(content) {
  const len = content.length;
  const out = new Array(len);
  let i = 0;
  let lastSigChar = '';
  let lastWord = '';

  while (i < len) {
    const ch = content[i];
    const next = i + 1 < len ? content[i + 1] : '';

    if (ch === '/' && next === '/') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < len && content[i] !== '\n') out[i++] = ' ';
      continue;
    }

    if (ch === '/' && next === '*') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < len) {
        if (content[i] === '*' && i + 1 < len && content[i + 1] === '/') {
          out[i++] = ' ';
          out[i++] = ' ';
          break;
        }
        out[i] = content[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out[i++] = quote;
      while (i < len) {
        const c = content[i];
        if (c === '\\') {
          out[i] = c;
          i += 1;
          if (i < len) {
            out[i] = content[i];
            i += 1;
          }
          continue;
        }
        out[i++] = c;
        if (c === quote) break;
      }
      lastSigChar = quote;
      lastWord = '';
      continue;
    }

    if (ch === '/' && (REGEX_PREV_CHARS.has(lastSigChar) || REGEX_PREV_WORDS.has(lastWord))) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < len && content[j] !== '\n') {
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
          while (j < len && /[a-zA-Z]/.test(content[j])) j += 1;
          break;
        }
        j += 1;
      }
      if (closed) {
        for (let k = i; k < j; k += 1) out[k] = content[k];
        i = j;
        lastSigChar = '/';
        lastWord = '';
        continue;
      }
    }

    out[i] = ch;
    if (/[A-Za-z0-9_$]/.test(ch)) {
      lastWord = /[A-Za-z0-9_$]/.test(lastSigChar) ? lastWord + ch : ch;
      lastSigChar = ch;
    } else if (ch === '\n' || !/\s/.test(ch)) {
      lastSigChar = ch;
      lastWord = '';
    }
    i += 1;
  }

  return out.join('');
}

function stripWxmlCommentsPreserveOffsets(content) {
  return content.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

export function detectTaroBaseLevel(projectDir, meta) {
  if (!meta?.stack?.startsWith('taro-')) return null;

  const configCandidates = [];
  if (meta.taroProjectConfig) configCandidates.push(meta.taroProjectConfig);
  for (const name of ['dev.ts', 'dev.js', 'prod.ts', 'prod.js', 'index.ts', 'index.js']) {
    const p = path.join(projectDir, 'config', name);
    if (!configCandidates.includes(p) && fs.existsSync(p)) {
      configCandidates.push(p);
    }
  }

  for (const cfgPath of configCandidates) {
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const stripped = stripJsCommentsPreserveOffsets(raw);
      const m = /\bbaseLevel\s*:\s*(\d+)\b/.exec(stripped);
      if (m) {
        const val = Number(m[1]);
        if (Number.isInteger(val) && val >= MIN_BASE_LEVEL && val <= MAX_BASE_LEVEL) {
          return { baseLevel: val, source: 'config' };
        }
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

function extractVueTemplateSlice(raw) {
  const noComments = stripWxmlCommentsPreserveOffsets(raw);
  const openRe = /<template(?:\s|>|\/)/gi;
  let m;
  while ((m = openRe.exec(noComments)) !== null) {
    // Find tag end
    let j = m.index + 9;
    let quote = null;
    while (j < noComments.length) {
      const ch = noComments[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= noComments.length) return null;
    if (noComments[j - 1] === '/') continue;

    // Track nested <template> tags
    let depth = 1;
    let cursor = j + 1;
    const tagRe = /<\/?template(?:\s[^>]*)?>/gi;
    tagRe.lastIndex = cursor;
    let tm;
    while ((tm = tagRe.exec(noComments)) !== null) {
      const text = tm[0];
      if (text.startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          return {
            slice: noComments.slice(j + 1, tm.index),
            baseOffset: j + 1,
          };
        }
      } else if (!text.endsWith('/>')) {
        depth += 1;
      }
    }
    return { slice: noComments.slice(j + 1), baseOffset: j + 1 };
  }
  return null;
}

function parseMarkupAttrNames(attrsText) {
  const names = [];
  const len = attrsText.length;
  let i = 0;
  while (i < len) {
    while (i < len && /[\s/]/.test(attrsText[i])) i += 1;
    if (i >= len) break;
    const start = i;
    while (i < len && !/[\s=/>]/.test(attrsText[i])) i += 1;
    const name = attrsText.slice(start, i);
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
        while (i < len && !/[\s>]/.test(attrsText[i])) i += 1;
      }
    }
  }
  return names;
}

function checkRedundantWrapper(frame, parentFrame, lineOffsets, redundantWrappers) {
  if (frame.childCount === 1 && frame.soleBareViewCandidate) {
    redundantWrappers.push(frame.soleBareViewCandidate);
  }
  if (!frame.isViewTag || !frame.isBareOrKeyOnly || frame.childCount !== 1) return;
  const wrapsView = frame.singleChildTag === 'view' || frame.singleChildTag === 'View';
  const keyOnlyLoopOrComp =
    frame.keyOnly && (frame.inLoop || Boolean(frame.singleChildTag) || frame.singleChildIsExpr);
  if (wrapsView || keyOnlyLoopOrComp) {
    redundantWrappers.push({
      line: getLine(lineOffsets, frame.index),
      reason: frame.keyOnly ? 'key-only wrapper' : 'single-child View wrapping View',
    });
  } else if (parentFrame && parentFrame.childCount === 1) {
    parentFrame.soleBareViewCandidate = {
      line: getLine(lineOffsets, frame.index),
      reason: 'sole-child bare View wrapper',
    };
  }
}

export function analyzeWxmlOrVueTemplate(content, { isVue = false, lineOffsets: providedOffsets } = {}) {
  const lineOffsets = providedOffsets || buildLineOffsets(content);
  let scanText;
  let baseOffset = 0;

  if (isVue) {
    const extracted = extractVueTemplateSlice(content);
    if (!extracted) {
      return {
        maxDepth: 0,
        deepestLine: 1,
        deepestTag: null,
        maxLoopDepth: 0,
        deepestLoopLine: 1,
        maxLoopNesting: 0,
        nodeCount: 0,
        customWrapperCount: 0,
        redundantWrappers: [],
        imports: new Map(),
        componentUsages: [],
      };
    }
    scanText = extracted.slice;
    baseOffset = extracted.baseOffset;
  } else {
    scanText = stripWxmlCommentsPreserveOffsets(content);
  }

  const stack = [];
  let domDepth = 0;
  let loopCount = 0;
  let maxDepth = 0;
  let deepestLine = 1;
  let deepestTag = null;
  let maxLoopDepth = 0;
  let deepestLoopLine = 1;
  let maxLoopNesting = 0;
  let nodeCount = 0;
  let customWrapperCount = 0;
  const redundantWrappers = [];

  const len = scanText.length;
  let i = 0;

  while (i < len) {
    const lt = scanText.indexOf('<', i);
    const chunkEnd = lt === -1 ? len : lt;
    if (stack.length > 0 && chunkEnd > i) {
      const textBetween = scanText.slice(i, chunkEnd);
      if (/\S/.test(textBetween)) {
        stack[stack.length - 1].childCount += 1;
      }
    }
    if (lt === -1) break;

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
          if (popped.isLoop) loopCount -= 1;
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

    let j = nameEnd;
    let quote = null;
    let mustacheDepth = 0;
    let foundEnd = -1;
    while (j < len) {
      const ch = scanText[j];
      if (ch === '{' && scanText[j + 1] === '{') {
        mustacheDepth += 1;
        j += 2;
        continue;
      }
      if (ch === '}' && scanText[j + 1] === '}' && mustacheDepth > 0) {
        mustacheDepth -= 1;
        j += 2;
        continue;
      }
      if (mustacheDepth === 0) {
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '>') {
          foundEnd = j;
          break;
        }
      }
      j += 1;
    }
    if (foundEnd === -1) break;

    const attrsText = scanText.slice(nameEnd, foundEnd);
    const selfClosing = /\/\s*$/.test(attrsText) || (isVue && VUE_VOID_TAGS.has(lowerTag));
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
    const nextLoopCount = isLoop ? loopCount + 1 : loopCount;
    const absIdx = baseOffset + lt;

    if (countsAsDom) {
      nodeCount += 1;
      if (lowerTag === 'custom-wrapper') customWrapperCount += 1;
      if (nextDomDepth > maxDepth) {
        maxDepth = nextDomDepth;
        deepestLine = getLine(lineOffsets, absIdx);
        deepestTag = tagName;
      }
      if (nextLoopCount > 0) {
        if (nextDomDepth > maxLoopDepth) {
          maxLoopDepth = nextDomDepth;
          deepestLoopLine = getLine(lineOffsets, absIdx);
        }
        if (nextLoopCount > maxLoopNesting) {
          maxLoopNesting = nextLoopCount;
        }
      }
    }

    if (!selfClosing) {
      domDepth = nextDomDepth;
      loopCount = nextLoopCount;
      stack.push({
        tagName,
        lowerTag,
        countsAsDom,
        isLoop,
        inLoop: nextLoopCount > 0,
        isViewTag,
        keyOnly,
        isBareOrKeyOnly,
        childCount: 0,
        singleChildTag: null,
        singleChildIsExpr: false,
        index: absIdx,
      });
    }

    i = foundEnd + 1;
  }

  return {
    maxDepth,
    deepestLine,
    deepestTag,
    maxLoopDepth,
    deepestLoopLine,
    maxLoopNesting,
    nodeCount,
    customWrapperCount,
    redundantWrappers,
    imports: new Map(),
    componentUsages: [],
  };
}

function parseStaticImports(rawContent) {
  const clean = stripJsCommentsPreserveOffsets(rawContent);
  const imports = new Map();
  const importRe = /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(clean)) !== null) {
    const clause = m[1].trim();
    const spec = m[2].trim();
    if (!clause || clause.startsWith('{') === false) {
      const defMatch = /^([A-Za-z_$][\w$]*)/.exec(clause);
      if (defMatch) imports.set(defMatch[1], spec);
    }
    const braceMatch = /\{([\s\S]*?)\}/.exec(clause);
    if (braceMatch) {
      for (const part of braceMatch[1].split(',')) {
        const cleaned = part.replace(/\btype\s+/, '').trim();
        if (!cleaned) continue;
        const asMatch = /^[A-Za-z_$][\w$]*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(cleaned);
        if (asMatch) imports.set(asMatch[1], spec);
        else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) imports.set(cleaned, spec);
      }
    }
  }
  return imports;
}

function collectClosingTagNames(content) {
  const names = new Set();
  const re = /<\/([A-Za-z0-9_$.-]*)\s*>/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    names.add(m[1]);
  }
  return names;
}

function isTsGenericLookahead(src, afterNameIdx) {
  let k = afterNameIdx;
  while (k < src.length && /\s/.test(src[k])) k += 1;
  if (k >= src.length) return false;
  const ch = src[k];
  if (ch === ',' || ch === '=') return true;
  if (src.slice(k, k + 7) === 'extends' && /[\s{[\w(]/.test(src[k + 7] || '')) {
    return true;
  }
  return false;
}

export function analyzeJsxFile(content, { lineOffsets: providedOffsets } = {}) {
  const lineOffsets = providedOffsets || buildLineOffsets(content);
  const imports = parseStaticImports(content);
  const closingTagNames = collectClosingTagNames(content);

  const len = content.length;
  const modeStack = [{ type: 'js', delimStack: [], expectExpr: true, lastSigChar: '', lastWord: '' }];
  const jsxStack = [];

  let domDepth = 0;
  let mapCount = 0;
  let maxDepth = 0;
  let deepestLine = 1;
  let deepestTag = null;
  let maxLoopDepth = 0;
  let deepestLoopLine = 1;
  let maxLoopNesting = 0;
  let nodeCount = 0;
  let customWrapperCount = 0;
  const redundantWrappers = [];
  const componentUsages = [];

  let i = 0;

  function currentMode() {
    return modeStack[modeStack.length - 1];
  }

  function skipJsComment() {
    if (content[i] === '/' && content[i + 1] === '/') {
      i += 2;
      while (i < len && content[i] !== '\n') i += 1;
      return true;
    }
    if (content[i] === '/' && content[i + 1] === '*') {
      i += 2;
      while (i < len) {
        if (content[i] === '*' && content[i + 1] === '/') {
          i += 2;
          return true;
        }
        i += 1;
      }
      return true;
    }
    return false;
  }

  function scanJsxOpenTag(ltIndex) {
    // Fragment <>
    if (content[ltIndex + 1] === '>') {
      if (!closingTagNames.has('')) return false;
      i = ltIndex + 2;
      if (jsxStack.length > 0) {
        const parent = jsxStack[jsxStack.length - 1];
        parent.childCount += 1;
        parent.singleChildTag = null;
      }
      const frame = {
        tagName: '',
        countsAsDom: false,
        inLoop: mapCount > 0,
        isViewTag: false,
        keyOnly: false,
        isBareOrKeyOnly: false,
        childCount: 0,
        singleChildTag: null,
        singleChildIsExpr: false,
        index: ltIndex,
      };
      jsxStack.push(frame);
      modeStack.push({ type: 'jsx_children', frame });
      return true;
    }

    let nameEnd = ltIndex + 1;
    while (nameEnd < len && /[A-Za-z0-9_$.-]/.test(content[nameEnd])) nameEnd += 1;
    const tagName = content.slice(ltIndex + 1, nameEnd);
    if (!tagName || !/^[A-Za-z_$]/.test(tagName)) return false;

    const sep = content[nameEnd];
    if (sep && !/[\s/>]/.test(sep)) return false;

    if (isTsGenericLookahead(content, nameEnd)) return false;

    // Scan attributes while preserving { ... } JSX expressions
    const attrNames = [];
    let selfClosing = false;
    let foundEnd = -1;
    let j = nameEnd;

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
        // Spread `{...props}` or stray `{}` in attr list: scan balanced braces
        attrNames.push('{...}');
        j += 1;
        let braceDepth = 1;
        while (j < len && braceDepth > 0) {
          if (content[j] === "'" || content[j] === '"' || content[j] === '`') {
            const q = content[j++];
            while (j < len) {
              if (content[j] === '\\') {
                j += 2;
                continue;
              }
              if (content[j] === q) {
                j += 1;
                break;
              }
              j += 1;
            }
            continue;
          }
          if (content[j] === '{') braceDepth += 1;
          else if (content[j] === '}') braceDepth -= 1;
          j += 1;
        }
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        const aStart = j;
        while (j < len && /[A-Za-z0-9_$-]/.test(content[j])) j += 1;
        const aName = content.slice(aStart, j);
        attrNames.push(aName);
        while (j < len && /\s/.test(content[j])) j += 1;
        if (content[j] === '=') {
          j += 1;
          while (j < len && /\s/.test(content[j])) j += 1;
          if (content[j] === '"' || content[j] === "'") {
            const q = content[j++];
            while (j < len) {
              if (content[j] === '\\') {
                j += 2;
                continue;
              }
              if (content[j] === q) {
                j += 1;
                break;
              }
              j += 1;
            }
          } else if (content[j] === '{') {
            // Defer scanning attribute expression via recursive/inline mode by pausing?
            // Simpler: record attr span and scan nested JSX inside it via modeStack if needed!
            // Actually we can push the tag AFTER scanning attributes only if we don't skip JSX inside `{...}`!
            // So let's push a temporary 'jsx_attr_value' or handle attr scanning via state machine below.
            break;
          }
        }
        continue;
      }
      // Unexpected token in tag header -> abort as non-JSX (e.g. comparison `a < b`)
      return false;
    }

    // If we stopped at `= {` inside attributes, switch to incremental attribute scanning mode
    if (foundEnd === -1 && j < len && content[j] === '{') {
      if (!selfClosing && !closingTagNames.has(tagName)) {
        // Still could be self-closing later after `{...}`! So allow if either `/>` or closing tag exists.
        // We check closingTagNames only if we finish scanning and it wasn't self-closing.
      }
    } else if (foundEnd === -1) {
      return false;
    } else if (!selfClosing && !closingTagNames.has(tagName)) {
      return false;
    }

    // Use full state-machine attribute mode whenever attributes exist or foundEnd wasn't reached
    if (foundEnd === -1) {
      // Save position to restore if aborted
      const savedI = i;
      i = nameEnd;
      modeStack.push({
        type: 'jsx_attrs',
        ltIndex,
        savedI,
        tagName,
        attrNames: [],
        expectVal: false,
      });
      return true;
    }

    finalizeOpenTag({
      ltIndex,
      tagName,
      attrNames,
      selfClosing,
      nextIndex: foundEnd,
    });
    return true;
  }

  function finalizeOpenTag({ ltIndex, tagName, attrNames, selfClosing, nextIndex }) {
    const countsAsDom = !JSX_FRAGMENT_TAGS.has(tagName);
    const nextDomDepth = countsAsDom ? domDepth + 1 : domDepth;

    if (jsxStack.length > 0) {
      const parent = jsxStack[jsxStack.length - 1];
      parent.childCount += 1;
      parent.singleChildTag = parent.childCount === 1 ? tagName : null;
    }

    if (countsAsDom) {
      nodeCount += 1;
      if (tagName === 'CustomWrapper') customWrapperCount += 1;
      if (nextDomDepth > maxDepth) {
        maxDepth = nextDomDepth;
        deepestLine = getLine(lineOffsets, ltIndex);
        deepestTag = tagName;
      }
      if (mapCount > 0) {
        if (nextDomDepth > maxLoopDepth) {
          maxLoopDepth = nextDomDepth;
          deepestLoopLine = getLine(lineOffsets, ltIndex);
        }
        if (mapCount > maxLoopNesting) maxLoopNesting = mapCount;
      }

      const baseIdent = tagName.split('.')[0];
      if (/^[A-Z]/.test(baseIdent) && !TARO_BUILTIN_TAGS.has(baseIdent) && imports.has(baseIdent)) {
        componentUsages.push({
          name: baseIdent,
          specifier: imports.get(baseIdent),
          depthAtUse: domDepth,
          line: getLine(lineOffsets, ltIndex),
        });
      }
    }

    if (!selfClosing) {
      const isViewTag = tagName === 'View';
      const keyOnly = attrNames.length === 1 && attrNames[0] === 'key';
      const isBareOrKeyOnly = attrNames.length === 0 || keyOnly;
      domDepth = nextDomDepth;
      const frame = {
        tagName,
        countsAsDom,
        inLoop: mapCount > 0,
        isViewTag,
        keyOnly,
        isBareOrKeyOnly,
        childCount: 0,
        singleChildTag: null,
        singleChildIsExpr: false,
        index: ltIndex,
      };
      jsxStack.push(frame);
      modeStack.push({ type: 'jsx_children', frame });
    } else {
      // Completed a self-closing JSX element inside JS expression
      const top = currentMode();
      if (top.type === 'js') {
        top.expectExpr = false;
        top.lastSigChar = '>';
        top.lastWord = '';
      }
    }

    i = nextIndex;
  }

  while (i < len) {
    const mode = currentMode();

    if (mode.type === 'jsx_attrs') {
      const ch = content[i];
      if (skipJsComment()) continue;
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '/' && content[i + 1] === '>') {
        const { ltIndex, tagName, attrNames } = mode;
        modeStack.pop();
        finalizeOpenTag({ ltIndex, tagName, attrNames, selfClosing: true, nextIndex: i + 2 });
        continue;
      }
      if (ch === '>') {
        const { ltIndex, savedI, tagName, attrNames } = mode;
        modeStack.pop();
        if (!closingTagNames.has(tagName)) {
          i = savedI + 1;
          continue;
        }
        finalizeOpenTag({ ltIndex, tagName, attrNames, selfClosing: false, nextIndex: i + 1 });
        continue;
      }
      if (ch === '{') {
        if (!mode.expectVal) mode.attrNames.push('{...}');
        mode.expectVal = false;
        i += 1;
        modeStack.push({
          type: 'js',
          delimStack: [{ kind: '{', isMapCall: false, isAttrExpr: true }],
          expectExpr: true,
          lastSigChar: '{',
          lastWord: '',
        });
        continue;
      }
      if (ch === '=') {
        mode.expectVal = true;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        mode.expectVal = false;
        const q = ch;
        i += 1;
        while (i < len) {
          if (content[i] === '\\') {
            i += 2;
            continue;
          }
          if (content[i] === q) {
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        const start = i;
        while (i < len && /[A-Za-z0-9_$-]/.test(content[i])) i += 1;
        mode.attrNames.push(content.slice(start, i));
        mode.expectVal = false;
        continue;
      }
      // Malformed/non-JSX fallback
      const { savedI } = mode;
      modeStack.pop();
      i = savedI + 1;
      continue;
    }

    if (mode.type === 'jsx_children') {
      const ch = content[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '{') {
        // JSX comment `{/* ... */}`
        if (content[i + 1] === '/' && content[i + 2] === '*') {
          i += 3;
          while (i < len && !(content[i] === '*' && content[i + 1] === '/')) i += 1;
          i += 2;
          while (i < len && /\s/.test(content[i])) i += 1;
          if (content[i] === '}') i += 1;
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
        });
        continue;
      }
      if (ch === '<' && content[i + 1] === '/') {
        const gt = content.indexOf('>', i + 2);
        if (gt === -1) break;
        const closeName = content.slice(i + 2, gt).trim();
        // Pop matching JSX tag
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
            checkRedundantWrapper(popped, parentFrame, lineOffsets, redundantWrappers);
          }
          const parentMode = currentMode();
          if (parentMode.type === 'js') {
            parentMode.expectExpr = false;
            parentMode.lastSigChar = '>';
            parentMode.lastWord = '';
          }
        }
        i = gt + 1;
        continue;
      }
      if (ch === '<') {
        if (scanJsxOpenTag(i)) continue;
      }
      // Text node inside JSX children
      mode.frame.childCount += 1;
      mode.frame.singleChildTag = null;
      while (i < len && content[i] !== '<' && content[i] !== '{') i += 1;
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

    if (skipJsComment()) continue;

    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      while (i < len) {
        if (content[i] === '\\') {
          i += 2;
          continue;
        }
        if (content[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      mode.expectExpr = false;
      mode.lastSigChar = q;
      mode.lastWord = '';
      continue;
    }

    if (ch === '`') {
      i += 1;
      modeStack.push({ type: 'template' });
      continue;
    }

    // Regex literal check
    if (ch === '/' && (REGEX_PREV_CHARS.has(mode.lastSigChar) || REGEX_PREV_WORDS.has(mode.lastWord))) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < len && content[j] !== '\n') {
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
          while (j < len && /[a-zA-Z]/.test(content[j])) j += 1;
          break;
        }
        j += 1;
      }
      if (closed) {
        i = j;
        mode.expectExpr = false;
        mode.lastSigChar = '/';
        mode.lastWord = '';
        continue;
      }
    }

    // Arrow `=>`
    if (ch === '=' && content[i + 1] === '>') {
      i += 2;
      mode.expectExpr = true;
      mode.lastSigChar = '=>';
      mode.lastWord = '';
      continue;
    }

    // Possible JSX opening tag
    if (ch === '<' && mode.expectExpr) {
      if (scanJsxOpenTag(i)) continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      const isMapCall =
        ch === '(' &&
        mode.lastSigChar !== '.' &&
        (mode.lastWord === 'map' || mode.lastWord === 'flatMap') &&
        mode.prevBeforeLastWord === '.';
      if (isMapCall) mapCount += 1;
      mode.delimStack.push({ kind: ch, isMapCall });
      mode.expectExpr = true;
      mode.lastSigChar = ch;
      mode.lastWord = '';
      mode.prevBeforeLastWord = '';
      i += 1;
      continue;
    }

    if (ch === ')' || ch === ']' || ch === '}') {
      const topDelim = mode.delimStack.pop();
      if (topDelim?.isMapCall) mapCount -= 1;
      i += 1;
      if (mode.delimStack.length === 0 && (topDelim?.isJsxExpr || topDelim?.isAttrExpr || topDelim?.isTemplateExpr)) {
        modeStack.pop();
        continue;
      }
      mode.expectExpr = false;
      mode.lastSigChar = ch;
      mode.lastWord = '';
      mode.prevBeforeLastWord = '';
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(content[i])) i += 1;
      const word = content.slice(start, i);
      mode.prevBeforeLastWord = mode.lastSigChar;
      mode.lastWord = word;
      mode.lastSigChar = 'id';
      mode.expectExpr = EXPR_KEYWORDS.has(word);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(content[i])) i += 1;
      mode.expectExpr = false;
      mode.lastSigChar = '0';
      mode.lastWord = '';
      mode.prevBeforeLastWord = '';
      continue;
    }

    // Operators / punctuation
    mode.prevBeforeLastWord = '';
    mode.lastWord = '';
    if ((ch === '+' && content[i + 1] === '+') || (ch === '-' && content[i + 1] === '-')) {
      i += 2;
      mode.lastSigChar = ch;
      mode.expectExpr = false;
      continue;
    }
    mode.lastSigChar = ch;
    mode.expectExpr = !')]}'.includes(ch);
    i += 1;
  }

  return {
    maxDepth,
    deepestLine,
    deepestTag,
    maxLoopDepth,
    deepestLoopLine,
    maxLoopNesting,
    nodeCount,
    customWrapperCount,
    redundantWrappers,
    imports,
    componentUsages,
  };
}

function loadPathAliases(projectDir) {
  const aliases = [];
  for (const cfgName of ['tsconfig.json', 'jsconfig.json']) {
    const cfgPath = path.join(projectDir, cfgName);
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = stripJsCommentsPreserveOffsets(fs.readFileSync(cfgPath, 'utf8')).replace(/,\s*([}\]])/g, '$1');
      const parsed = JSON.parse(raw);
      const baseUrl = parsed?.compilerOptions?.baseUrl || '.';
      const paths = parsed?.compilerOptions?.paths || {};
      for (const [pattern, targets] of Object.entries(paths)) {
        if (!Array.isArray(targets) || targets.length === 0) continue;
        const prefix = pattern.replace(/\*$/, '');
        const target = String(targets[0]).replace(/\*$/, '');
        aliases.push({
          prefix,
          targetBase: path.resolve(projectDir, baseUrl, target),
        });
      }
      break;
    } catch {
      // ignore invalid tsconfig
    }
  }
  if (!aliases.some((a) => a.prefix === '@/')) {
    aliases.push({ prefix: '@/', targetBase: path.resolve(projectDir, 'src') });
  }
  return aliases;
}

function resolveLocalImport(fromFileAbs, specifier, projectDir, aliases) {
  if (!specifier) return null;
  let candidateBase = null;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    candidateBase = path.resolve(path.dirname(fromFileAbs), specifier);
  } else {
    for (const alias of aliases) {
      if (specifier.startsWith(alias.prefix)) {
        candidateBase = path.join(alias.targetBase, specifier.slice(alias.prefix.length));
        break;
      }
    }
  }
  if (!candidateBase) return null;

  const relCheck = path.relative(projectDir, candidateBase);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;

  const exts = ['.tsx', '.jsx', '.vue', '.ts', '.js'];
  const candidates = [candidateBase];
  for (const ext of exts) candidates.push(`${candidateBase}${ext}`);
  for (const ext of exts) candidates.push(path.join(candidateBase, `index${ext}`));

  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return path.resolve(c);
    } catch {
      // not found
    }
  }
  return null;
}

export function computeCumulativeDepths(fileAnalysesMap, projectDir) {
  const aliases = loadPathAliases(projectDir);
  const memo = new Map();
  const visiting = new Set();

  function dfs(fileAbs) {
    if (memo.has(fileAbs)) return memo.get(fileAbs);
    const analysis = fileAnalysesMap.get(fileAbs);
    const rel = path.relative(projectDir, fileAbs).replace(/\\/g, '/');
    if (!analysis) {
      return { cumulativeDepth: 0, chain: [rel] };
    }
    if (visiting.has(fileAbs)) {
      return { cumulativeDepth: analysis.maxDepth, chain: [rel] };
    }

    visiting.add(fileAbs);
    let bestDepth = analysis.maxDepth;
    let bestChain = [rel];

    for (const usage of analysis.componentUsages || []) {
      const targetAbs = resolveLocalImport(fileAbs, usage.specifier, projectDir, aliases);
      if (!targetAbs || visiting.has(targetAbs) || !fileAnalysesMap.has(targetAbs)) continue;
      const childRes = dfs(targetAbs);
      const total = usage.depthAtUse + childRes.cumulativeDepth;
      if (total > bestDepth) {
        bestDepth = total;
        bestChain = [rel, ...childRes.chain];
      }
    }

    visiting.delete(fileAbs);
    const result = { cumulativeDepth: bestDepth, chain: bestChain };
    memo.set(fileAbs, result);
    return result;
  }

  const results = [];
  for (const [fileAbs, analysis] of fileAnalysesMap.entries()) {
    const res = dfs(fileAbs);
    results.push({
      file: path.relative(projectDir, fileAbs).replace(/\\/g, '/'),
      localDepth: analysis.maxDepth,
      cumulativeDepth: res.cumulativeDepth,
      chain: res.chain,
    });
  }

  results.sort((a, b) => b.cumulativeDepth - a.cumulativeDepth || b.localDepth - a.localDepth);
  return results;
}

export function buildNestingAudit({ fileAnalysesMap, projectDir, meta, findings }) {
  const isTaro = Boolean(meta?.stack?.startsWith('taro-'));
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

    // 1. Single-file DOM / JSX / WXML depth
    if (isTaro) {
      const p1SingleThresh = Math.max(10, baseLevel - 4);
      if (analysis.maxDepth >= p1SingleThresh) {
        findings.push({
          severity: 'P1',
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: analysis.deepestLine,
          message: `Single-file JSX/template nesting reaches ${analysis.maxDepth} DOM levels (Taro baseLevel=${baseLevel}); UI library slot wrappers can push rendered WXML past baseLevel and trigger <comp> custom-component recursion.`,
          suggestion:
            'Flatten redundant single-child <View> wrappers, pass className/contentClassName directly to UI components, or isolate deep subtrees with <CustomWrapper>.',
        });
      } else if (analysis.maxDepth >= 8) {
        findings.push({
          severity: 'P2',
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: analysis.deepestLine,
          message: `Single-file JSX/template nesting reaches ${analysis.maxDepth} DOM levels (Taro baseLevel=${baseLevel}).`,
          suggestion:
            'Simplify nested layout wrappers or replace bare container <View> nodes with Fragments <> where styles allow.',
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
      } else if (analysis.maxDepth >= 12 || analysis.nodeCount >= 300) {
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

    // 2. Cross-component cumulative depth (Taro)
    if (isTaro && cum && cum.chain.length > 1) {
      const p2CumThresh = Math.max(10, baseLevel - 5);
      if (cum.cumulativeDepth >= baseLevel) {
        findings.push({
          severity: 'P1',
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: 1,
          message: `Cross-component cumulative DOM depth reaches ${cum.cumulativeDepth} levels (meets/exceeds Taro baseLevel=${baseLevel}; chain: ${cum.chain.join(' -> ')}), risking <comp> custom-component recursion in base.wxml.`,
          suggestion:
            'Flatten wrappers along the deepest chain, avoid mounting hidden Tabs/Popup trees simultaneously (use nav-only Tabs or destroyPopupOnHide), or split boundaries with <CustomWrapper>.',
        });
      } else if (cum.cumulativeDepth >= p2CumThresh && cum.cumulativeDepth > analysis.maxDepth) {
        findings.push({
          severity: 'P2',
          ruleId: 'PERF_DOM_DEEP_NESTING',
          file: rel,
          line: 1,
          message: `Cross-component cumulative DOM depth reaches ${cum.cumulativeDepth} levels (Taro baseLevel=${baseLevel}; chain: ${cum.chain.join(' -> ')}); UI-library slot wrappers can add 2-4 extra WXML levels at runtime.`,
          suggestion:
            'Audit cumulative depth across parent -> child components and flatten wrappers inside hot list items.',
        });
      }
    }

    // 3. List item (.map() / wx:for / v-for) nesting depth
    if (analysis.maxLoopDepth >= 9 || (analysis.maxLoopNesting >= 2 && analysis.maxLoopDepth >= 8)) {
      findings.push({
        severity: 'P1',
        ruleId: 'PERF_LIST_ITEM_DEEP_NESTING',
        file: rel,
        line: analysis.deepestLoopLine,
        message: `List loop (.map/wx:for/v-for, max loop nesting=${analysis.maxLoopNesting}) renders at DOM depth ${analysis.maxLoopDepth}, multiplying WXML nodes and setData payload size by N items.`,
        suggestion:
          'Remove redundant wrapper <View>/<view> nodes inside list items, flatten nested <Card>/<ProductDetailRow> subtrees, and paginate or virtualize large lists.',
      });
    } else if (analysis.maxLoopDepth >= 6) {
      findings.push({
        severity: 'P2',
        ruleId: 'PERF_LIST_ITEM_DEEP_NESTING',
        file: rel,
        line: analysis.deepestLoopLine,
        message: `List loop (.map/wx:for/v-for) renders at DOM depth ${analysis.maxLoopDepth}.`,
        suggestion:
          'Check for unnecessary inner flex/padding wrappers inside repeated list items to cut per-item node count and setData diff size.',
      });
    }

    // 4. Redundant bare / key-only <View> wrappers (capped at 3 per file)
    for (const rw of analysis.redundantWrappers.slice(0, 3)) {
      findings.push({
        severity: 'P2',
        ruleId: 'PERF_REDUNDANT_WRAPPER',
        file: rel,
        line: rw.line,
        message: `Redundant <View>/<view> (${rw.reason}) adds an unnecessary WXML layer.`,
        suggestion:
          'Remove the unstyled wrapper or replace <View key={...}> with a Fragment <> / <Fragment key={...}> (or <block> in WXML).',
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

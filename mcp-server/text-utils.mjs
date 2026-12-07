/**
 * Shared zero-dependency text/lexer utilities for WeChat Mini Program MCP auditing.
 */

export const REGEX_PREV_CHARS = new Set([
  '',
  '(',
  ',',
  '=',
  '=>',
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
  'ctrl)',
]);

export const REGEX_PREV_WORDS = new Set([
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

const CONTROL_HEADER_WORDS = new Set(['if', 'while', 'for', 'with']);

export function buildLineIndex(content) {
  const offsets = [0];
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) {
      offsets.push(i + 1);
    }
  }
  return offsets;
}

export function lineFromIndex(offsets, index) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] <= index) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

/**
 * Linear-time WXML/HTML comment stripper (`<!-- ... -->`) preserving newlines
 * so character offsets and line numbers remain exact without O(N^2) backtracking.
 */
export function stripWxmlComments(content) {
  const len = content.length;
  let idx = content.indexOf('<!--');
  if (idx === -1) return content;

  const parts = [];
  let cursor = 0;
  while (idx !== -1) {
    if (idx > cursor) parts.push(content.slice(cursor, idx));
    const closeIdx = content.indexOf('-->', idx + 4);
    const endIdx = closeIdx === -1 ? len : closeIdx + 3;
    let blanked = '';
    for (let k = idx; k < endIdx; k += 1) {
      blanked += content[k] === '\n' ? '\n' : ' ';
    }
    parts.push(blanked);
    cursor = endIdx;
    if (closeIdx === -1) break;
    idx = content.indexOf('<!--', cursor);
  }
  if (cursor < len) parts.push(content.slice(cursor));
  return parts.join('');
}

export function extractVueScriptPreservingLines(content) {
  const len = content.length;
  const out = new Array(len);
  for (let k = 0; k < len; k += 1) {
    out[k] = content[k] === '\n' ? '\n' : ' ';
  }
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(content)) !== null) {
    const bodyStart = m.index + m[0].indexOf('>') + 1;
    const bodyEnd = bodyStart + m[1].length;
    for (let k = bodyStart; k < bodyEnd; k += 1) {
      out[k] = content[k];
    }
  }
  return out.join('');
}

/**
 * Strip JS/TS comments (`//...`, `/*...* /`) while preserving string literals, regex literals,
 * nested template literal `${...}` expressions, and exact line offsets. When `blankStrings` is
 * true, also blanks string/regex/template-text interiors (keeping delimiters, `${...}` code,
 * and newlines) so structural scanners cannot be misled.
 */
export function sanitizeJsSource(content, { blankStrings = false } = {}) {
  const len = content.length;
  const out = new Array(len);
  let i = 0;
  let lastSigChar = '';
  let lastWord = '';
  const parenStack = [];
  const templateExprDepths = [];

  const scanTemplateChunk = () => {
    while (i < len) {
      const c = content[i];
      if (c === '\\') {
        out[i] = blankStrings ? ' ' : c;
        i += 1;
        if (i < len) {
          out[i] = content[i] === '\n' ? '\n' : blankStrings ? ' ' : content[i];
          i += 1;
        }
        continue;
      }
      if (c === '$' && i + 1 < len && content[i + 1] === '{') {
        out[i++] = '$';
        out[i++] = '{';
        templateExprDepths.push(0);
        lastSigChar = '{';
        lastWord = '';
        return;
      }
      if (c === '`') {
        out[i++] = '`';
        lastSigChar = '`';
        lastWord = '';
        return;
      }
      out[i] = c === '\n' ? '\n' : blankStrings ? ' ' : c;
      i += 1;
    }
  };

  while (i < len) {
    const ch = content[i];
    const next = i + 1 < len ? content[i + 1] : '';

    // Single-line comment
    if (ch === '/' && next === '/') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < len && content[i] !== '\n') {
        out[i++] = ' ';
      }
      continue;
    }

    // Block comment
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

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out[i++] = quote;
      while (i < len) {
        const c = content[i];
        if (c === '\\') {
          out[i] = blankStrings ? ' ' : c;
          i += 1;
          if (i < len) {
            out[i] = content[i] === '\n' ? '\n' : blankStrings ? ' ' : content[i];
            i += 1;
          }
          continue;
        }
        if (c === quote) {
          out[i++] = quote;
          break;
        }
        out[i] = c === '\n' ? '\n' : blankStrings ? ' ' : c;
        i += 1;
      }
      lastSigChar = quote;
      lastWord = '';
      continue;
    }

    // Template literal (supports nested `${ ... }` expressions)
    if (ch === '`') {
      out[i++] = '`';
      scanTemplateChunk();
      continue;
    }

    // Track braces inside active template `${ ... }` expressions
    if (ch === '{' && templateExprDepths.length > 0) {
      templateExprDepths[templateExprDepths.length - 1] += 1;
      out[i++] = '{';
      lastSigChar = '{';
      lastWord = '';
      continue;
    }
    if (ch === '}' && templateExprDepths.length > 0) {
      if (templateExprDepths[templateExprDepths.length - 1] === 0) {
        templateExprDepths.pop();
        out[i++] = '}';
        scanTemplateChunk();
        continue;
      }
      templateExprDepths[templateExprDepths.length - 1] -= 1;
      out[i++] = '}';
      lastSigChar = '}';
      lastWord = '';
      continue;
    }

    // Regex literal heuristic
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
        if (rc === '[') {
          inClass = true;
        } else if (rc === ']') {
          inClass = false;
        } else if (rc === '/' && !inClass) {
          closed = true;
          j += 1;
          while (j < len && /[a-zA-Z]/.test(content[j])) j += 1;
          break;
        }
        j += 1;
      }
      if (closed) {
        out[i] = '/';
        for (let k = i + 1; k < j; k += 1) {
          out[k] = blankStrings && k < j - 1 ? ' ' : content[k];
        }
        i = j;
        lastSigChar = '/';
        lastWord = '';
        continue;
      }
    }

    // Arrow `=>`
    if (ch === '=' && next === '>') {
      out[i++] = '=';
      out[i++] = '>';
      lastSigChar = '=>';
      lastWord = '';
      continue;
    }

    // Increment / decrement `++` / `--`
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out[i++] = ch;
      out[i++] = next;
      lastSigChar = `${ch}${next}`;
      lastWord = '';
      continue;
    }

    if (ch === '(') {
      parenStack.push(CONTROL_HEADER_WORDS.has(lastWord));
      out[i++] = ch;
      lastSigChar = '(';
      lastWord = '';
      continue;
    }

    if (ch === ')') {
      const isCtrl = parenStack.pop();
      out[i++] = ch;
      lastSigChar = isCtrl ? 'ctrl)' : ')';
      lastWord = '';
      continue;
    }

    out[i] = ch;
    if (/[A-Za-z0-9_$]/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(lastSigChar)) {
        lastWord += ch;
      } else {
        lastWord = ch;
      }
      lastSigChar = ch;
    } else if (ch === '\n' || !/\s/.test(ch)) {
      lastSigChar = ch;
      lastWord = '';
    }
    i += 1;
  }

  return out.join('');
}

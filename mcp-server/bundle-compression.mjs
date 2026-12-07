/**
 * Zero-dependency bundle minification estimator and zlib (gzip / brotli) compressor
 * for WeChat Mini Program package size analysis.
 */

import zlib from 'node:zlib';
import { REGEX_PREV_CHARS, REGEX_PREV_WORDS, stripWxmlComments } from './text-utils.mjs';

const CONTROL_HEADER_WORDS = new Set(['if', 'while', 'for', 'with']);

export const JS_LIKE_EXTS = new Set(['.js', '.wxs', '.mjs', '.cjs', '.ts']);
export const CSS_LIKE_EXTS = new Set(['.wxss', '.css']);
export const WXML_LIKE_EXTS = new Set(['.wxml', '.html']);
export const JSON_LIKE_EXTS = new Set(['.json']);
export const SOURCEMAP_EXT = '.map';

// Already-compressed binary formats where re-running gzip/brotli yields ~0% savings
// and adds unnecessary CPU time.
export const PRECOMPRESSED_BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.woff2',
  '.mp3',
  '.m4a',
  '.mp4',
  '.mov',
  '.zip',
  '.gz',
  '.br',
]);

// Cap in-memory minification/compression per file to prevent OOM on huge media blobs.
export const MAX_COMPRESS_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

// Cap per-package stream concatenation buffer at 32 MB (well above WeChat's 20 MB total cap)
// so scanning unignored huge directories never spikes RAM.
export const MAX_PACKAGE_STREAM_BYTES = 32 * 1024 * 1024; // 32 MB

export function bytesToKb(bytes) {
  return Number((bytes / 1024).toFixed(1));
}

export function bytesToMb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(3));
}

export function isSourcemapFile(relPath) {
  return relPath.toLowerCase().endsWith(SOURCEMAP_EXT);
}

/**
 * Lightweight linear-time JS/WXS comment & whitespace minifier.
 * Preserves string literals, template literals, regex literals, and ASI-sensitive newlines
 * while stripping `//`, `/* ... * /`, and inline `sourceMappingURL` blocks.
 */
export function minifyJsLightweight(content) {
  const len = content.length;
  const out = [];
  let i = 0;
  let lastSigChar = '';
  let lastWord = '';
  let pendingSpace = false;
  let pendingNewline = false;
  let lastEmitted = '';
  const parenStack = [];
  const templateExprDepths = [];

  const isIdentChar = (c) =>
    (c >= 'a' && c <= 'z') ||
    (c >= 'A' && c <= 'Z') ||
    (c >= '0' && c <= '9') ||
    c === '_' ||
    c === '$';

  const emitSeparatorBefore = (nextChar) => {
    if (!lastEmitted) {
      pendingSpace = false;
      pendingNewline = false;
      return;
    }
    if (pendingNewline) {
      // Keep a newline when ASI could be affected or adjacent tokens would merge.
      if (
        lastEmitted !== ';' &&
        lastEmitted !== '{' &&
        lastEmitted !== ',' &&
        lastEmitted !== '(' &&
        lastEmitted !== '[' &&
        nextChar !== '}' &&
        nextChar !== ')' &&
        nextChar !== ']' &&
        nextChar !== ',' &&
        nextChar !== ';' &&
        nextChar !== '.'
      ) {
        out.push('\n');
        lastEmitted = '\n';
      }
      pendingSpace = false;
      pendingNewline = false;
      return;
    }
    if (pendingSpace) {
      const needSpace =
        (isIdentChar(lastEmitted) && isIdentChar(nextChar)) ||
        (lastEmitted === '+' && nextChar === '+') ||
        (lastEmitted === '-' && nextChar === '-') ||
        (lastEmitted === '/' && (nextChar === '/' || nextChar === '*')) ||
        (isIdentChar(lastEmitted) && (nextChar === '/' || nextChar === "'" || nextChar === '"' || nextChar === '`')) ||
        ((lastEmitted === "'" || lastEmitted === '"' || lastEmitted === '`') && isIdentChar(nextChar));
      if (needSpace) {
        out.push(' ');
        lastEmitted = ' ';
      }
      pendingSpace = false;
    }
  };

  const scanTemplateChunk = () => {
    const start = i;
    while (i < len) {
      const c = content[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '$' && i + 1 < len && content[i + 1] === '{') {
        i += 2;
        out.push(content.slice(start, i));
        templateExprDepths.push(0);
        lastEmitted = '{';
        lastSigChar = '{';
        lastWord = '';
        pendingSpace = false;
        pendingNewline = false;
        return;
      }
      if (c === '`') {
        i += 1;
        out.push(content.slice(start, i));
        lastEmitted = '`';
        lastSigChar = '`';
        lastWord = '';
        pendingSpace = false;
        pendingNewline = false;
        return;
      }
      i += 1;
    }
    if (start < len) {
      out.push(content.slice(start, len));
      lastEmitted = content[len - 1];
    }
  };

  while (i < len) {
    const ch = content[i];
    const next = i + 1 < len ? content[i + 1] : '';

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      if (ch === '\n') pendingNewline = true;
      else pendingSpace = true;
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && content[i] !== '\n') i += 1;
      pendingNewline = true;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      let sawNewline = false;
      while (i < len) {
        if (content[i] === '*' && i + 1 < len && content[i + 1] === '/') {
          i += 2;
          break;
        }
        if (content[i] === '\n') sawNewline = true;
        i += 1;
      }
      if (sawNewline) pendingNewline = true;
      else pendingSpace = true;
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      emitSeparatorBefore(ch);
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        const c = content[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      const lit = content.slice(start, i);
      out.push(lit);
      lastEmitted = quote;
      lastSigChar = quote;
      lastWord = '';
      continue;
    }

    // Template literal (supports nested `${ ... }` expressions)
    if (ch === '`') {
      emitSeparatorBefore('`');
      out.push('`');
      i += 1;
      scanTemplateChunk();
      continue;
    }

    if (ch === '{' && templateExprDepths.length > 0) {
      emitSeparatorBefore('{');
      templateExprDepths[templateExprDepths.length - 1] += 1;
      out.push('{');
      lastEmitted = '{';
      lastSigChar = '{';
      lastWord = '';
      i += 1;
      continue;
    }

    if (ch === '}' && templateExprDepths.length > 0) {
      emitSeparatorBefore('}');
      out.push('}');
      i += 1;
      if (templateExprDepths[templateExprDepths.length - 1] === 0) {
        templateExprDepths.pop();
        scanTemplateChunk();
        continue;
      }
      templateExprDepths[templateExprDepths.length - 1] -= 1;
      lastEmitted = '}';
      lastSigChar = '}';
      lastWord = '';
      continue;
    }

    // Regex literal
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
        emitSeparatorBefore('/');
        const lit = content.slice(i, j);
        out.push(lit);
        lastEmitted = lit[lit.length - 1];
        lastSigChar = '/';
        lastWord = '';
        i = j;
        continue;
      }
    }

    // Arrow `=>`
    if (ch === '=' && next === '>') {
      emitSeparatorBefore('=');
      out.push('=>');
      lastEmitted = '>';
      lastSigChar = '=>';
      lastWord = '';
      i += 2;
      continue;
    }

    // `++` / `--`
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      emitSeparatorBefore(ch);
      out.push(ch + next);
      lastEmitted = next;
      lastSigChar = ch + next;
      lastWord = '';
      i += 2;
      continue;
    }

    emitSeparatorBefore(ch);
    out.push(ch);
    lastEmitted = ch;

    if (ch === '(') {
      parenStack.push(CONTROL_HEADER_WORDS.has(lastWord));
      lastSigChar = '(';
      lastWord = '';
    } else if (ch === ')') {
      const isCtrl = parenStack.pop();
      lastSigChar = isCtrl ? 'ctrl)' : ')';
      lastWord = '';
    } else if (isIdentChar(ch)) {
      if (isIdentChar(lastSigChar)) lastWord += ch;
      else lastWord = ch;
      lastSigChar = ch;
    } else {
      lastSigChar = ch;
      lastWord = '';
    }
    i += 1;
  }

  return out.join('');
}

/**
 * Lightweight linear-time WXSS/CSS comment & whitespace minifier preserving string literals.
 */
export function minifyCssLightweight(content) {
  const len = content.length;
  const stripped = [];
  let i = 0;

  while (i < len) {
    const ch = content[i];
    const next = i + 1 < len ? content[i + 1] : '';

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        if (content[i] === '\\') {
          i += 2;
          continue;
        }
        if (content[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      stripped.push(content.slice(start, i));
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len) {
        if (content[i] === '*' && i + 1 < len && content[i + 1] === '/') {
          i += 2;
          break;
        }
        i += 1;
      }
      continue;
    }

    stripped.push(ch);
    i += 1;
  }

  // Collapse whitespace outside string literals safely
  const joined = stripped.join('');
  const out = [];
  let j = 0;
  let inQuote = '';
  let pendingSpace = false;
  const trimAround = new Set(['{', '}', ':', ';', ',', '>', '~']);

  while (j < joined.length) {
    const c = joined[j];
    if (inQuote) {
      out.push(c);
      if (c === '\\' && j + 1 < joined.length) {
        out.push(joined[j + 1]);
        j += 2;
        continue;
      }
      if (c === inQuote) inQuote = '';
      j += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      if (pendingSpace && out.length > 0 && !trimAround.has(out[out.length - 1])) {
        out.push(' ');
      }
      pendingSpace = false;
      inQuote = c;
      out.push(c);
      j += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f') {
      pendingSpace = true;
      j += 1;
      continue;
    }
    if (c === '}' && out.length > 0 && out[out.length - 1] === ';') {
      out.pop();
    }
    if (pendingSpace) {
      const prev = out.length > 0 ? out[out.length - 1] : '';
      if (prev && !trimAround.has(prev) && !trimAround.has(c)) {
        out.push(' ');
      }
      pendingSpace = false;
    }
    out.push(c);
    j += 1;
  }

  return out.join('').trim();
}

/**
 * Lightweight WXML/HTML minifier: removes comments and inter-tag indentation whitespace.
 */
export function minifyWxmlLightweight(content) {
  const noComments = stripWxmlComments(content);
  return noComments
    .replace(/>\s+</g, '><')
    .replace(/[ \t]*\r?\n[ \t]*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Compact JSON (strips BOM + whitespace); returns original trimmed string on invalid JSON.
 */
export function minifyJsonLightweight(content) {
  const cleaned = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  try {
    return JSON.stringify(JSON.parse(cleaned));
  } catch {
    return cleaned.trim();
  }
}

/**
 * Inspect a single file buffer and compute its minified representation,
 * per-file gzip/brotli sizes, and dev-build signals.
 */
export function measureFileCompression(filePath, ext, rawSize, rawBuf) {
  // Large files above MAX_COMPRESS_FILE_BYTES or unreadable files fall back to rawSize.
  if (!rawBuf) {
    return {
      minifiedBuf: null,
      minifiedBytes: rawSize,
      gzipBytes: rawSize,
      brotliBytes: rawSize,
      precompressed: true,
      hasSourceMapRef: false,
      hasDevWebpackMarker: false,
      isTextCode: false,
    };
  }

  if (PRECOMPRESSED_BINARY_EXTS.has(ext)) {
    return {
      minifiedBuf: rawBuf,
      minifiedBytes: rawSize,
      gzipBytes: rawSize,
      brotliBytes: rawSize,
      precompressed: true,
      hasSourceMapRef: false,
      hasDevWebpackMarker: false,
      isTextCode: false,
    };
  }

  let minifiedBuf = rawBuf;
  let hasSourceMapRef = false;
  let hasDevWebpackMarker = false;
  let isTextCode = false;

  if (JS_LIKE_EXTS.has(ext)) {
    isTextCode = true;
    const text = rawBuf.toString('utf8');
    hasSourceMapRef = /\/\/[#@]\s*sourceMappingURL=|\/\*[#@]\s*sourceMappingURL=/i.test(text);
    hasDevWebpackMarker = /\/\*{3,}\/\s*\n|eval\s*\(\s*["'][^"']*sourceURL=/i.test(text);
    const minText = minifyJsLightweight(text);
    minifiedBuf = Buffer.from(minText, 'utf8');
  } else if (CSS_LIKE_EXTS.has(ext)) {
    isTextCode = true;
    const text = rawBuf.toString('utf8');
    hasSourceMapRef = /\/\*[#@]\s*sourceMappingURL=/i.test(text);
    const minText = minifyCssLightweight(text);
    minifiedBuf = Buffer.from(minText, 'utf8');
  } else if (WXML_LIKE_EXTS.has(ext)) {
    isTextCode = true;
    const text = rawBuf.toString('utf8');
    const minText = minifyWxmlLightweight(text);
    minifiedBuf = Buffer.from(minText, 'utf8');
  } else if (JSON_LIKE_EXTS.has(ext)) {
    isTextCode = true;
    const text = rawBuf.toString('utf8');
    const minText = minifyJsonLightweight(text);
    minifiedBuf = Buffer.from(minText, 'utf8');
  }

  const minifiedBytes = Math.min(rawSize, minifiedBuf.length);
  const effectiveBuf = minifiedBuf.length <= rawSize ? minifiedBuf : rawBuf;

  const gzipBytes = Math.min(
    minifiedBytes,
    zlib.gzipSync(effectiveBuf, { level: 6 }).length
  );
  const brotliBytes = Math.min(
    minifiedBytes,
    zlib.brotliCompressSync(effectiveBuf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    }).length
  );

  return {
    minifiedBuf: effectiveBuf,
    minifiedBytes,
    gzipBytes,
    brotliBytes,
    precompressed: false,
    hasSourceMapRef,
    hasDevWebpackMarker,
    isTextCode,
  };
}

/**
 * Compress a package bucket's combined compressible buffers with gzip and brotli
 * (matching .wxapkg whole-package stream compression) plus precompressed & overflow bytes.
 */
export function compressPackageBucket(bucket) {
  let gzipBytes = bucket.precompressedBytes + (bucket.overflowGzipBytes || 0);
  let brotliBytes = bucket.precompressedBytes + (bucket.overflowBrotliBytes || 0);

  if (bucket.compressibleBuffers.length > 0) {
    const combined = Buffer.concat(bucket.compressibleBuffers);
    bucket.compressibleBuffers.length = 0; // release memory promptly
    if (combined.length > 0) {
      gzipBytes += Math.min(combined.length, zlib.gzipSync(combined, { level: 6 }).length);
      brotliBytes += Math.min(
        combined.length,
        zlib.brotliCompressSync(combined, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
        }).length
      );
    }
  }

  return {
    gzipBytes,
    brotliBytes,
  };
}

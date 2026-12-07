#!/usr/bin/env node
/**
 * Zero-dependency MCP (Model Context Protocol) server for WeChat Mini Program development.
 * Transport: JSON-RPC 2.0 over newline-delimited stdio.
 * IMPORTANT: Never write diagnostics to stdout; stdout is reserved strictly for JSON-RPC messages.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import {
  SUPPORTED_DEVTOOLS_ACTIONS,
  assertExistingDir,
  assertPathWithinDir,
  execCommandSafe,
  findDevToolsCli,
  getDefaultDevToolsCliPath,
  isExistingFile,
  runDevToolsAction,
  validatePort,
} from './devtools-cli.mjs';
import {
  analyzeJsxFile,
  analyzeWxmlOrVueTemplate,
  buildNestingAudit,
  detectTaroBaseLevel,
} from './nesting-audit.mjs';
import {
  buildLineIndex,
  extractVueScriptPreservingLines,
  lineFromIndex,
  sanitizeJsSource,
  stripWxmlComments,
} from './text-utils.mjs';
import {
  MAX_COMPRESS_FILE_BYTES,
  MAX_PACKAGE_STREAM_BYTES,
  bytesToKb,
  bytesToMb,
  compressPackageBucket,
  isSourcemapFile,
  measureFileCompression,
} from './bundle-compression.mjs';

const SERVER_INFO = {
  name: 'wx-tools',
  version: '1.2.1',
};

// Ordered latest-first per MCP version negotiation rules.
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const MAIN_PACKAGE_LIMIT = 2 * 1024 * 1024; // 2 MB
const TOTAL_PACKAGE_LIMIT = 20 * 1024 * 1024; // 20 MB
const LARGE_ASSET_THRESHOLD = 100 * 1024; // 100 KB
const MAX_AUDIT_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

const IGNORED_DIRS = new Set(['node_modules', '.git', '.idea', '.vscode', 'miniprogram_npm']);
const ASSET_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.avif',
  '.ttf',
  '.woff',
  '.woff2',
  '.otf',
  '.mp3',
  '.mp4',
  '.wav',
  '.m4a',
  '.mov',
  '.wasm',
]);
const SOURCE_EXTS = new Set(['.wxml', '.wxss', '.js', '.ts', '.tsx', '.jsx', '.vue', '.mjs', '.cjs']);
const LOCKFILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'npm-shrinkwrap.json']);
const DEFAULT_NON_PACKAGED_ROOT_FILES = new Set([
  'project.config.json',
  'project.private.config.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'tsconfig.json',
  'jsconfig.json',
  'cloudbaserc.json',
  'readme.md',
  'license',
  'license.md',
]);

const PRIVATE_LOCATION_APIS = [
  'getLocation',
  'getFuzzyLocation',
  'chooseLocation',
  'chooseAddress',
  'choosePoi',
  'startLocationUpdate',
  'startLocationUpdateBackground',
  'onLocationChange',
];

function readJsonDetailed(filePath) {
  if (!isExistingFile(filePath)) {
    return { exists: false, data: null, error: null };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return { exists: true, data: JSON.parse(raw), error: null };
  } catch (err) {
    return { exists: true, data: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function readFileSafe(filePath, maxBytes = MAX_AUDIT_FILE_BYTES) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, skipped: true, reason: 'unreadable' };
  }
  if (!stat.isFile()) {
    return { ok: false, skipped: true, reason: 'not-file' };
  }
  if (maxBytes && stat.size > maxBytes) {
    return { ok: false, skipped: true, reason: `exceeds-${maxBytes}-bytes`, bytes: stat.size };
  }
  try {
    return { ok: true, content: fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''), bytes: stat.size };
  } catch {
    return { ok: false, skipped: true, reason: 'read-error' };
  }
}

function sanitizeRelativeName(name) {
  if (!name || typeof name !== 'string') {
    throw new Error('name is required.');
  }
  const cleaned = name.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const segments = cleaned.split('/');
  if (!cleaned || segments.some((seg) => !/^[a-zA-Z0-9_-]+$/.test(seg))) {
    throw new Error(
      `Invalid name "${name}". Each path segment must match /^[a-zA-Z0-9_-]+$/ (no ".", "..", quotes, spaces, or special characters).`
    );
  }
  return cleaned;
}

function isWithinRealRoot(realRoot, targetRealPath) {
  const rel = path.relative(realRoot, targetRealPath);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function walkFiles(dir, { skipDirs = IGNORED_DIRS, skipPaths = new Set(), rootRealPath = null } = {}) {
  const results = [];
  if (!dir || !fs.existsSync(dir)) return results;

  let realRoot;
  try {
    realRoot = rootRealPath ? fs.realpathSync(rootRealPath) : fs.realpathSync(dir);
  } catch {
    return results;
  }

  const normalizedSkipPaths = new Set();
  for (const p of skipPaths) {
    if (!p) continue;
    normalizedSkipPaths.add(path.resolve(p));
    try {
      normalizedSkipPaths.add(fs.realpathSync(p));
    } catch {
      // ignore non-existent skip paths
    }
  }

  let startReal;
  try {
    startReal = fs.realpathSync(dir);
  } catch {
    return results;
  }

  const visitedDirs = new Set([startReal]);
  const stack = [path.resolve(dir)];

  while (stack.length > 0) {
    const current = stack.pop();
    if (normalizedSkipPaths.has(current)) continue;

    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const fullPath = path.join(current, entry.name);
      if (normalizedSkipPaths.has(fullPath)) continue;

      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        let realChild;
        try {
          realChild = fs.realpathSync(fullPath);
        } catch {
          continue;
        }
        if (normalizedSkipPaths.has(realChild) || visitedDirs.has(realChild)) continue;
        visitedDirs.add(realChild);
        stack.push(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      } else if (entry.isSymbolicLink()) {
        // Only follow symlinks that remain strictly within realRoot and are cycle-free.
        let realTarget;
        let targetStat;
        try {
          realTarget = fs.realpathSync(fullPath);
          if (!isWithinRealRoot(realRoot, realTarget)) continue;
          if (normalizedSkipPaths.has(realTarget)) continue;
          targetStat = fs.statSync(realTarget);
        } catch {
          continue;
        }
        if (targetStat.isDirectory()) {
          if (skipDirs.has(entry.name) || visitedDirs.has(realTarget)) continue;
          visitedDirs.add(realTarget);
          stack.push(fullPath);
        } else if (targetStat.isFile()) {
          results.push(fullPath);
        }
      }
    }
  }
  return results;
}

function resolveProjectMetadata(projectDir) {
  const jsonErrors = [];
  const trackJson = (filePath) => {
    const res = readJsonDetailed(filePath);
    if (res.exists && res.error) {
      jsonErrors.push({ file: path.relative(projectDir, filePath), path: filePath, error: res.error });
    }
    return res;
  };

  const projectConfigRes = trackJson(path.join(projectDir, 'project.config.json'));
  const privateConfigRes = trackJson(path.join(projectDir, 'project.private.config.json'));
  const pkgJsonRes = trackJson(path.join(projectDir, 'package.json'));

  const projectConfig = projectConfigRes.data;
  const privateConfig = privateConfigRes.data;
  const pkgJson = pkgJsonRes.data;

  const miniprogramRootRel =
    typeof projectConfig?.miniprogramRoot === 'string' && projectConfig.miniprogramRoot.trim()
      ? projectConfig.miniprogramRoot.trim()
      : '.';
  const miniprogramRoot = path.resolve(projectDir, miniprogramRootRel);
  let miniprogramRootExists = false;
  try {
    miniprogramRootExists = fs.statSync(miniprogramRoot).isDirectory();
  } catch {
    miniprogramRootExists = false;
  }

  const cloudfunctionRootRel =
    (typeof projectConfig?.cloudfunctionRoot === 'string' && projectConfig.cloudfunctionRoot.trim()) ||
    (fs.existsSync(path.join(projectDir, 'cloudfunctions')) ? 'cloudfunctions' : null);
  const cloudfunctionRoot = cloudfunctionRootRel ? path.resolve(projectDir, cloudfunctionRootRel) : null;

  const cloudbaseRootRel =
    typeof projectConfig?.cloudbaseRoot === 'string' && projectConfig.cloudbaseRoot.trim()
      ? projectConfig.cloudbaseRoot.trim()
      : null;
  const cloudbaseRoot = cloudbaseRootRel ? path.resolve(projectDir, cloudbaseRootRel) : null;
  const hasCloudbaseRc = isExistingFile(path.join(projectDir, 'cloudbaserc.json'));

  const appJsonCandidates = Array.from(
    new Set([
      path.join(miniprogramRoot, 'app.json'),
      path.join(projectDir, 'app.json'),
      path.join(projectDir, 'dist', 'weapp', 'app.json'),
      path.join(projectDir, 'dist', 'app.json'),
    ])
  );
  let appJsonPath = null;
  let appJson = null;
  for (const candidate of appJsonCandidates) {
    const res = trackJson(candidate);
    if (res.data) {
      appJsonPath = candidate;
      appJson = res.data;
      break;
    }
    if (res.exists && res.error && !appJsonPath) {
      appJsonPath = candidate;
    }
  }

  const taroConfigCandidates = ['src/app.config.ts', 'src/app.config.js', 'src/app.config.mjs']
    .map((rel) => path.join(projectDir, rel))
    .filter((p) => isExistingFile(p));

  const taroProjectConfigCandidates = ['config/index.ts', 'config/index.js', 'config/index.mjs', 'config/index.cjs']
    .map((rel) => path.join(projectDir, rel))
    .filter((p) => isExistingFile(p));

  const deps = {
    ...(pkgJson?.dependencies || {}),
    ...(pkgJson?.devDependencies || {}),
    ...(pkgJson?.peerDependencies || {}),
  };

  const isTaro = Boolean(deps['@tarojs/taro'] || deps['@tarojs/cli'] || taroConfigCandidates.length > 0);
  let stack = 'native';
  if (isTaro) {
    const hasTaroVuePlugin = Boolean(
      deps['@tarojs/plugin-framework-vue3'] ||
        deps['@tarojs/plugin-framework-vue2'] ||
        deps['@tarojs/plugin-framework-vue']
    );
    const hasTaroReactPlugin = Boolean(deps['@tarojs/plugin-framework-react'] || deps.react);
    if (hasTaroVuePlugin) {
      stack = 'taro-vue';
    } else if (hasTaroReactPlugin) {
      stack = 'taro-react';
    } else if (deps.vue) {
      stack = 'taro-vue';
    } else {
      stack = 'taro-react';
    }
  }

  let taroBundler = null;
  if (isTaro) {
    if (deps['@tarojs/vite-runner']) taroBundler = 'vite';
    else if (deps['@tarojs/webpack5-runner']) taroBundler = 'webpack5';
    else if (deps['@tarojs/webpack-runner']) taroBundler = 'webpack4';
  }

  const hasCloudBase = Boolean(
    (cloudfunctionRoot && fs.existsSync(cloudfunctionRoot)) ||
      (cloudbaseRoot && fs.existsSync(cloudbaseRoot)) ||
      hasCloudbaseRc ||
      deps['wx-server-sdk'] ||
      deps['@cloudbase/js-sdk']
  );

  const compilerPlugins = Array.isArray(projectConfig?.setting?.useCompilerPlugins)
    ? projectConfig.setting.useCompilerPlugins
    : [];
  const hasTypeScript = Boolean(
    isExistingFile(path.join(projectDir, 'tsconfig.json')) ||
      isExistingFile(path.join(miniprogramRoot, 'tsconfig.json')) ||
      compilerPlugins.includes('typescript')
  );

  const subPackagesRaw = Array.isArray(appJson?.subPackages)
    ? appJson.subPackages
    : Array.isArray(appJson?.subpackages)
      ? appJson.subpackages
      : [];

  let hasSubpackageNpm = false;
  for (const sp of subPackagesRaw) {
    if (sp && typeof sp.root === 'string' && sp.root.trim()) {
      const subNpm = path.join(miniprogramRoot, sp.root.trim(), 'miniprogram_npm');
      if (fs.existsSync(subNpm)) {
        hasSubpackageNpm = true;
        break;
      }
    }
  }

  return {
    projectDir,
    stack,
    taroBundler,
    hasCloudBase,
    hasCloudbaseRc,
    hasTypeScript,
    hasMiniprogramNpm:
      fs.existsSync(path.join(miniprogramRoot, 'miniprogram_npm')) ||
      fs.existsSync(path.join(projectDir, 'miniprogram_npm')) ||
      hasSubpackageNpm,
    hasSubpackageNpm,
    projectConfig,
    privateConfig,
    pkgJson,
    deps,
    miniprogramRoot,
    miniprogramRootRel,
    miniprogramRootExists,
    cloudfunctionRoot,
    cloudfunctionRootRel,
    cloudbaseRoot,
    cloudbaseRootRel,
    appJsonPath,
    appJson,
    taroConfigPath: taroConfigCandidates[0] || null,
    taroProjectConfig: taroProjectConfigCandidates[0] || null,
    jsonErrors,
  };
}

function handleDetectProject({ projectPath }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const subPackagesRaw = Array.isArray(meta.appJson?.subPackages)
    ? meta.appJson.subPackages
    : Array.isArray(meta.appJson?.subpackages)
      ? meta.appJson.subpackages
      : [];
  const cliPath = findDevToolsCli();

  let cloudFunctions = [];
  if (meta.cloudfunctionRoot && fs.existsSync(meta.cloudfunctionRoot)) {
    try {
      cloudFunctions = fs
        .readdirSync(meta.cloudfunctionRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name);
    } catch {
      cloudFunctions = [];
    }
  }

  const usingComponents =
    meta.appJson?.usingComponents && typeof meta.appJson.usingComponents === 'object' && !Array.isArray(meta.appJson.usingComponents)
      ? meta.appJson.usingComponents
      : {};
  const tabBarList = Array.isArray(meta.appJson?.tabBar?.list) ? meta.appJson.tabBar.list : [];

  const taroBaseLevelInfo = detectTaroBaseLevel(dir, meta);

  return {
    projectDir: dir,
    stack: meta.stack,
    taroBundler: meta.taroBundler,
    ...(taroBaseLevelInfo
      ? { taroBaseLevel: taroBaseLevelInfo.baseLevel, taroBaseLevelSource: taroBaseLevelInfo.source }
      : {}),
    hasCloudBase: meta.hasCloudBase,
    hasTypeScript: meta.hasTypeScript,
    hasMiniprogramNpm: meta.hasMiniprogramNpm,
    appid: meta.projectConfig?.appid || null,
    projectname: meta.projectConfig?.projectname || meta.pkgJson?.name || null,
    compileType: meta.projectConfig?.compileType || null,
    libVersion: meta.projectConfig?.libVersion || meta.privateConfig?.libVersion || null,
    renderer: meta.appJson?.renderer || null,
    miniprogramRoot: meta.miniprogramRoot,
    miniprogramRootExists: meta.miniprogramRootExists,
    cloudfunctionRoot: meta.cloudfunctionRoot,
    cloudbaseRoot: meta.cloudbaseRoot,
    cloudFunctions,
    appJsonPath: meta.appJsonPath,
    taroConfigPath: meta.taroConfigPath,
    taroProjectConfig: meta.taroProjectConfig,
    packOptions: meta.projectConfig?.packOptions || null,
    pagesCount: Array.isArray(meta.appJson?.pages) ? meta.appJson.pages.length : 0,
    pages: Array.isArray(meta.appJson?.pages) ? meta.appJson.pages : [],
    subPackages: subPackagesRaw
      .filter((sp) => sp && typeof sp === 'object')
      .map((sp) => ({
        root: sp.root || '',
        name: sp.name || null,
        pagesCount: Array.isArray(sp.pages) ? sp.pages.length : 0,
        independent: Boolean(sp.independent),
      })),
    tabBarCount: tabBarList.length,
    tabBarPages: tabBarList.map((item) => item?.pagePath).filter(Boolean),
    usingComponents,
    usingComponentsCount: Object.keys(usingComponents).length,
    lazyCodeLoading: meta.appJson?.lazyCodeLoading || null,
    configErrors: meta.jsonErrors.map(({ file, error }) => ({ file, error })),
    devtoolsCli: {
      found: Boolean(cliPath),
      path: cliPath,
    },
  };
}

function globToRegExp(glob) {
  let out = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function createPackIgnoreMatcher(packOptions) {
  const rawRules = Array.isArray(packOptions?.ignore) ? packOptions.ignore : [];
  const predicates = [];

  for (const rule of rawRules) {
    if (!rule || typeof rule !== 'object' || typeof rule.value !== 'string' || !rule.value) continue;
    const type = typeof rule.type === 'string' ? rule.type.toLowerCase() : 'file';
    const val = rule.value.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!val && type !== 'suffix' && type !== 'regexp') continue;

    if (type === 'folder') {
      predicates.push((rel) => rel === val || rel.startsWith(`${val}/`));
    } else if (type === 'file') {
      predicates.push((rel) => rel === val);
    } else if (type === 'suffix') {
      const suffix = rule.value.replace(/\\/g, '/');
      predicates.push((rel) => rel.endsWith(suffix));
    } else if (type === 'prefix') {
      const prefix = rule.value.replace(/\\/g, '/').replace(/^\/+/, '');
      predicates.push((rel) => rel.startsWith(prefix) || path.posix.basename(rel).startsWith(prefix));
    } else if (type === 'glob') {
      try {
        const re = globToRegExp(val);
        predicates.push((rel) => re.test(rel) || re.test(path.posix.basename(rel)));
      } catch {
        // ignore invalid glob
      }
    } else if (type === 'regexp') {
      try {
        const re = new RegExp(rule.value);
        predicates.push((rel) => re.test(rel));
      } catch {
        // ignore invalid regexp
      }
    }
  }

  return (relFromScan, relFromProject) => {
    for (const fn of predicates) {
      if (fn(relFromScan) || (relFromProject && relFromProject !== relFromScan && fn(relFromProject))) {
        return true;
      }
    }
    return false;
  };
}

function isDefaultNonPackagedFile(relFromScan) {
  const lower = relFromScan.toLowerCase();
  const base = path.posix.basename(lower);
  const firstSegment = lower.split('/')[0];
  if (firstSegment.startsWith('.')) return true;
  if (relFromScan.indexOf('/') === -1) {
    if (DEFAULT_NON_PACKAGED_ROOT_FILES.has(base)) return true;
    if (base.startsWith('.env') || base.startsWith('.eslint') || base.startsWith('.prettier')) return true;
  }
  return false;
}

function handleAnalyzeBundle({ projectPath, targetDir }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);

  let scanRoot;
  if (targetDir) {
    const containedTarget = assertPathWithinDir(dir, targetDir, 'targetDir', { allowRoot: true });
    scanRoot = assertExistingDir(containedTarget, 'targetDir');
  } else {
    if (!meta.miniprogramRootExists) {
      throw new Error(
        `miniprogramRoot directory does not exist: ${meta.miniprogramRoot}. Build the project first (e.g., \`npm run build:weapp\` for Taro) or pass an explicit targetDir.`
      );
    }
    scanRoot = meta.miniprogramRoot;
  }

  const scanAppJsonRes = readJsonDetailed(path.join(scanRoot, 'app.json'));
  const rootAppJson = scanAppJsonRes.data || meta.appJson;
  const subPackagesRaw = Array.isArray(rootAppJson?.subPackages)
    ? rootAppJson.subPackages
    : Array.isArray(rootAppJson?.subpackages)
      ? rootAppJson.subpackages
      : [];

  const createPackageBucket = (extra = {}) => ({
    ...extra,
    bytes: 0,
    minifiedBytes: 0,
    precompressedBytes: 0,
    streamBufferedBytes: 0,
    overflowGzipBytes: 0,
    overflowBrotliBytes: 0,
    compressibleBuffers: [],
  });

  const subMetaMap = new Map();
  for (const sp of subPackagesRaw) {
    if (!sp || typeof sp !== 'object' || typeof sp.root !== 'string') continue;
    const normalizedRoot = sp.root.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!normalizedRoot) continue;
    if (!subMetaMap.has(normalizedRoot)) {
      subMetaMap.set(
        normalizedRoot,
        createPackageBucket({
          root: normalizedRoot,
          name: sp.name || null,
          independent: Boolean(sp.independent),
        })
      );
    }
  }
  const subRoots = Array.from(subMetaMap.keys()).sort((a, b) => b.length - a.length);

  const skipDirs = new Set(['node_modules', '.git', '.idea', '.vscode', '.github']);
  const skipPaths = new Set();
  if (meta.cloudfunctionRoot) skipPaths.add(meta.cloudfunctionRoot);
  if (meta.cloudbaseRoot) skipPaths.add(meta.cloudbaseRoot);

  const packIgnore = createPackIgnoreMatcher(meta.projectConfig?.packOptions);
  const allFiles = walkFiles(scanRoot, { skipDirs, skipPaths, rootRealPath: dir });

  const mainBucket = createPackageBucket();
  let totalBytes = 0;
  let totalMinifiedBytes = 0;
  let npmBytes = 0;
  let npmMinifiedBytes = 0;
  let npmGzipBytes = 0;
  let countedFiles = 0;
  let ignoredFilesCount = 0;
  let sourcemapCount = 0;
  let sourcemapBytes = 0;
  let codeRawBytes = 0;
  let codeMinifiedBytes = 0;
  let sourceMapRefCount = 0;
  let devWebpackMarkerCount = 0;
  const fileSizes = [];
  const largeAssets = [];

  for (const filePath of allFiles) {
    const relFromScan = path.relative(scanRoot, filePath).replace(/\\/g, '/');
    const relFromProject = path.relative(dir, filePath).replace(/\\/g, '/');

    if (isDefaultNonPackagedFile(relFromScan) || packIgnore(relFromScan, relFromProject)) {
      ignoredFilesCount += 1;
      continue;
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const size = stat.size;
    const ext = path.extname(filePath).toLowerCase();
    const matchedSub = subRoots.find((sub) => relFromScan === sub || relFromScan.startsWith(`${sub}/`));
    const targetBucket = matchedSub ? subMetaMap.get(matchedSub) : mainBucket;
    const isNpmFile =
      relFromScan === 'miniprogram_npm' ||
      relFromScan.startsWith('miniprogram_npm/') ||
      relFromScan.includes('/miniprogram_npm/');

    countedFiles += 1;
    totalBytes += size;
    targetBucket.bytes += size;
    if (isNpmFile) npmBytes += size;

    // Sourcemap (.map) files are present in dev builds but excluded when uploading to WeChat.
    if (isSourcemapFile(relFromScan)) {
      sourcemapCount += 1;
      sourcemapBytes += size;
      fileSizes.push({
        path: relFromScan,
        bytes: size,
        kb: bytesToKb(size),
        minifiedBytes: 0,
        minifiedKb: 0,
        gzipBytes: 0,
        gzipKb: 0,
        brotliBytes: 0,
        brotliKb: 0,
        sourcemap: true,
      });
      continue;
    }

    let rawBuf = null;
    if (size <= MAX_COMPRESS_FILE_BYTES) {
      try {
        rawBuf = fs.readFileSync(filePath);
      } catch {
        rawBuf = null;
      }
    }

    const measured = measureFileCompression(filePath, ext, size, rawBuf);
    totalMinifiedBytes += measured.minifiedBytes;
    targetBucket.minifiedBytes += measured.minifiedBytes;

    if (measured.precompressed || !measured.minifiedBuf) {
      targetBucket.precompressedBytes += measured.minifiedBytes;
    } else if (measured.minifiedBuf.length > 0) {
      if (targetBucket.streamBufferedBytes + measured.minifiedBuf.length <= MAX_PACKAGE_STREAM_BYTES) {
        targetBucket.compressibleBuffers.push(measured.minifiedBuf);
        targetBucket.streamBufferedBytes += measured.minifiedBuf.length;
      } else {
        targetBucket.overflowGzipBytes += measured.gzipBytes;
        targetBucket.overflowBrotliBytes += measured.brotliBytes;
      }
    }

    if (measured.isTextCode) {
      codeRawBytes += size;
      codeMinifiedBytes += measured.minifiedBytes;
      if (measured.hasSourceMapRef) sourceMapRefCount += 1;
      if (measured.hasDevWebpackMarker) devWebpackMarkerCount += 1;
    }

    if (isNpmFile) {
      npmMinifiedBytes += measured.minifiedBytes;
      npmGzipBytes += measured.gzipBytes;
    }

    fileSizes.push({
      path: relFromScan,
      bytes: size,
      kb: bytesToKb(size),
      minifiedBytes: measured.minifiedBytes,
      minifiedKb: bytesToKb(measured.minifiedBytes),
      gzipBytes: measured.gzipBytes,
      gzipKb: bytesToKb(measured.gzipBytes),
      brotliBytes: measured.brotliBytes,
      brotliKb: bytesToKb(measured.brotliBytes),
    });

    if (ASSET_EXTS.has(ext) && size > LARGE_ASSET_THRESHOLD) {
      largeAssets.push({
        path: relFromScan,
        bytes: size,
        kb: bytesToKb(size),
        gzipBytes: measured.gzipBytes,
        gzipKb: bytesToKb(measured.gzipBytes),
      });
    }
  }

  fileSizes.sort((a, b) => b.bytes - a.bytes);
  largeAssets.sort((a, b) => b.bytes - a.bytes);

  const mainCompressed = compressPackageBucket(mainBucket);
  let totalGzipBytes = mainCompressed.gzipBytes;
  let totalBrotliBytes = mainCompressed.brotliBytes;

  const subPackagesOutput = Array.from(subMetaMap.values()).map((sp) => {
    const comp = compressPackageBucket(sp);
    totalGzipBytes += comp.gzipBytes;
    totalBrotliBytes += comp.brotliBytes;
    return {
      root: sp.root,
      name: sp.name,
      independent: sp.independent,
      bytes: sp.bytes,
      kb: bytesToKb(sp.bytes),
      mb: bytesToMb(sp.bytes),
      withinLimit: sp.bytes <= MAIN_PACKAGE_LIMIT,
      minifiedBytes: sp.minifiedBytes,
      minifiedKb: bytesToKb(sp.minifiedBytes),
      minifiedMb: bytesToMb(sp.minifiedBytes),
      minifiedWithinLimit: sp.minifiedBytes <= MAIN_PACKAGE_LIMIT,
      gzipBytes: comp.gzipBytes,
      gzipKb: bytesToKb(comp.gzipBytes),
      gzipMb: bytesToMb(comp.gzipBytes),
      gzipWithinLimit: comp.gzipBytes <= MAIN_PACKAGE_LIMIT,
      brotliBytes: comp.brotliBytes,
      brotliKb: bytesToKb(comp.brotliBytes),
      brotliMb: bytesToMb(comp.brotliBytes),
    };
  });

  const codeSavingsPercent =
    codeRawBytes > 0 ? Number((((codeRawBytes - codeMinifiedBytes) / codeRawBytes) * 100).toFixed(1)) : 0;
  const devBuildSignals = [];
  if (sourcemapCount > 0) {
    devBuildSignals.push(
      `Found ${sourcemapCount} sourcemap (.map) file(s) totaling ${bytesToKb(sourcemapBytes)} KB (excluded from minified/compressed package totals).`
    );
  }
  if (sourceMapRefCount > 0) {
    devBuildSignals.push(`Found ${sourceMapRefCount} code file(s) with sourceMappingURL references.`);
  }
  if (devWebpackMarkerCount > 0) {
    devBuildSignals.push(`Found ${devWebpackMarkerCount} JS file(s) with unminified webpack dev comments or eval sourceURL wrappers.`);
  }
  if (codeRawBytes >= 32 * 1024 && codeSavingsPercent >= 20) {
    devBuildSignals.push(
      `Code files shrink by ${codeSavingsPercent}% (${bytesToKb(codeRawBytes)} KB -> ${bytesToKb(codeMinifiedBytes)} KB) from comment/whitespace stripping alone.`
    );
  }
  if (meta.projectConfig?.setting?.minified === false) {
    devBuildSignals.push('project.config.json setting.minified is false.');
  }
  const isLikelyDevBuild =
    sourcemapCount > 0 ||
    sourceMapRefCount > 0 ||
    devWebpackMarkerCount > 0 ||
    (codeRawBytes >= 32 * 1024 && codeSavingsPercent >= 25);

  const warnings = [];
  if (scanAppJsonRes.exists && scanAppJsonRes.error) {
    warnings.push(`Invalid JSON in ${path.relative(dir, path.join(scanRoot, 'app.json'))}: ${scanAppJsonRes.error}`);
  }
  for (const errItem of meta.jsonErrors) {
    const msg = `Invalid JSON in ${errItem.file}: ${errItem.error}`;
    if (!warnings.includes(msg)) warnings.push(msg);
  }
  if (isLikelyDevBuild) {
    warnings.push(
      `Current scanRoot appears to be an unminified dev build (${devBuildSignals[0]}). Run a production build (e.g. NODE_ENV=production / npm run build:weapp) and verify final .wxapkg sizes in WeChat DevTools Code Dependency Analysis.`
    );
  }
  if (mainBucket.minifiedBytes > MAIN_PACKAGE_LIMIT) {
    warnings.push(
      `Main package exceeds 2,048 KB limit even after lightweight minification (${bytesToKb(mainBucket.minifiedBytes)} KB minified, ${bytesToKb(mainBucket.bytes)} KB raw, ${bytesToKb(mainCompressed.gzipBytes)} KB gzip).`
    );
  } else if (mainBucket.bytes > MAIN_PACKAGE_LIMIT) {
    warnings.push(
      `Main package raw size exceeds 2,048 KB (${bytesToKb(mainBucket.bytes)} KB raw), while estimated minified size is ${bytesToKb(mainBucket.minifiedBytes)} KB (${bytesToKb(mainCompressed.gzipBytes)} KB gzip); verify production build size.`
    );
  } else if (mainBucket.minifiedBytes > MAIN_PACKAGE_LIMIT * 0.75) {
    warnings.push(
      `Main package exceeds 75% of 2,048 KB limit (${bytesToKb(mainBucket.minifiedBytes)} KB minified, ${bytesToKb(mainBucket.bytes)} KB raw).`
    );
  }
  for (const sp of subPackagesOutput) {
    const label = sp.independent ? 'Independent subpackage' : 'Subpackage';
    if (sp.minifiedBytes > MAIN_PACKAGE_LIMIT) {
      warnings.push(
        `${label} "${sp.root}" exceeds 2,048 KB limit even after lightweight minification (${sp.minifiedKb} KB minified, ${sp.kb} KB raw, ${sp.gzipKb} KB gzip).`
      );
    } else if (sp.bytes > MAIN_PACKAGE_LIMIT) {
      warnings.push(
        `${label} "${sp.root}" raw size exceeds 2,048 KB (${sp.kb} KB raw), while estimated minified size is ${sp.minifiedKb} KB (${sp.gzipKb} KB gzip).`
      );
    }
  }
  if (totalMinifiedBytes > TOTAL_PACKAGE_LIMIT) {
    warnings.push(
      `Total bundle exceeds 20,480 KB limit even after lightweight minification (${bytesToKb(totalMinifiedBytes)} KB minified, ${bytesToKb(totalBytes)} KB raw).`
    );
  } else if (totalBytes > TOTAL_PACKAGE_LIMIT) {
    warnings.push(
      `Total bundle raw size exceeds 20,480 KB (${bytesToKb(totalBytes)} KB raw), while estimated minified size is ${bytesToKb(totalMinifiedBytes)} KB (${bytesToKb(totalGzipBytes)} KB gzip).`
    );
  }
  if (rootAppJson?.lazyCodeLoading !== 'requiredComponents') {
    warnings.push('Missing or invalid "lazyCodeLoading": "requiredComponents" in app.json.');
  }
  if (largeAssets.length > 0) {
    warnings.push(`Found ${largeAssets.length} local asset(s) larger than 100 KB; move to CDN or CloudBase Storage.`);
  }

  return {
    scanRoot,
    limits: {
      perPackageBytes: MAIN_PACKAGE_LIMIT,
      perPackageKb: 2048,
      totalBytes: TOTAL_PACKAGE_LIMIT,
      totalKb: 20480,
    },
    buildProfile: {
      isLikelyDevBuild,
      signals: devBuildSignals,
      sourcemapCount,
      sourcemapBytes,
      sourcemapKb: bytesToKb(sourcemapBytes),
      codeRawBytes,
      codeMinifiedBytes,
      codeSavingsPercent,
    },
    mainPackage: {
      bytes: mainBucket.bytes,
      kb: bytesToKb(mainBucket.bytes),
      mb: bytesToMb(mainBucket.bytes),
      withinLimit: mainBucket.bytes <= MAIN_PACKAGE_LIMIT,
      minifiedBytes: mainBucket.minifiedBytes,
      minifiedKb: bytesToKb(mainBucket.minifiedBytes),
      minifiedMb: bytesToMb(mainBucket.minifiedBytes),
      minifiedWithinLimit: mainBucket.minifiedBytes <= MAIN_PACKAGE_LIMIT,
      gzipBytes: mainCompressed.gzipBytes,
      gzipKb: bytesToKb(mainCompressed.gzipBytes),
      gzipMb: bytesToMb(mainCompressed.gzipBytes),
      gzipWithinLimit: mainCompressed.gzipBytes <= MAIN_PACKAGE_LIMIT,
      brotliBytes: mainCompressed.brotliBytes,
      brotliKb: bytesToKb(mainCompressed.brotliBytes),
      brotliMb: bytesToMb(mainCompressed.brotliBytes),
    },
    subPackages: subPackagesOutput,
    total: {
      bytes: totalBytes,
      kb: bytesToKb(totalBytes),
      mb: bytesToMb(totalBytes),
      withinLimit: totalBytes <= TOTAL_PACKAGE_LIMIT,
      minifiedBytes: totalMinifiedBytes,
      minifiedKb: bytesToKb(totalMinifiedBytes),
      minifiedMb: bytesToMb(totalMinifiedBytes),
      minifiedWithinLimit: totalMinifiedBytes <= TOTAL_PACKAGE_LIMIT,
      gzipBytes: totalGzipBytes,
      gzipKb: bytesToKb(totalGzipBytes),
      gzipMb: bytesToMb(totalGzipBytes),
      gzipWithinLimit: totalGzipBytes <= TOTAL_PACKAGE_LIMIT,
      brotliBytes: totalBrotliBytes,
      brotliKb: bytesToKb(totalBrotliBytes),
      brotliMb: bytesToMb(totalBrotliBytes),
      fileCount: countedFiles,
    },
    ignoredFilesCount,
    miniprogramNpmBytes: npmBytes,
    miniprogramNpm: {
      bytes: npmBytes,
      kb: bytesToKb(npmBytes),
      minifiedBytes: npmMinifiedBytes,
      minifiedKb: bytesToKb(npmMinifiedBytes),
      gzipBytes: npmGzipBytes,
      gzipKb: bytesToKb(npmGzipBytes),
    },
    lazyCodeLoading: rootAppJson?.lazyCodeLoading || null,
    largeAssets,
    topLargestFiles: fileSizes.slice(0, 15),
    warnings,
    note: 'Reports three size views after packOptions.ignore & default exclusions: (1) raw disk bytes, (2) lightweight code-minified estimate (strips comments/whitespace/JSON formatting and excludes .map sourcemaps; closest to WeChat 2,048 KB .wxapkg cap, while production Terser/esbuild mangling & tree-shaking typically save an additional 10-25% on JS), and (3) package-stream gzip & brotli sizes (real node:zlib transfer sizes).',
  };
}

function pushFinding(findings, finding) {
  findings.push(finding);
}

function findMatchingDelim(src, openIdx, openCh, closeCh) {
  if (openIdx < 0 || openIdx >= src.length || src[openIdx] !== openCh) return -1;
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipWhitespace(src, idx) {
  let i = idx;
  while (i < src.length && /\s/.test(src[i])) i += 1;
  return i;
}

/**
 * Linear-time WXML open-tag extractor that respects quoted attributes and `{{...}}` Mustache
 * expressions (so `>` inside `wx:if="{{index > 0}}"` never prematurely closes a tag).
 */
function extractWxmlOpenTags(wxml) {
  const tags = [];
  const len = wxml.length;
  let i = 0;

  while (i < len) {
    const lt = wxml.indexOf('<', i);
    if (lt === -1) break;
    const next = wxml[lt + 1];
    if (!next || !/[a-zA-Z]/.test(next)) {
      i = lt + 1;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len && /[a-zA-Z0-9_:-]/.test(wxml[nameEnd])) {
      nameEnd += 1;
    }
    const tagName = wxml.slice(lt + 1, nameEnd);
    const sep = wxml[nameEnd];
    if (sep && !/[\s/>]/.test(sep)) {
      i = nameEnd;
      continue;
    }

    let j = nameEnd;
    let quote = null;
    let mustacheDepth = 0;
    let foundEnd = -1;

    while (j < len) {
      const ch = wxml[j];
      if (ch === '{' && wxml[j + 1] === '{') {
        mustacheDepth += 1;
        j += 2;
        continue;
      }
      if (ch === '}' && wxml[j + 1] === '}' && mustacheDepth > 0) {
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
    tags.push({
      tagName,
      attrsText: wxml.slice(nameEnd, foundEnd),
      index: lt,
    });
    i = foundEnd + 1;
  }

  return tags;
}

function scanSetDataInLoops(codeClean, lineOffsets, fileRel, findings) {
  const reportedLines = new Set();
  const reportOnce = (index) => {
    const line = lineFromIndex(lineOffsets, index);
    if (reportedLines.has(line)) return;
    reportedLines.add(line);
    pushFinding(findings, {
      severity: 'P1',
      ruleId: 'PERF_SETDATA_IN_LOOP',
      file: fileRel,
      line,
      message: 'setData() appears to be called inside a loop or array iteration.',
      suggestion: 'Accumulate changes into a single patch object and call setData() once after the loop.',
    });
  };

  // 1. for (...) { ... } and while (...) { ... } (with balanced header & body)
  const loopHeadRe = /\b(for|while)\s*\(/g;
  let m;
  while ((m = loopHeadRe.exec(codeClean)) !== null) {
    // Skip `while` belonging to a `do { ... } while (...)` (preceded by `}`)
    if (m[1] === 'while') {
      let back = m.index - 1;
      while (back >= 0 && /\s/.test(codeClean[back])) back -= 1;
      if (back >= 0 && codeClean[back] === '}') continue;
    }
    const openParen = m.index + m[0].length - 1;
    const closeParen = findMatchingDelim(codeClean, openParen, '(', ')');
    if (closeParen === -1) continue;

    const bodyStart = skipWhitespace(codeClean, closeParen + 1);
    let body = '';
    if (codeClean[bodyStart] === '{') {
      const closeBrace = findMatchingDelim(codeClean, bodyStart, '{', '}');
      if (closeBrace === -1) continue;
      body = codeClean.slice(bodyStart + 1, closeBrace);
    } else if (bodyStart < codeClean.length && codeClean[bodyStart] !== ';') {
      const semi = codeClean.indexOf(';', bodyStart);
      const nl = codeClean.indexOf('\n', bodyStart);
      const end = semi !== -1 && (nl === -1 || semi < nl) ? semi : nl !== -1 ? nl : codeClean.length;
      body = codeClean.slice(bodyStart, end);
    }

    if (/\.setData\s*\(/.test(body)) {
      reportOnce(m.index);
    }
  }

  // 2. do { ... } while (...)
  const doRe = /\bdo\s*\{/g;
  while ((m = doRe.exec(codeClean)) !== null) {
    const openBrace = m.index + m[0].length - 1;
    const closeBrace = findMatchingDelim(codeClean, openBrace, '{', '}');
    if (closeBrace === -1) continue;
    const after = skipWhitespace(codeClean, closeBrace + 1);
    if (!codeClean.slice(after, after + 8).startsWith('while')) continue;
    const body = codeClean.slice(openBrace + 1, closeBrace);
    if (/\.setData\s*\(/.test(body)) {
      reportOnce(m.index);
    }
  }

  // 3. Array iteration methods: .forEach(...), .map(...), .filter(...), .reduce(...), .some(...), .every(...)
  const iterRe = /\.(?:forEach|map|filter|reduce|some|every)\s*\(/g;
  while ((m = iterRe.exec(codeClean)) !== null) {
    const openParen = m.index + m[0].length - 1;
    const closeParen = findMatchingDelim(codeClean, openParen, '(', ')');
    if (closeParen === -1) continue;
    const callBody = codeClean.slice(openParen + 1, closeParen);
    if (/\.setData\s*\(/.test(callBody)) {
      reportOnce(m.index);
    }
  }
}

function scanSetDataOnScroll(codeClean, lineOffsets, fileRel, findings) {
  const reportedLines = new Set();
  const reportOnce = (index, message) => {
    const line = lineFromIndex(lineOffsets, index);
    if (reportedLines.has(line)) return;
    reportedLines.add(line);
    pushFinding(findings, {
      severity: 'P1',
      ruleId: 'PERF_SETDATA_ON_SCROLL',
      file: fileRel,
      line,
      message,
      suggestion:
        'Use IntersectionObserver, WXS, or throttle/gate state transitions so setData/state updates only fire when state actually changes.',
    });
  };

  const isThrottled = (body) => /\b(?:throttle|debounce|requestAnimationFrame)\b/i.test(body);

  // 1. onPageScroll(...) { ... } and onPageScroll: [async] function(...) { ... } / (...) => { ... } / e => ...
  const scrollRe = /\bonPageScroll\b/g;
  let m;
  while ((m = scrollRe.exec(codeClean)) !== null) {
    let idx = skipWhitespace(codeClean, m.index + m[0].length);
    let body = '';

    if (codeClean[idx] === '(') {
      // Method shorthand: onPageScroll(e: Type): void { ... }
      const closeParen = findMatchingDelim(codeClean, idx, '(', ')');
      if (closeParen === -1) continue;
      let cursor = skipWhitespace(codeClean, closeParen + 1);
      // Optional TypeScript return type annotation `: ReturnType`
      if (codeClean[cursor] === ':') {
        const nextBrace = codeClean.indexOf('{', cursor);
        if (nextBrace === -1 || nextBrace - cursor > 160) continue;
        cursor = nextBrace;
      }
      if (codeClean[cursor] !== '{') continue;
      const closeBrace = findMatchingDelim(codeClean, cursor, '{', '}');
      if (closeBrace === -1) continue;
      body = codeClean.slice(cursor + 1, closeBrace);
    } else if (codeClean[idx] === ':') {
      idx = skipWhitespace(codeClean, idx + 1);
      if (codeClean.slice(idx, idx + 6).startsWith('async') && /\s/.test(codeClean[idx + 5] || '')) {
        idx = skipWhitespace(codeClean, idx + 5);
      }
      if (codeClean.slice(idx, idx + 8) === 'function' && /[\s(]/.test(codeClean[idx + 8] || '')) {
        idx = skipWhitespace(codeClean, idx + 8);
        if (codeClean[idx] !== '(') continue;
        const closeParen = findMatchingDelim(codeClean, idx, '(', ')');
        if (closeParen === -1) continue;
        let cursor = skipWhitespace(codeClean, closeParen + 1);
        if (codeClean[cursor] === ':') {
          const nextBrace = codeClean.indexOf('{', cursor);
          if (nextBrace === -1 || nextBrace - cursor > 160) continue;
          cursor = nextBrace;
        }
        if (codeClean[cursor] !== '{') continue;
        const closeBrace = findMatchingDelim(codeClean, cursor, '{', '}');
        if (closeBrace === -1) continue;
        body = codeClean.slice(cursor + 1, closeBrace);
      } else {
        // Arrow function: (e) => { ... } or e => { ... } or e => expr
        if (codeClean[idx] === '(') {
          const closeParen = findMatchingDelim(codeClean, idx, '(', ')');
          if (closeParen === -1) continue;
          idx = skipWhitespace(codeClean, closeParen + 1);
          if (codeClean[idx] === ':') {
            const arrowIdx = codeClean.indexOf('=>', idx);
            if (arrowIdx === -1 || arrowIdx - idx > 120) continue;
            idx = arrowIdx;
          }
        } else {
          const idMatch = /^[A-Za-z_$][\w$]*/.exec(codeClean.slice(idx));
          if (!idMatch) continue;
          idx = skipWhitespace(codeClean, idx + idMatch[0].length);
        }
        if (codeClean.slice(idx, idx + 2) !== '=>') continue;
        const afterArrow = skipWhitespace(codeClean, idx + 2);
        if (codeClean[afterArrow] === '{') {
          const closeBrace = findMatchingDelim(codeClean, afterArrow, '{', '}');
          if (closeBrace === -1) continue;
          body = codeClean.slice(afterArrow + 1, closeBrace);
        } else {
          const end = codeClean.indexOf('\n', afterArrow);
          body = codeClean.slice(afterArrow, end === -1 ? codeClean.length : end);
        }
      }
    }

    if (body && /\.setData\s*\(/.test(body) && !isThrottled(body)) {
      reportOnce(m.index, 'Unthrottled setData() inside onPageScroll.');
    }
  }

  // 2. Taro usePageScroll((res) => { ... })
  const taroScrollRe = /\busePageScroll\s*\(/g;
  while ((m = taroScrollRe.exec(codeClean)) !== null) {
    const openParen = m.index + m[0].length - 1;
    const closeParen = findMatchingDelim(codeClean, openParen, '(', ')');
    if (closeParen === -1) continue;
    const body = codeClean.slice(openParen + 1, closeParen);
    if (/(?:\.setData|\bset[A-Z][A-Za-z0-9_]*)\s*\(/.test(body) && !isThrottled(body)) {
      reportOnce(m.index, 'Unthrottled state/setData update inside usePageScroll.');
    }
  }
}

function scanInsecureNetworkCalls(codeNoComments, codeClean, lineOffsets, fileRel, findings) {
  const apiRe = /\b(?:wx|Taro)\.(request|uploadFile|downloadFile|connectSocket)\s*\(/g;
  const insecureUrlRe = /\b(http|ws):\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])\b)[^\s'"`),}]+/gi;
  let m;
  while ((m = apiRe.exec(codeClean)) !== null) {
    const openParen = m.index + m[0].length - 1;
    const closeParen = findMatchingDelim(codeClean, openParen, '(', ')');
    if (closeParen === -1) continue;
    const callSlice = codeNoComments.slice(openParen + 1, closeParen);
    insecureUrlRe.lastIndex = 0;
    let um;
    while ((um = insecureUrlRe.exec(callSlice)) !== null) {
      const proto = um[1].toLowerCase();
      pushFinding(findings, {
        severity: 'P1',
        ruleId: 'NETWORK_INSECURE_HTTP',
        file: fileRel,
        line: lineFromIndex(lineOffsets, openParen + 1 + um.index),
        message: `Insecure ${proto.toUpperCase()} URL (${um[0]}) used in Mini Program network API.`,
        suggestion: 'Switch endpoint to https:// (or wss:// for sockets) and configure legal domains in MP Admin.',
      });
    }
  }
}

function checkMissingPageFiles(findings, meta) {
  if (!meta.appJson) return;
  const appRoot = meta.appJsonPath ? path.dirname(meta.appJsonPath) : meta.miniprogramRoot;
  const appFileRel = path.relative(meta.projectDir, meta.appJsonPath || path.join(meta.miniprogramRoot, 'app.json'));

  const mainPages = Array.isArray(meta.appJson.pages) ? meta.appJson.pages.filter((p) => typeof p === 'string') : [];
  const mainPagesSet = new Set(mainPages.map((p) => p.replace(/^\/+/, '')));
  const pageEntries = [...mainPages];

  const subPackages = Array.isArray(meta.appJson.subPackages)
    ? meta.appJson.subPackages
    : Array.isArray(meta.appJson.subpackages)
      ? meta.appJson.subpackages
      : [];

  for (const sp of subPackages) {
    if (!sp || typeof sp !== 'object') continue;
    const root = String(sp.root || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const spPages = Array.isArray(sp.pages) ? sp.pages : [];
    for (const p of spPages) {
      if (typeof p !== 'string') continue;
      const cleanP = p.replace(/\\/g, '/').replace(/^\/+/, '');
      pageEntries.push(root ? `${root}/${cleanP}` : cleanP);
    }
  }

  for (const pageRoute of pageEntries) {
    const cleanRoute = pageRoute.replace(/^\/+/, '');
    const base = path.join(appRoot, cleanRoute);
    const hasScript = ['.ts', '.js'].some((ext) => isExistingFile(`${base}${ext}`));
    const hasWxml = isExistingFile(`${base}.wxml`);
    if (!hasScript || !hasWxml) {
      const missingParts = [!hasScript ? '.ts/.js' : null, !hasWxml ? '.wxml' : null].filter(Boolean).join(' and ');
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'APP_MISSING_PAGE_FILES',
        file: appFileRel,
        line: 1,
        message: `Page "${pageRoute}" is registered in app.json but missing ${missingParts} file(s).`,
        suggestion: `Create the missing files for "${pageRoute}" or remove the stale route from app.json.`,
      });
    }
  }

  // Validate tabBar pages are registered in main package `pages`
  const tabBarList = Array.isArray(meta.appJson.tabBar?.list) ? meta.appJson.tabBar.list : [];
  for (const item of tabBarList) {
    if (!item || typeof item.pagePath !== 'string' || !item.pagePath.trim()) continue;
    const normalizedTabPage = item.pagePath.replace(/^\/+/, '');
    if (!mainPagesSet.has(normalizedTabPage)) {
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'APP_TABBAR_NOT_IN_MAIN_PAGES',
        file: appFileRel,
        line: 1,
        message: `tabBar page "${item.pagePath}" is not registered in main package "pages" in app.json (tabBar pages cannot live in subpackages).`,
        suggestion: `Move "${item.pagePath}" into top-level "pages" in app.json.`,
      });
    }
  }
}

function auditCloudFunctions(findings, meta) {
  if (!meta.cloudfunctionRoot || !fs.existsSync(meta.cloudfunctionRoot)) return;
  const cfFiles = walkFiles(meta.cloudfunctionRoot, {
    skipDirs: IGNORED_DIRS,
    rootRealPath: meta.projectDir,
  }).filter((f) => /\.(js|ts|mjs|cjs)$/.test(f) && !/\.min\.(js|mjs|cjs)$/i.test(f));

  for (const filePath of cfFiles) {
    const readRes = readFileSafe(filePath);
    if (!readRes.ok) continue;
    const rel = path.relative(meta.projectDir, filePath);
    const codeNoComments = sanitizeJsSource(readRes.content, { blankStrings: false });
    const codeClean = sanitizeJsSource(readRes.content, { blankStrings: true });
    const lineOffsets = buildLineIndex(readRes.content);

    // 1. P0 CLOUDBASE_TRUSTED_CLIENT_OPENID (direct event.openid or destructured `{ openid } = event`)
    const hasGetWXContext = /\bgetWXContext\s*\(/.test(codeClean);
    const clientOpenIdRe = /(?:\bevent\.(?:openid|openId)\b|\{[^}]*\b(?:openid|openId)\b[^}]*\}\s*=\s*event\b)/g;
    const openIdMatch = clientOpenIdRe.exec(codeClean);
    if (openIdMatch && !hasGetWXContext) {
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'CLOUDBASE_TRUSTED_CLIENT_OPENID',
        file: rel,
        line: lineFromIndex(lineOffsets, openIdMatch.index),
        message: 'Cloud function trusts client-supplied openid from `event` without calling cloud.getWXContext().',
        suggestion: 'Always derive caller identity server-side via `const { OPENID } = cloud.getWXContext()`.',
      });
    }

    // 2. P1 CLOUDBASE_MISSING_DYNAMIC_ENV
    const initRe = /\bcloud\.init\s*\(/g;
    let initMatch;
    while ((initMatch = initRe.exec(codeClean)) !== null) {
      const openParen = initMatch.index + initMatch[0].length - 1;
      const closeParen = findMatchingDelim(codeClean, openParen, '(', ')');
      if (closeParen === -1) continue;
      const initArgs = codeNoComments.slice(openParen + 1, closeParen).trim();
      if (!initArgs || !/\benv\s*:/.test(initArgs)) {
        pushFinding(findings, {
          severity: 'P1',
          ruleId: 'CLOUDBASE_MISSING_DYNAMIC_ENV',
          file: rel,
          line: lineFromIndex(lineOffsets, initMatch.index),
          message: 'cloud.init() omits `env: cloud.DYNAMIC_CURRENT_ENV` and may target the wrong CloudBase environment.',
          suggestion: 'Initialize with `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`.',
        });
      }
    }
  }
}

function parseTaroDeclaredPrivateInfos(taroConfigContent) {
  const declared = new Set();
  if (!taroConfigContent) return declared;
  const stripped = sanitizeJsSource(taroConfigContent, { blankStrings: false });
  const arrMatch = /\brequiredPrivateInfos\s*:\s*\[([\s\S]*?)\]/.exec(stripped);
  if (!arrMatch) return declared;
  const itemRe = /['"`]([A-Za-z0-9_]+)['"`]/g;
  let m;
  while ((m = itemRe.exec(arrMatch[1])) !== null) {
    declared.add(m[1]);
  }
  return declared;
}

function isPlaceholderSecret(val) {
  return /^(?:your[_-]?|xxx+|placeholder|changeme|replace[_-]?me|example[_-]?secret)/i.test(val);
}

function handleAuditProject({ projectPath }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const findings = [];
  const skippedFiles = [];

  // Surface malformed JSON config files as P0 findings
  for (const errItem of meta.jsonErrors) {
    pushFinding(findings, {
      severity: 'P0',
      ruleId: 'CONFIG_INVALID_JSON',
      file: errItem.file,
      line: 1,
      message: `Invalid JSON in configuration file "${errItem.file}": ${errItem.error}`,
      suggestion: 'Fix JSON syntax (remove trailing commas/comments or malformed tokens) so DevTools and project tooling can parse it.',
    });
  }

  // Determine source root to scan
  const taroSrcDir = path.join(dir, 'src');
  const codeRoot = meta.stack.startsWith('taro-') && fs.existsSync(taroSrcDir) ? taroSrcDir : meta.miniprogramRoot;
  const skipDirs = new Set([...IGNORED_DIRS]);
  const skipPaths = new Set();
  if (meta.stack.startsWith('taro-')) {
    skipPaths.add(path.join(dir, 'dist'));
  }
  if (meta.cloudfunctionRoot) skipPaths.add(meta.cloudfunctionRoot);
  if (meta.cloudbaseRoot) skipPaths.add(meta.cloudbaseRoot);

  const walkedCodeRoot = fs.existsSync(codeRoot)
    ? walkFiles(codeRoot, { skipDirs, skipPaths, rootRealPath: dir })
    : [];

  const fileSet = new Set();
  const addCandidate = (p) => {
    if (p && isExistingFile(p)) fileSet.add(path.resolve(p));
  };

  for (const f of walkedCodeRoot) {
    const ext = path.extname(f).toLowerCase();
    const base = path.basename(f);
    if (LOCKFILES.has(base.toLowerCase())) continue;
    if (
      SOURCE_EXTS.has(ext) ||
      ext === '.json' ||
      ext === '.pem' ||
      base.startsWith('.env') ||
      /^private\.[^/\\]+\.key$/i.test(base)
    ) {
      addCandidate(f);
    }
  }

  // Also check project root for config files, .env*, private.<appid>.key, *.pem
  for (const rel of ['project.config.json', 'project.private.config.json', 'app.json']) {
    addCandidate(path.join(dir, rel));
  }
  if (meta.appJsonPath) addCandidate(meta.appJsonPath);
  if (meta.taroConfigPath) addCandidate(meta.taroConfigPath);
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (name.startsWith('.env') || /^private\.[^/\\]+\.key$/i.test(name) || name.toLowerCase().endsWith('.pem')) {
        addCandidate(path.join(dir, name));
      }
    }
  } catch {
    // ignore root readdir failure
  }

  const allTargetFiles = Array.from(fileSet);
  const usedPrivateApis = new Map();
  const fileAnalysesMap = new Map();
  let filesScanned = 0;

  const secretKeyRe =
    /(?:['"`])?\b(?:app[_-]?secret|wx[_-]?secret|mch[_-]?key|api[_-]?v3[_-]?key|pay[_-]?secret)\b(?:['"`])?\s*[:=]\s*['"`]([A-Za-z0-9_\-+/=]{8,})['"`]/gi;
  const envSecretRe =
    /^\s*(?:export\s+)?(?:WX_?APP_?SECRET|APP_?SECRET|WX_?SECRET|MCH_?KEY|API_?V3_?KEY|PAY_?SECRET)\s*=\s*['"]?([A-Za-z0-9_\-+/=]{8,})['"]?/gim;
  const pemKeyRe = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g;
  const locRegex = new RegExp(`\\b(?:wx|Taro)\\.(${PRIVATE_LOCATION_APIS.join('|')})\\b`, 'g');
  const deprecatedJsRe = /\b(?:wx|Taro)\.(getUserInfo|getUserProfile)\s*\(/g;

  for (const filePath of allTargetFiles) {
    const rel = path.relative(dir, filePath);
    const base = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    // Flag miniprogram-ci private upload key files regardless of content
    if (/^private\.[^/\\]+\.key$/i.test(base)) {
      filesScanned += 1;
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'SECURITY_PRIVATE_KEY',
        file: rel,
        line: 1,
        message: `WeChat miniprogram-ci upload private key file "${rel}" found inside the project.`,
        suggestion: 'Remove private.<appid>.key from the repository, add `private.*.key` to .gitignore, and rotate the upload key in MP Admin.',
      });
      continue;
    }

    if (/\.min\.(?:js|mjs|cjs)$/i.test(base)) {
      skippedFiles.push({ file: rel, reason: 'minified' });
      continue;
    }

    const readRes = readFileSafe(filePath, MAX_AUDIT_FILE_BYTES);
    if (!readRes.ok) {
      skippedFiles.push({ file: rel, reason: readRes.reason });
      continue;
    }
    filesScanned += 1;

    const content = readRes.content;
    const lineOffsets = buildLineIndex(content);
    const isEnvFile = base.startsWith('.env');
    const isJson = ext === '.json';
    const isPem = ext === '.pem';
    const isWxml = ext === '.wxml';
    const isWxss = ext === '.wxss';

    // 1. SECURITY_PRIVATE_KEY (PEM blocks)
    pemKeyRe.lastIndex = 0;
    let m;
    while ((m = pemKeyRe.exec(content)) !== null) {
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'SECURITY_PRIVATE_KEY',
        file: rel,
        line: lineFromIndex(lineOffsets, m.index),
        message: 'Embedded private key PEM block detected in project file.',
        suggestion: 'Remove private key material from source/config files, load from CI secrets, and rotate the compromised key.',
      });
    }
    if (isPem) continue;

    // 2. SECURITY_APPSECRET (.env* handled separately to avoid duplicate matches on quoted values)
    if (isEnvFile) {
      envSecretRe.lastIndex = 0;
      while ((m = envSecretRe.exec(content)) !== null) {
        if (isPlaceholderSecret(m[1])) continue;
        pushFinding(findings, {
          severity: 'P0',
          ruleId: 'SECURITY_APPSECRET',
          file: rel,
          line: lineFromIndex(lineOffsets, m.index),
          message: 'Hardcoded WeChat secret detected in environment file inside project.',
          suggestion: 'Keep secrets out of client build env files and .gitignore local .env files.',
        });
      }
      continue;
    }

    const isVue = ext === '.vue';
    const jsAuditableSource = isVue ? extractVueScriptPreservingLines(content) : content;
    const secretSource = !isJson && !isWxml && !isWxss ? sanitizeJsSource(jsAuditableSource, { blankStrings: false }) : content;
    secretKeyRe.lastIndex = 0;
    while ((m = secretKeyRe.exec(secretSource)) !== null) {
      if (isPlaceholderSecret(m[1])) continue;
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'SECURITY_APPSECRET',
        file: rel,
        line: lineFromIndex(lineOffsets, m.index),
        message: 'Hardcoded WeChat appSecret or payment/API secret detected in Mini Program project.',
        suggestion: 'Remove the secret from client/config code immediately, rotate it in MP Admin, and move signing/token exchange to a server or CloudBase function.',
      });
    }

    if (isJson || isWxss) continue;

    // 3. WXML rules (comments stripped, Mustache-aware tag extraction)
    if (isWxml) {
      fileAnalysesMap.set(filePath, analyzeWxmlOrVueTemplate(content, { isVue: false, lineOffsets }));
      const wxmlNoComments = stripWxmlComments(content);
      const tags = extractWxmlOpenTags(wxmlNoComments);
      for (const tag of tags) {
        if (/\bwx:for(?:-items)?\s*=/.test(tag.attrsText)) {
          const keyMatch = /\bwx:key\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/.exec(tag.attrsText);
          const keyVal = keyMatch ? (keyMatch[1] ?? keyMatch[2] ?? keyMatch[3] ?? '').trim() : '';
          if (!keyMatch || !keyVal) {
            pushFinding(findings, {
              severity: 'P1',
              ruleId: 'WXML_MISSING_WX_KEY',
              file: rel,
              line: lineFromIndex(lineOffsets, tag.index),
              message: `<${tag.tagName}> uses wx:for without a non-empty wx:key.`,
              suggestion: 'Add a unique, stable wx:key (e.g., wx:key="id" or wx:key="*this" for primitives).',
            });
          }
        }
        if (/\bopen-type\s*=\s*['"]getUserInfo['"]/.test(tag.attrsText)) {
          pushFinding(findings, {
            severity: 'P2',
            ruleId: 'DEPRECATED_USER_API',
            file: rel,
            line: lineFromIndex(lineOffsets, tag.index),
            message: 'Deprecated button open-type="getUserInfo" detected in WXML.',
            suggestion: 'Migrate to open-type="chooseAvatar" and <input type="nickname" /> with wx.login.',
          });
        }
      }
      continue;
    }

    // JS / TS / JSX / TSX / Vue <script> source checks
    const codeNoComments = sanitizeJsSource(jsAuditableSource, { blankStrings: false });
    const codeClean = sanitizeJsSource(jsAuditableSource, { blankStrings: true });

    // 4. NETWORK_INSECURE_HTTP (http:// and ws:// inside balanced network calls)
    scanInsecureNetworkCalls(codeNoComments, codeClean, lineOffsets, rel, findings);

    // 5. PERF_SETDATA_IN_LOOP (balanced loop/iterator bodies)
    scanSetDataInLoops(codeClean, lineOffsets, rel, findings);

    // 6. PERF_SETDATA_ON_SCROLL (balanced onPageScroll + Taro usePageScroll)
    scanSetDataOnScroll(codeClean, lineOffsets, rel, findings);

    // 7. PRIVACY_MISSING_PRIVATE_INFOS usage tracking (per distinct API)
    locRegex.lastIndex = 0;
    while ((m = locRegex.exec(codeNoComments)) !== null) {
      const apiName = m[1];
      if (!usedPrivateApis.has(apiName)) {
        usedPrivateApis.set(apiName, { file: rel, line: lineFromIndex(lineOffsets, m.index) });
      }
    }

    // 8. DEPRECATED_USER_API in JS/TS (getUserProfile = P1 functionally broken, getUserInfo = P2)
    deprecatedJsRe.lastIndex = 0;
    while ((m = deprecatedJsRe.exec(codeNoComments)) !== null) {
      const apiName = m[1];
      const isProfile = apiName === 'getUserProfile';
      pushFinding(findings, {
        severity: isProfile ? 'P1' : 'P2',
        ruleId: 'DEPRECATED_USER_API',
        file: rel,
        line: lineFromIndex(lineOffsets, m.index),
        message: isProfile
          ? 'Deprecated wx.getUserProfile / Taro.getUserProfile API returns anonymous default avatar and nickname on modern base libraries.'
          : 'Deprecated wx.getUserInfo / Taro.getUserInfo API usage.',
        suggestion: 'Use wx.login on backend plus button open-type="chooseAvatar" and <input type="nickname" />.',
      });
    }

    // 9. DOM / JSX / Vue template nesting analysis
    if (ext === '.tsx' || ext === '.jsx') {
      fileAnalysesMap.set(filePath, analyzeJsxFile(content, { lineOffsets }));
    } else if (ext === '.vue') {
      fileAnalysesMap.set(filePath, analyzeWxmlOrVueTemplate(content, { isVue: true, lineOffsets }));
    }
  }

  // Config-level checks
  const taroConfigRead = meta.taroConfigPath ? readFileSafe(meta.taroConfigPath) : { ok: false, content: '' };
  const taroConfigContent = taroConfigRead.ok ? taroConfigRead.content : '';

  const declaredPrivateInfos = new Set();
  if (Array.isArray(meta.appJson?.requiredPrivateInfos)) {
    for (const api of meta.appJson.requiredPrivateInfos) {
      if (typeof api === 'string' && api.trim()) declaredPrivateInfos.add(api.trim());
    }
  }
  for (const api of parseTaroDeclaredPrivateInfos(taroConfigContent)) {
    declaredPrivateInfos.add(api);
  }

  for (const [api, usage] of usedPrivateApis.entries()) {
    if (!declaredPrivateInfos.has(api)) {
      pushFinding(findings, {
        severity: 'P1',
        ruleId: 'PRIVACY_MISSING_PRIVATE_INFOS',
        file: usage.file,
        line: usage.line,
        message: `Privacy-sensitive API "${api}" is used without declaring "${api}" in "requiredPrivateInfos" in app.json / app.config.`,
        suggestion: `Add "${api}" to "requiredPrivateInfos" in app.json (or src/app.config.ts) and configure matching permission/privacy guide.`,
      });
    }
  }

  const taroConfigNoComments = taroConfigContent ? sanitizeJsSource(taroConfigContent, { blankStrings: false }) : '';
  const hasLazyCodeLoading =
    meta.appJson?.lazyCodeLoading === 'requiredComponents' ||
    /\blazyCodeLoading\s*:\s*['"`]requiredComponents['"`]/.test(taroConfigNoComments);

  if ((meta.appJson || meta.taroConfigPath) && !hasLazyCodeLoading) {
    pushFinding(findings, {
      severity: 'P2',
      ruleId: 'CONFIG_LAZY_CODE_LOADING',
      file: path.relative(dir, meta.appJsonPath || meta.taroConfigPath),
      line: 1,
      message: 'Missing "lazyCodeLoading": "requiredComponents" in app configuration.',
      suggestion: 'Set "lazyCodeLoading": "requiredComponents" to avoid injecting unused components on startup.',
    });
  }

  if (!meta.stack.startsWith('taro-')) {
    checkMissingPageFiles(findings, meta);
  }
  auditCloudFunctions(findings, meta);

  const domNesting = buildNestingAudit({ fileAnalysesMap, projectDir: dir, meta, findings });

  const summary = {
    total: findings.length,
    P0: findings.filter((f) => f.severity === 'P0').length,
    P1: findings.filter((f) => f.severity === 'P1').length,
    P2: findings.filter((f) => f.severity === 'P2').length,
  };

  return {
    projectDir: dir,
    stack: meta.stack,
    filesScanned,
    skippedFilesCount: skippedFiles.length,
    summary,
    domNesting,
    findings,
  };
}

function writeScaffoldFiles(files, overwrite) {
  if (!overwrite) {
    const conflicts = files.filter((f) => fs.existsSync(f.path)).map((f) => f.path);
    if (conflicts.length > 0) {
      throw new Error(`Target file(s) already exist (pass overwrite: true to replace): ${conflicts.join(', ')}`);
    }
  }
  for (const file of files) {
    fs.mkdirSync(path.dirname(file.path), { recursive: true });
    fs.writeFileSync(file.path, file.content, 'utf8');
  }
  return files.map((f) => f.path);
}

function detectTaroStyleExt(deps = {}) {
  if (deps.sass || deps['node-sass'] || deps['@tarojs/plugin-sass'] || deps['sass-loader']) {
    return { ext: 'scss', vueLang: 'scss' };
  }
  if (deps.less || deps['less-loader']) {
    return { ext: 'less', vueLang: 'less' };
  }
  if (deps.stylus || deps['stylus-loader']) {
    return { ext: 'styl', vueLang: 'stylus' };
  }
  return { ext: 'css', vueLang: null };
}

function toPascalCase(str) {
  const cleaned = str
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
  if (!cleaned) return 'Page';
  return /^[0-9]/.test(cleaned) ? `Page${cleaned}` : cleaned;
}

function handleScaffoldItem({ projectPath, kind, name, subpackage, overwrite = false, language }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const cleanName = sanitizeRelativeName(name);
  const subClean = subpackage ? sanitizeRelativeName(subpackage) : null;
  const leaf = path.posix.basename(cleanName);
  const leafJson = JSON.stringify(leaf);

  if (language !== undefined && language !== 'ts' && language !== 'js') {
    throw new Error(`Invalid language "${language}". Must be "ts" or "js".`);
  }
  const useTs = language ? language === 'ts' : meta.hasTypeScript;
  const scriptExt = useTs ? '.ts' : '.js';

  if (kind === 'native-page') {
    const subPageRel = `pages/${cleanName}/${leaf}`;
    const route = subClean ? `${subClean}/${subPageRel}` : subPageRel;
    const base = assertPathWithinDir(dir, path.join(meta.miniprogramRoot, route), 'target path', { allowRoot: false });
    const created = writeScaffoldFiles(
      [
        {
          path: `${base}${scriptExt}`,
          content: `Page({\n  data: {\n    title: ${leafJson},\n    loading: false,\n  },\n\n  onLoad() {\n    // Initialize page state\n  },\n});\n`,
        },
        {
          path: `${base}.wxml`,
          content: `<view class="page">\n  <view class="page-title">{{title}}</view>\n</view>\n`,
        },
        {
          path: `${base}.wxss`,
          content: `.page {\n  min-height: 100vh;\n  padding: 32rpx;\n  box-sizing: border-box;\n}\n\n.page-title {\n  font-size: 36rpx;\n  font-weight: 600;\n}\n`,
        },
        {
          path: `${base}.json`,
          content: `${JSON.stringify({ navigationBarTitleText: leaf, usingComponents: {} }, null, 2)}\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      language: useTs ? 'ts' : 'js',
      createdFiles: created,
      registrationSnippet: subClean
        ? `Add ${JSON.stringify(subPageRel)} to subPackages[root=${JSON.stringify(subClean)}].pages in app.json`
        : `Add ${JSON.stringify(route)} to "pages" in app.json`,
      route,
    };
  }

  if (kind === 'native-component') {
    const compRel = subClean
      ? path.join(subClean, 'components', cleanName, leaf)
      : path.join('components', cleanName, leaf);
    const base = assertPathWithinDir(dir, path.join(meta.miniprogramRoot, compRel), 'target path', { allowRoot: false });
    const created = writeScaffoldFiles(
      [
        {
          path: `${base}${scriptExt}`,
          content: `Component({\n  options: {\n    styleIsolation: 'isolated',\n    pureDataPattern: /^_/,\n  },\n\n  properties: {\n    label: {\n      type: String,\n      value: '',\n    },\n  },\n\n  data: {},\n\n  lifetimes: {\n    attached() {\n      // Component mounted\n    },\n    detached() {\n      // Clean up timers or listeners\n    },\n  },\n\n  methods: {\n    onTap() {\n      this.triggerEvent('action');\n    },\n  },\n});\n`,
        },
        {
          path: `${base}.wxml`,
          content: `<view class="comp-root" bindtap="onTap">\n  <text>{{label}}</text>\n  <slot />\n</view>\n`,
        },
        {
          path: `${base}.wxss`,
          content: `.comp-root {\n  display: flex;\n  align-items: center;\n}\n`,
        },
        {
          path: `${base}.json`,
          content: `${JSON.stringify({ component: true, usingComponents: {} }, null, 2)}\n`,
        },
      ],
      overwrite
    );
    const usingPath = `/${path.relative(meta.miniprogramRoot, base).replace(/\\/g, '/')}`;
    return {
      kind,
      language: useTs ? 'ts' : 'js',
      createdFiles: created,
      registrationSnippet: `Add ${leafJson}: ${JSON.stringify(usingPath)} to "usingComponents" in page/app .json`,
    };
  }

  if (kind === 'taro-react-page') {
    const subPageRel = `pages/${cleanName}/index`;
    const route = subClean ? `${subClean}/${subPageRel}` : subPageRel;
    const baseDir = assertPathWithinDir(dir, path.join(dir, 'src', path.dirname(route)), 'target path', { allowRoot: false });
    const style = detectTaroStyleExt(meta.deps);
    const componentName = `${toPascalCase(leaf)}Page`;
    const pageExt = useTs ? '.tsx' : '.jsx';
    const configExt = useTs ? '.ts' : '.js';
    const appConfigFile = `src/app.config${configExt}`;

    const created = writeScaffoldFiles(
      [
        {
          path: path.join(baseDir, `index${pageExt}`),
          content: `import { View, Text } from '@tarojs/components';\nimport { useLoad } from '@tarojs/taro';\nimport './index.${style.ext}';\n\nexport default function ${componentName}() {\n  useLoad(() => {\n    // Initialize page\n  });\n\n  return (\n    <View className='page'>\n      <Text className='page-title'>{${leafJson}}</Text>\n    </View>\n  );\n}\n`,
        },
        {
          path: path.join(baseDir, `index.config${configExt}`),
          content: `export default definePageConfig({\n  navigationBarTitleText: ${leafJson},\n});\n`,
        },
        {
          path: path.join(baseDir, `index.${style.ext}`),
          content: `.page {\n  min-height: 100vh;\n  padding: 32rpx;\n}\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      language: useTs ? 'ts' : 'js',
      styleExt: style.ext,
      createdFiles: created,
      registrationSnippet: subClean
        ? `Add ${JSON.stringify(subPageRel)} to subPackages: [{ root: ${JSON.stringify(subClean)}, pages: [${JSON.stringify(subPageRel)}] }] in ${appConfigFile}`
        : `Add ${JSON.stringify(route)} to "pages" in ${appConfigFile}`,
      route,
    };
  }

  if (kind === 'taro-vue-page') {
    const subPageRel = `pages/${cleanName}/index`;
    const route = subClean ? `${subClean}/${subPageRel}` : subPageRel;
    const baseDir = assertPathWithinDir(dir, path.join(dir, 'src', path.dirname(route)), 'target path', { allowRoot: false });
    const style = detectTaroStyleExt(meta.deps);
    const configExt = useTs ? '.ts' : '.js';
    const appConfigFile = `src/app.config${configExt}`;
    const scriptTag = useTs ? '<script setup lang="ts">' : '<script setup>';
    const styleTag = style.vueLang ? `<style lang="${style.vueLang}">` : '<style>';

    const created = writeScaffoldFiles(
      [
        {
          path: path.join(baseDir, 'index.vue'),
          content: `<template>\n  <view class="page">\n    <text class="page-title">${leaf}</text>\n  </view>\n</template>\n\n${scriptTag}\nimport { useLoad } from '@tarojs/taro';\n\nuseLoad(() => {\n  // Initialize page\n});\n</script>\n\n${styleTag}\n.page {\n  min-height: 100vh;\n  padding: 32rpx;\n}\n</style>\n`,
        },
        {
          path: path.join(baseDir, `index.config${configExt}`),
          content: `export default definePageConfig({\n  navigationBarTitleText: ${leafJson},\n});\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      language: useTs ? 'ts' : 'js',
      styleExt: style.ext,
      createdFiles: created,
      registrationSnippet: subClean
        ? `Add ${JSON.stringify(subPageRel)} to subPackages: [{ root: ${JSON.stringify(subClean)}, pages: [${JSON.stringify(subPageRel)}] }] in ${appConfigFile}`
        : `Add ${JSON.stringify(route)} to "pages" in ${appConfigFile}`,
      route,
    };
  }

  if (kind === 'cloud-function') {
    const cfRoot = meta.cloudfunctionRoot || path.join(dir, 'cloudfunctions');
    const fnDir = assertPathWithinDir(dir, path.join(cfRoot, cleanName), 'target path', { allowRoot: false });
    const created = writeScaffoldFiles(
      [
        {
          path: path.join(fnDir, 'index.js'),
          content: `const cloud = require('wx-server-sdk');\n\ncloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });\nconst db = cloud.database();\n\nexports.main = async (event) => {\n  const { OPENID, APPID } = cloud.getWXContext();\n  return {\n    ok: true,\n    openid: OPENID,\n    appid: APPID,\n    event,\n  };\n};\n`,
        },
        {
          path: path.join(fnDir, 'package.json'),
          content: `${JSON.stringify(
            {
              name: leaf,
              version: '1.0.0',
              main: 'index.js',
              dependencies: {
                'wx-server-sdk': '~2.6.3',
              },
            },
            null,
            2
          )}\n`,
        },
        {
          path: path.join(fnDir, 'config.json'),
          content: `${JSON.stringify({ permissions: { openapi: [] } }, null, 2)}\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      createdFiles: created,
      registrationSnippet: `Deploy ${JSON.stringify(cleanName)} via WeChat DevTools (cloud-side dependency install recommended).`,
    };
  }

  throw new Error(`Unsupported scaffold kind "${kind}".`);
}

async function handleDevToolsCli(argsInput) {
  const opts = argsInput && typeof argsInput === 'object' ? argsInput : {};
  const action = opts.action || 'status';
  return runDevToolsAction(action, opts);
}

function probePortHost(port, host, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.unref();
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function probeLoopbackPort(port, timeoutMs = 800) {
  const [ipv4Open, ipv6Open] = await Promise.all([
    probePortHost(port, '127.0.0.1', timeoutMs),
    probePortHost(port, '::1', timeoutMs),
  ]);
  if (ipv4Open) return { open: true, host: '127.0.0.1', wsEndpoint: `ws://127.0.0.1:${port}` };
  if (ipv6Open) return { open: true, host: '::1', wsEndpoint: `ws://[::1]:${port}` };
  return { open: false, host: null, wsEndpoint: `ws://127.0.0.1:${port}` };
}

async function detectGlobalAutomator() {
  const isWin = process.platform === 'win32';
  const probes = [
    { bin: isWin ? 'npm.cmd' : 'npm', args: ['root', '-g'], subPath: ['miniprogram-automator', 'package.json'] },
    { bin: isWin ? 'pnpm.cmd' : 'pnpm', args: ['root', '-g'], subPath: ['miniprogram-automator', 'package.json'] },
    {
      bin: isWin ? 'yarn.cmd' : 'yarn',
      args: ['global', 'dir'],
      subPath: ['node_modules', 'miniprogram-automator', 'package.json'],
    },
  ];

  for (const p of probes) {
    try {
      const { stdout } = await execCommandSafe(p.bin, p.args, { timeoutMs: 5000 });
      const root = stdout.trim();
      if (root && isExistingFile(path.join(root, ...p.subPath))) {
        return { installed: true, via: p.bin, path: path.join(root, ...p.subPath) };
      }
    } catch {
      // ignore unavailable package manager
    }
  }
  return { installed: false, via: null, path: null };
}

async function handleAutomatorProbe({
  projectPath,
  port = 9420,
  generateTemplate = false,
  outputPath,
  overwrite = false,
}) {
  const dir = assertExistingDir(projectPath);
  const validPort = validatePort(port, 'port', 9420);
  const meta = resolveProjectMetadata(dir);
  const cliPath = findDevToolsCli();

  // Local detection via Node's module resolution (supports hoisted monorepos & pnpm/yarn)
  let localInstalled = false;
  let localAutomatorPath = null;
  try {
    const req = createRequire(path.join(dir, 'package.json'));
    const resolved = req.resolve('miniprogram-automator/package.json');
    if (isExistingFile(resolved)) {
      localInstalled = true;
      localAutomatorPath = resolved;
    }
  } catch {
    const directPkg = path.join(dir, 'node_modules', 'miniprogram-automator', 'package.json');
    if (isExistingFile(directPkg)) {
      localInstalled = true;
      localAutomatorPath = directPkg;
    }
  }

  const globalCheck = await detectGlobalAutomator();
  const globalInstalled = globalCheck.installed;

  const probe = await probeLoopbackPort(validPort);
  const portListening = probe.open;
  const fallbackCliPath = getDefaultDevToolsCliPath(process.platform);

  const cleanupStatement = portListening
    ? 'miniProgram.disconnect();'
    : 'await miniProgram.close();';

  const template = `import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import automator from 'miniprogram-automator';

const projectPath = ${JSON.stringify(dir)};
const cliPath = ${JSON.stringify(cliPath || fallbackCliPath)};
const screenshotPath = path.join(os.tmpdir(), 'miniprogram-e2e.png');

let miniProgram;
try {
  miniProgram = ${
    portListening
      ? `await automator.connect({ wsEndpoint: ${JSON.stringify(probe.wsEndpoint)} });`
      : `await automator.launch({ cliPath, projectPath, timeout: 60000 });`
  }
  const page = await miniProgram.currentPage();
  assert.ok(page, 'Expected active page');
  await page.waitFor(300);
  await miniProgram.screenshot({ path: screenshotPath });
  console.log('E2E smoke passed on:', page.path, 'screenshot:', screenshotPath);
} finally {
  if (miniProgram) ${cleanupStatement}
}
`;

  let wroteTemplatePath = null;
  let esmNote = null;
  if (outputPath) {
    const resolvedOut = assertPathWithinDir(dir, outputPath, 'outputPath', { allowRoot: false });
    if (!overwrite && fs.existsSync(resolvedOut)) {
      throw new Error(`Target file already exists (pass overwrite: true to replace): ${resolvedOut}`);
    }
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, template, 'utf8');
    wroteTemplatePath = resolvedOut;
    if (resolvedOut.toLowerCase().endsWith('.js') && meta.pkgJson?.type !== 'module') {
      esmNote =
        'Generated template uses ESM imports and top-level await. Prefer a `.mjs` extension (e.g. `e2e/smoke.mjs`) or set `"type": "module"` in package.json.';
    }
  }

  return {
    projectDir: dir,
    devtoolsCliFound: Boolean(cliPath),
    devtoolsCliPath: cliPath,
    automatorInstalled: localInstalled || globalInstalled,
    localAutomatorInstalled: localInstalled,
    localAutomatorPath,
    globalAutomatorInstalled: globalInstalled,
    globalAutomatorVia: globalCheck.via,
    automationPort: validPort,
    portListening,
    listeningHost: probe.host,
    wsEndpoint: probe.wsEndpoint,
    recommendedMode: portListening
      ? `automator.connect({ wsEndpoint: ${JSON.stringify(probe.wsEndpoint)} })`
      : 'automator.launch({ cliPath, projectPath })',
    recommendedTeardown: portListening ? 'miniProgram.disconnect()' : 'await miniProgram.close()',
    wroteTemplatePath,
    ...(esmNote ? { esmNote } : {}),
    ...(generateTemplate ? { template } : {}),
  };
}

const TOOLS = [
  {
    name: 'wx_detect_project',
    description:
      'Detect WeChat Mini Program stack (Native, Taro React/Vue, CloudBase), configs, pages, subpackages, Taro baseLevel, packOptions, usingComponents, and local DevTools CLI.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
      },
      required: ['projectPath'],
    },
    handler: handleDetectProject,
  },
  {
    name: 'wx_analyze_bundle',
    description:
      'Analyze Mini Program Main Package vs Subpackage sizes (raw disk, lightweight code-minified estimate, and package-stream gzip/brotli) against 2,048 KB / 20,480 KB limits, detect dev unminified builds & sourcemaps, and flag oversized local assets.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        targetDir: { type: 'string', description: 'Optional relative build directory inside projectPath (e.g., "dist/weapp" for Taro).' },
      },
      required: ['projectPath'],
    },
    handler: handleAnalyzeBundle,
  },
  {
    name: 'wx_audit_project',
    description:
      'Statically audit Mini Program code and config for secrets/private keys, insecure HTTP/WS, missing wx:key, setData anti-patterns, DOM/JSX/WXML nesting depth & Taro baseLevel risks, privacy scopes, CloudBase auth, and missing pages.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
      },
      required: ['projectPath'],
    },
    handler: handleAuditProject,
  },
  {
    name: 'wx_scaffold_item',
    description:
      'Scaffold a Native page/component, Taro React/Vue page, or CloudBase cloud function (auto-detecting TS/JS and CSS preprocessor) without overwriting existing files by default.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        kind: {
          type: 'string',
          enum: ['native-page', 'native-component', 'taro-react-page', 'taro-vue-page', 'cloud-function'],
          description: 'Item template type to generate.',
        },
        name: { type: 'string', description: 'Relative item name (segments matching [a-zA-Z0-9_-]+, e.g., "order-detail" or "orders/detail").' },
        subpackage: { type: 'string', description: 'Optional subpackage root (e.g., "packages/trade").' },
        language: { type: 'string', enum: ['ts', 'js'], description: 'Optional script language override (auto-detected from tsconfig/project.config.json by default).' },
        overwrite: { type: 'boolean', description: 'Whether to overwrite existing files (default false).' },
      },
      required: ['projectPath', 'kind', 'name'],
    },
    handler: handleScaffoldItem,
  },
  {
    name: 'wx_devtools_cli',
    description: 'Inspect or invoke WeChat DevTools CLI (status, islogin, open, build-npm, preview, auto-preview, upload, auto).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: SUPPORTED_DEVTOOLS_ACTIONS,
          description: 'CLI action to run.',
        },
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        version: { type: 'string', description: 'Version tag for upload action.' },
        desc: { type: 'string', description: 'Release description for upload action.' },
        qrOutputPath: { type: 'string', description: 'Optional path inside projectPath for preview QR image output.' },
        infoOutputPath: { type: 'string', description: 'Optional path inside projectPath for preview/auto-preview/upload metadata JSON output.' },
        autoPort: { type: 'number', description: 'Port for auto action (integer 1-65535, default 9420).' },
        timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (1000-600000, default 60000).' },
        dryRun: { type: 'boolean', description: 'Return resolved CLI path and arguments without executing.' },
      },
      required: ['action'],
    },
    handler: handleDevToolsCli,
  },
  {
    name: 'wx_automator_probe',
    description: 'Check miniprogram-automator installation, DevTools CLI, and automation port readiness, and optionally emit a cross-platform E2E smoke script.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        port: { type: 'number', description: 'Automation WebSocket port to probe (integer 1-65535, default 9420).' },
        generateTemplate: { type: 'boolean', description: 'Include a ready-to-run E2E smoke test script in the output.' },
        outputPath: { type: 'string', description: 'Optional relative path inside projectPath to write the generated E2E script (prefer .mjs).' },
        overwrite: { type: 'boolean', description: 'Whether to overwrite an existing file at outputPath (default false).' },
      },
      required: ['projectPath'],
    },
    handler: handleAutomatorProbe,
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

function isValidRequestId(id) {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

let shuttingDown = false;
let rl = null;

function safeStderrWrite(message) {
  if (shuttingDown || process.stderr.destroyed || !process.stderr.writable) return;
  try {
    process.stderr.write(message);
  } catch {
    // Ignore EPIPE / destroyed stream when parent already exited
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (rl) {
    try {
      rl.close();
    } catch {
      // Ignore close errors during teardown
    }
  }
  process.exit(code);
}

function isBrokenPipeError(err) {
  return Boolean(err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED'));
}

function sendMessage(payload) {
  if (shuttingDown || process.stdout.destroyed || !process.stdout.writable) {
    shutdown(0);
    return;
  }
  try {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } catch (err) {
    if (isBrokenPipeError(err)) {
      shutdown(0);
      return;
    }
    safeStderrWrite(`[wx-tools] stdout write failed: ${err?.stack || err?.message || String(err)}\n`);
    shutdown(1);
  }
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  sendMessage({
    jsonrpc: '2.0',
    id: isValidRequestId(id) ? id : null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
}

async function handleRequest(msg) {
  // Batch requests are not supported; return JSON-RPC 2.0 Invalid Request (-32600).
  if (Array.isArray(msg)) {
    sendError(null, -32600, 'JSON-RPC batch requests are not supported.');
    return;
  }

  if (!msg || typeof msg !== 'object') {
    sendError(null, -32600, 'Invalid JSON-RPC 2.0 request.');
    return;
  }

  // Silently ignore valid JSON-RPC responses sent by the peer (no `method`, has `result` or `error`).
  if (
    msg.jsonrpc === '2.0' &&
    !Object.hasOwn(msg, 'method') &&
    (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))
  ) {
    return;
  }

  const hasId = Object.hasOwn(msg, 'id');

  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method) {
    sendError(hasId && isValidRequestId(msg.id) ? msg.id : null, -32600, 'Invalid JSON-RPC 2.0 request.');
    return;
  }

  // True notifications omit `id` completely and expect no response.
  if (!hasId) {
    return;
  }

  // In MCP / JSON-RPC 2.0, `id: null` or non-string/non-number `id` is an Invalid Request.
  if (!isValidRequestId(msg.id)) {
    sendError(null, -32600, 'Invalid JSON-RPC 2.0 request id: must be a string or finite number.');
    return;
  }

  const { id, method, params } = msg;

  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
    sendError(id, -32602, 'Invalid params: expected an object.');
    return;
  }

  try {
    if (method === 'initialize') {
      const requestedVersion = params?.protocolVersion;
      const protocolVersion =
        typeof requestedVersion === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
          ? requestedVersion
          : SUPPORTED_PROTOCOL_VERSIONS[0];
      sendResult(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const tool = TOOL_MAP.get(toolName);
      if (!tool) {
        sendError(id, -32602, `Unknown tool: ${String(toolName)}`);
        return;
      }
      const rawArgs = params?.arguments;
      if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
        sendError(id, -32602, 'Invalid tool arguments: expected an object.');
        return;
      }
      try {
        const result = await tool.handler(rawArgs || {});
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        });
      } catch (toolErr) {
        sendResult(id, {
          isError: true,
          content: [{ type: 'text', text: toolErr instanceof Error ? toolErr.message : String(toolErr) }],
        });
      }
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : 'Internal server error');
  }
}

process.stdout.on('error', (err) => {
  if (isBrokenPipeError(err)) {
    shutdown(0);
    return;
  }
  safeStderrWrite(`[wx-tools] stdout error: ${err?.stack || err?.message || String(err)}\n`);
  shutdown(1);
});

// Prevent broken stderr pipe from triggering EPIPE -> uncaughtException infinite spin loops.
process.stderr.on('error', () => {});

process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? reason.stack || reason.message : String(reason);
  safeStderrWrite(`[wx-tools] Unhandled rejection: ${detail}\n`);
});

process.on('uncaughtException', (err) => {
  if (isBrokenPipeError(err)) {
    shutdown(0);
    return;
  }
  safeStderrWrite(`[wx-tools] Uncaught exception: ${err?.stack || err?.message || String(err)}\n`);
  shutdown(1);
});

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
if (process.platform !== 'win32') {
  process.on('SIGHUP', () => shutdown(0));
}

rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('close', () => shutdown(0));
process.stdin.on('end', () => shutdown(0));
process.stdin.on('close', () => shutdown(0));
process.stdin.on('error', () => shutdown(0));

rl.on('line', (line) => {
  if (shuttingDown) return;
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  void handleRequest(parsed);
});

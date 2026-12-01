#!/usr/bin/env node
/**
 * Zero-dependency MCP (Model Context Protocol) server for WeChat Mini Program development.
 * Transport: JSON-RPC 2.0 over newline-delimited stdio.
 * IMPORTANT: Never write diagnostics to stdout; stdout is reserved strictly for JSON-RPC messages.
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import readline from 'node:readline';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SERVER_INFO = {
  name: 'wechat-miniprogram-tools',
  version: '1.0.0',
};

const SUPPORTED_PROTOCOL_VERSION = '2024-11-05';
const MAIN_PACKAGE_LIMIT = 2 * 1024 * 1024; // 2 MB
const TOTAL_PACKAGE_LIMIT = 20 * 1024 * 1024; // 20 MB
const LARGE_ASSET_THRESHOLD = 100 * 1024; // 100 KB

const DEVTOOLS_CLI_CANDIDATES = [
  process.env.WECHAT_DEVTOOLS_CLI,
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
  'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat',
  'C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat',
].filter(Boolean);

const IGNORED_DIRS = new Set(['node_modules', '.git', '.idea', '.vscode', 'miniprogram_npm']);
const ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ttf', '.woff', '.woff2', '.mp3', '.mp4']);
const SOURCE_EXTS = new Set(['.wxml', '.wxss', '.js', '.ts', '.tsx', '.jsx', '.vue', '.mjs', '.cjs']);

function findDevToolsCli() {
  for (const candidate of DEVTOOLS_CLI_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function assertExistingDir(dirPath, label = 'projectPath') {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new Error(`${label} is required and must be a string.`);
  }
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`${label} does not exist or is not a directory: ${resolved}`);
  }
  return resolved;
}

function sanitizeRelativeName(name) {
  if (!name || typeof name !== 'string') {
    throw new Error('name is required.');
  }
  const cleaned = name.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Invalid name "${name}". Relative path segments cannot contain "." or "..".`);
  }
  return cleaned;
}

function walkFiles(dir, { skipDirs = IGNORED_DIRS } = {}) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) {
          stack.push(fullPath);
        }
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

function resolveProjectMetadata(projectDir) {
  const projectConfig = readJsonSafe(path.join(projectDir, 'project.config.json'));
  const privateConfig = readJsonSafe(path.join(projectDir, 'project.private.config.json'));
  const pkgJson = readJsonSafe(path.join(projectDir, 'package.json'));

  const miniprogramRootRel = projectConfig?.miniprogramRoot || '.';
  const miniprogramRoot = path.resolve(projectDir, miniprogramRootRel);
  const cloudfunctionRootRel = projectConfig?.cloudfunctionRoot || (fs.existsSync(path.join(projectDir, 'cloudfunctions')) ? 'cloudfunctions' : null);
  const cloudfunctionRoot = cloudfunctionRootRel ? path.resolve(projectDir, cloudfunctionRootRel) : null;

  const appJsonCandidates = [
    path.join(miniprogramRoot, 'app.json'),
    path.join(projectDir, 'app.json'),
    path.join(projectDir, 'dist', 'app.json'),
  ];
  let appJsonPath = null;
  let appJson = null;
  for (const candidate of appJsonCandidates) {
    const parsed = readJsonSafe(candidate);
    if (parsed) {
      appJsonPath = candidate;
      appJson = parsed;
      break;
    }
  }

  const taroConfigCandidates = ['src/app.config.ts', 'src/app.config.js', 'src/app.config.mjs']
    .map((rel) => path.join(projectDir, rel))
    .filter((p) => fs.existsSync(p));

  const deps = { ...(pkgJson?.dependencies || {}), ...(pkgJson?.devDependencies || {}) };
  const isTaro = Boolean(deps['@tarojs/taro'] || deps['@tarojs/cli']);
  let stack = 'native';
  if (isTaro) {
    stack = deps.vue || deps['@tarojs/plugin-framework-vue3'] ? 'taro-vue' : 'taro-react';
  }

  const hasCloudBase = Boolean(
    (cloudfunctionRoot && fs.existsSync(cloudfunctionRoot)) ||
      deps['wx-server-sdk'] ||
      deps['@cloudbase/js-sdk']
  );

  return {
    projectDir,
    stack,
    hasCloudBase,
    hasTypeScript: fs.existsSync(path.join(projectDir, 'tsconfig.json')),
    hasMiniprogramNpm:
      fs.existsSync(path.join(miniprogramRoot, 'miniprogram_npm')) ||
      fs.existsSync(path.join(projectDir, 'miniprogram_npm')),
    projectConfig,
    privateConfig,
    pkgJson,
    miniprogramRoot,
    miniprogramRootRel,
    cloudfunctionRoot,
    cloudfunctionRootRel,
    appJsonPath,
    appJson,
    taroConfigPath: taroConfigCandidates[0] || null,
  };
}

function handleDetectProject({ projectPath }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const subPackages = meta.appJson?.subPackages || meta.appJson?.subpackages || [];
  const cliPath = findDevToolsCli();

  let cloudFunctions = [];
  if (meta.cloudfunctionRoot && fs.existsSync(meta.cloudfunctionRoot)) {
    cloudFunctions = fs
      .readdirSync(meta.cloudfunctionRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  }

  return {
    projectDir: dir,
    stack: meta.stack,
    hasCloudBase: meta.hasCloudBase,
    hasTypeScript: meta.hasTypeScript,
    hasMiniprogramNpm: meta.hasMiniprogramNpm,
    appid: meta.projectConfig?.appid || null,
    projectname: meta.projectConfig?.projectname || meta.pkgJson?.name || null,
    compileType: meta.projectConfig?.compileType || null,
    libVersion: meta.projectConfig?.libVersion || meta.privateConfig?.libVersion || null,
    miniprogramRoot: meta.miniprogramRoot,
    cloudfunctionRoot: meta.cloudfunctionRoot,
    cloudFunctions,
    appJsonPath: meta.appJsonPath,
    taroConfigPath: meta.taroConfigPath,
    pagesCount: Array.isArray(meta.appJson?.pages) ? meta.appJson.pages.length : 0,
    pages: meta.appJson?.pages || [],
    subPackages: subPackages.map((sp) => ({
      root: sp.root,
      name: sp.name || null,
      pagesCount: Array.isArray(sp.pages) ? sp.pages.length : 0,
      independent: Boolean(sp.independent),
    })),
    tabBarCount: Array.isArray(meta.appJson?.tabBar?.list) ? meta.appJson.tabBar.list.length : 0,
    lazyCodeLoading: meta.appJson?.lazyCodeLoading || null,
    devtoolsCli: {
      found: Boolean(cliPath),
      path: cliPath,
    },
  };
}

function handleAnalyzeBundle({ projectPath, targetDir }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const scanRoot = targetDir ? assertExistingDir(path.resolve(dir, targetDir), 'targetDir') : meta.miniprogramRoot;

  const rootAppJson = readJsonSafe(path.join(scanRoot, 'app.json')) || meta.appJson;
  const subPackagesRaw = rootAppJson?.subPackages || rootAppJson?.subpackages || [];
  const subRoots = subPackagesRaw
    .map((sp) => (sp.root || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  const skipDirs = new Set(['node_modules', '.git', '.idea', '.vscode']);
  if (meta.cloudfunctionRootRel && !meta.cloudfunctionRootRel.startsWith('..')) {
    skipDirs.add(path.basename(meta.cloudfunctionRootRel));
  }

  const allFiles = walkFiles(scanRoot, { skipDirs });
  let totalBytes = 0;
  let mainBytes = 0;
  let npmBytes = 0;
  const subPackageBytes = Object.fromEntries(subRoots.map((r) => [r, 0]));
  const fileSizes = [];
  const largeAssets = [];

  for (const filePath of allFiles) {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    const rel = path.relative(scanRoot, filePath).replace(/\\/g, '/');
    totalBytes += size;
    fileSizes.push({ path: rel, bytes: size });

    if (rel === 'miniprogram_npm' || rel.startsWith('miniprogram_npm/')) {
      npmBytes += size;
    }

    const matchedSub = subRoots.find((sub) => rel === sub || rel.startsWith(`${sub}/`));
    if (matchedSub) {
      subPackageBytes[matchedSub] += size;
    } else {
      mainBytes += size;
    }

    const ext = path.extname(filePath).toLowerCase();
    if (ASSET_EXTS.has(ext) && size > LARGE_ASSET_THRESHOLD) {
      largeAssets.push({ path: rel, bytes: size, kb: Number((size / 1024).toFixed(1)) });
    }
  }

  fileSizes.sort((a, b) => b.bytes - a.bytes);
  largeAssets.sort((a, b) => b.bytes - a.bytes);

  const warnings = [];
  if (mainBytes > MAIN_PACKAGE_LIMIT) {
    warnings.push(`Main package exceeds 2 MB limit (${mainBytes} > ${MAIN_PACKAGE_LIMIT} bytes).`);
  } else if (mainBytes > MAIN_PACKAGE_LIMIT * 0.75) {
    warnings.push(`Main package exceeds 75% of 2 MB limit (${mainBytes} bytes).`);
  }
  for (const [sub, bytes] of Object.entries(subPackageBytes)) {
    if (bytes > MAIN_PACKAGE_LIMIT) {
      warnings.push(`Subpackage "${sub}" exceeds 2 MB limit (${bytes} > ${MAIN_PACKAGE_LIMIT} bytes).`);
    }
  }
  if (totalBytes > TOTAL_PACKAGE_LIMIT) {
    warnings.push(`Total bundle exceeds 20 MB limit (${totalBytes} > ${TOTAL_PACKAGE_LIMIT} bytes).`);
  }
  if (!rootAppJson?.lazyCodeLoading) {
    warnings.push('Missing "lazyCodeLoading": "requiredComponents" in app.json.');
  }
  if (largeAssets.length > 0) {
    warnings.push(`Found ${largeAssets.length} local asset(s) larger than 100 KB; move to CDN or CloudBase Storage.`);
  }

  return {
    scanRoot,
    limits: {
      perPackageBytes: MAIN_PACKAGE_LIMIT,
      totalBytes: TOTAL_PACKAGE_LIMIT,
    },
    mainPackage: {
      bytes: mainBytes,
      mb: Number((mainBytes / (1024 * 1024)).toFixed(3)),
      withinLimit: mainBytes <= MAIN_PACKAGE_LIMIT,
    },
    subPackages: Object.entries(subPackageBytes).map(([root, bytes]) => ({
      root,
      bytes,
      mb: Number((bytes / (1024 * 1024)).toFixed(3)),
      withinLimit: bytes <= MAIN_PACKAGE_LIMIT,
    })),
    total: {
      bytes: totalBytes,
      mb: Number((totalBytes / (1024 * 1024)).toFixed(3)),
      withinLimit: totalBytes <= TOTAL_PACKAGE_LIMIT,
      fileCount: allFiles.length,
    },
    miniprogramNpmBytes: npmBytes,
    lazyCodeLoading: rootAppJson?.lazyCodeLoading || null,
    largeAssets,
    topLargestFiles: fileSizes.slice(0, 15),
    warnings,
  };
}

function findLineNumber(content, index) {
  return content.slice(0, index).split('\n').length;
}

function pushFinding(findings, finding) {
  findings.push(finding);
}

function checkMissingPageFiles(findings, meta) {
  if (!meta.appJson) return;
  const pageEntries = [];
  if (Array.isArray(meta.appJson.pages)) {
    for (const p of meta.appJson.pages) {
      pageEntries.push(p);
    }
  }
  const subPackages = meta.appJson.subPackages || meta.appJson.subpackages || [];
  for (const sp of subPackages) {
    const root = (sp.root || '').replace(/\/+$/, '');
    for (const p of sp.pages || []) {
      pageEntries.push(root ? `${root}/${p}` : p);
    }
  }

  for (const pageRoute of pageEntries) {
    const base = path.join(meta.miniprogramRoot, pageRoute);
    const hasScript = ['.ts', '.js'].some((ext) => fs.existsSync(`${base}${ext}`));
    const hasWxml = fs.existsSync(`${base}.wxml`);
    if (!hasScript || !hasWxml) {
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'APP_MISSING_PAGE_FILES',
        file: path.relative(meta.projectDir, meta.appJsonPath || path.join(meta.miniprogramRoot, 'app.json')),
        line: 1,
        message: `Page "${pageRoute}" is registered in app.json but missing ${!hasScript ? '.ts/.js' : '.wxml'} file(s).`,
        suggestion: `Create the missing files for "${pageRoute}" or remove the stale route from app.json.`,
      });
    }
  }
}

function auditCloudFunctions(findings, meta) {
  if (!meta.cloudfunctionRoot || !fs.existsSync(meta.cloudfunctionRoot)) return;
  const cfFiles = walkFiles(meta.cloudfunctionRoot, { skipDirs: IGNORED_DIRS }).filter((f) => /\.(js|ts|mjs|cjs)$/.test(f));
  for (const filePath of cfFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(meta.projectDir, filePath);
    const match = /\bevent\.(openid|openId)\b/.exec(content);
    if (match && !/getWXContext\s*\(/.test(content)) {
      pushFinding(findings, {
        severity: 'P1',
        ruleId: 'CLOUDBASE_TRUSTED_CLIENT_OPENID',
        file: rel,
        line: findLineNumber(content, match.index),
        message: 'Cloud function reads client-supplied event.openid without calling cloud.getWXContext().',
        suggestion: 'Always derive caller identity via `const { OPENID } = cloud.getWXContext()`.',
      });
    }
  }
}

function handleAuditProject({ projectPath }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const findings = [];

  // Determine source root to scan
  const taroSrcDir = path.join(dir, 'src');
  const codeRoot = meta.stack.startsWith('taro-') && fs.existsSync(taroSrcDir) ? taroSrcDir : meta.miniprogramRoot;
  const skipDirs = new Set([...IGNORED_DIRS]);
  if (meta.stack.startsWith('taro-')) {
    skipDirs.add('dist');
  }
  if (meta.cloudfunctionRootRel && !meta.cloudfunctionRootRel.startsWith('..')) {
    skipDirs.add(path.basename(meta.cloudfunctionRootRel));
  }

  const codeFiles = walkFiles(codeRoot, { skipDirs }).filter((f) => SOURCE_EXTS.has(path.extname(f).toLowerCase()));
  const configFiles = ['project.config.json', 'project.private.config.json', 'app.json']
    .map((rel) => path.join(dir, rel))
    .filter((p) => fs.existsSync(p));
  if (meta.appJsonPath && !configFiles.includes(meta.appJsonPath)) {
    configFiles.push(meta.appJsonPath);
  }
  if (meta.taroConfigPath && !configFiles.includes(meta.taroConfigPath)) {
    configFiles.push(meta.taroConfigPath);
  }

  let usesLocationPrivateApi = false;
  let firstLocationUsage = null;

  for (const filePath of [...codeFiles, ...configFiles]) {
    const content = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(dir, filePath);
    const ext = path.extname(filePath).toLowerCase();

    // 1. SECURITY_APPSECRET
    const secretRegex = /\b(?:app[_-]?secret|wx[_-]?secret)\b\s*[:=]\s*['"`][A-Za-z0-9_\-]{8,}['"`]/gi;
    let m;
    while ((m = secretRegex.exec(content)) !== null) {
      pushFinding(findings, {
        severity: 'P0',
        ruleId: 'SECURITY_APPSECRET',
        file: rel,
        line: findLineNumber(content, m.index),
        message: 'Hardcoded WeChat appSecret or secret key detected in Mini Program project.',
        suggestion: 'Remove the secret from client code immediately, rotate it in MP Admin, and move token exchange to a server or CloudBase function.',
      });
    }

    if (ext === '.json') continue;

    // 2. NETWORK_INSECURE_HTTP
    const httpRegex = /\b(?:wx|Taro)\.(?:request|uploadFile|downloadFile|connectSocket)\s*\([\s\S]{0,240}?(http:\/\/(?!(?:localhost|127\.0\.0\.1)\b)[^\s'"`]+)/g;
    while ((m = httpRegex.exec(content)) !== null) {
      pushFinding(findings, {
        severity: 'P1',
        ruleId: 'NETWORK_INSECURE_HTTP',
        file: rel,
        line: findLineNumber(content, m.index),
        message: `Insecure HTTP URL (${m[1]}) used in Mini Program network API.`,
        suggestion: 'Switch endpoint to https:// (or wss:// for sockets) and configure legal domains in MP Admin.',
      });
    }

    // 3. WXML_MISSING_WX_KEY
    if (ext === '.wxml') {
      const tagRegex = /<([a-zA-Z0-9_-]+)\b([^>]*\bwx:for\b[^>]*)>/g;
      while ((m = tagRegex.exec(content)) !== null) {
        if (!/\bwx:key\s*=/.test(m[2])) {
          pushFinding(findings, {
            severity: 'P1',
            ruleId: 'WXML_MISSING_WX_KEY',
            file: rel,
            line: findLineNumber(content, m.index),
            message: `<${m[1]}> uses wx:for without wx:key.`,
            suggestion: 'Add a unique, stable wx:key (e.g., wx:key="id" or wx:key="*this" for primitives).',
          });
        }
      }
      const oldUserBtn = /open-type\s*=\s*['"]getUserInfo['"]/g;
      while ((m = oldUserBtn.exec(content)) !== null) {
        pushFinding(findings, {
          severity: 'P2',
          ruleId: 'DEPRECATED_USER_API',
          file: rel,
          line: findLineNumber(content, m.index),
          message: 'Deprecated button open-type="getUserInfo" detected in WXML.',
          suggestion: 'Migrate to open-type="chooseAvatar" and <input type="nickname" /> with wx.login.',
        });
      }
    }

    // 4. PERF_SETDATA_IN_LOOP
    const loopSetDataRegex = /(?:for\s*\([^)]*\)|while\s*\([^)]*\)|\.(?:forEach|map)\s*\([^)]*=>)\s*\{[\s\S]{0,400}?\.setData\s*\(/g;
    while ((m = loopSetDataRegex.exec(content)) !== null) {
      pushFinding(findings, {
        severity: 'P1',
        ruleId: 'PERF_SETDATA_IN_LOOP',
        file: rel,
        line: findLineNumber(content, m.index),
        message: 'setData() appears to be called inside a loop or array iteration.',
        suggestion: 'Accumulate changes into a single patch object and call setData() once after the loop.',
      });
    }

    // 5. PERF_SETDATA_ON_SCROLL
    const scrollRegex = /\bonPageScroll\s*(?::\s*function)?\s*\([^)]*\)\s*\{([\s\S]{0,600}?)\}/g;
    while ((m = scrollRegex.exec(content)) !== null) {
      if (/\.setData\s*\(/.test(m[1]) && !/(throttle|debounce|requestAnimationFrame)/i.test(m[1])) {
        pushFinding(findings, {
          severity: 'P1',
          ruleId: 'PERF_SETDATA_ON_SCROLL',
          file: rel,
          line: findLineNumber(content, m.index),
          message: 'Unthrottled setData() inside onPageScroll.',
          suggestion: 'Use IntersectionObserver, WXS, or throttle/gate state transitions so setData only fires when state actually changes.',
        });
      }
    }

    // 6. PRIVACY_MISSING_PRIVATE_INFOS tracking
    const locRegex = /\b(?:wx|Taro)\.(getLocation|chooseLocation|chooseAddress|choosePoi|startLocationUpdate|onLocationChange)\b/g;
    while ((m = locRegex.exec(content)) !== null) {
      usesLocationPrivateApi = true;
      if (!firstLocationUsage) {
        firstLocationUsage = { file: rel, line: findLineNumber(content, m.index), api: m[1] };
      }
    }

    // 7. DEPRECATED_USER_API in JS/TS
    const deprecatedJs = /\b(?:wx|Taro)\.getUserInfo\s*\(/g;
    while ((m = deprecatedJs.exec(content)) !== null) {
      pushFinding(findings, {
        severity: 'P2',
        ruleId: 'DEPRECATED_USER_API',
        file: rel,
        line: findLineNumber(content, m.index),
        message: 'Deprecated wx.getUserInfo / Taro.getUserInfo API usage.',
        suggestion: 'Use wx.login on backend plus chooseAvatar / nickname input components.',
      });
    }
  }

  // Config-level checks
  const taroConfigContent = meta.taroConfigPath ? fs.readFileSync(meta.taroConfigPath, 'utf8') : '';
  const hasRequiredPrivateInfos =
    Array.isArray(meta.appJson?.requiredPrivateInfos) && meta.appJson.requiredPrivateInfos.length > 0 ||
    /requiredPrivateInfos\s*:/.test(taroConfigContent);

  if (usesLocationPrivateApi && !hasRequiredPrivateInfos && firstLocationUsage) {
    pushFinding(findings, {
      severity: 'P1',
      ruleId: 'PRIVACY_MISSING_PRIVATE_INFOS',
      file: firstLocationUsage.file,
      line: firstLocationUsage.line,
      message: `Privacy-sensitive API "${firstLocationUsage.api}" is used without declaring "requiredPrivateInfos" in app.json / app.config.`,
      suggestion: 'Add "requiredPrivateInfos": ["' + firstLocationUsage.api + '"] to app.json (or src/app.config.ts).',
    });
  }

  const hasLazyCodeLoading =
    meta.appJson?.lazyCodeLoading === 'requiredComponents' ||
    /lazyCodeLoading\s*:\s*['"]requiredComponents['"]/.test(taroConfigContent);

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

  const summary = {
    total: findings.length,
    P0: findings.filter((f) => f.severity === 'P0').length,
    P1: findings.filter((f) => f.severity === 'P1').length,
    P2: findings.filter((f) => f.severity === 'P2').length,
  };

  return {
    projectDir: dir,
    stack: meta.stack,
    filesScanned: codeFiles.length + configFiles.length,
    summary,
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

function handleScaffoldItem({ projectPath, kind, name, subpackage, overwrite = false }) {
  const dir = assertExistingDir(projectPath);
  const meta = resolveProjectMetadata(dir);
  const cleanName = sanitizeRelativeName(name);
  const subClean = subpackage ? sanitizeRelativeName(subpackage) : null;
  const leaf = path.posix.basename(cleanName);

  if (kind === 'native-page') {
    const route = subClean ? `${subClean}/pages/${cleanName}/${leaf}` : `pages/${cleanName}/${leaf}`;
    const base = path.join(meta.miniprogramRoot, route);
    const created = writeScaffoldFiles(
      [
        {
          path: `${base}.ts`,
          content: `Page({\n  data: {\n    title: '${leaf}',\n    loading: false,\n  },\n\n  onLoad() {\n    // Initialize page state\n  },\n});\n`,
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
          content: `{\n  "navigationBarTitleText": "${leaf}",\n  "usingComponents": {}\n}\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      createdFiles: created,
      registrationSnippet: subClean
        ? `Add "${`pages/${cleanName}/${leaf}`}" to subPackages[root="${subClean}"].pages in app.json`
        : `Add "${route}" to "pages" in app.json`,
      route,
    };
  }

  if (kind === 'native-component') {
    const baseDir = subClean
      ? path.join(meta.miniprogramRoot, subClean, 'components', cleanName)
      : path.join(meta.miniprogramRoot, 'components', cleanName);
    const base = path.join(baseDir, leaf);
    const created = writeScaffoldFiles(
      [
        {
          path: `${base}.ts`,
          content: `Component({\n  options: {\n    styleIsolation: 'isolated',\n    pureDataPattern: /^_/,\n  },\n\n  properties: {\n    label: {\n      type: String,\n      value: '',\n    },\n  },\n\n  data: {},\n\n  methods: {\n    onTap() {\n      this.triggerEvent('action');\n    },\n  },\n});\n`,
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
          content: `{\n  "component": true,\n  "usingComponents": {}\n}\n`,
        },
      ],
      overwrite
    );
    const usingPath = `/${path.relative(meta.miniprogramRoot, base).replace(/\\/g, '/')}`;
    return {
      kind,
      createdFiles: created,
      registrationSnippet: `Add "${leaf}": "${usingPath}" to "usingComponents" in page/app .json`,
    };
  }

  if (kind === 'taro-react-page') {
    const route = subClean ? `${subClean}/pages/${cleanName}/index` : `pages/${cleanName}/index`;
    const baseDir = path.join(dir, 'src', path.dirname(route));
    const created = writeScaffoldFiles(
      [
        {
          path: path.join(baseDir, 'index.tsx'),
          content: `import { View, Text } from '@tarojs/components';\nimport { useLoad } from '@tarojs/taro';\nimport './index.scss';\n\nexport default function Page() {\n  useLoad(() => {\n    // Initialize page\n  });\n\n  return (\n    <View className='page'>\n      <Text className='page-title'>${leaf}</Text>\n    </View>\n  );\n}\n`,
        },
        {
          path: path.join(baseDir, 'index.config.ts'),
          content: `export default definePageConfig({\n  navigationBarTitleText: '${leaf}',\n});\n`,
        },
        {
          path: path.join(baseDir, 'index.scss'),
          content: `.page {\n  min-height: 100vh;\n  padding: 32rpx;\n}\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      createdFiles: created,
      registrationSnippet: `Add '${route}' to src/app.config.ts`,
      route,
    };
  }

  if (kind === 'taro-vue-page') {
    const route = subClean ? `${subClean}/pages/${cleanName}/index` : `pages/${cleanName}/index`;
    const baseDir = path.join(dir, 'src', path.dirname(route));
    const created = writeScaffoldFiles(
      [
        {
          path: path.join(baseDir, 'index.vue'),
          content: `<template>\n  <view class="page">\n    <text class="page-title">${leaf}</text>\n  </view>\n</template>\n\n<script setup lang="ts">\nimport { useLoad } from '@tarojs/taro';\n\nuseLoad(() => {\n  // Initialize page\n});\n</script>\n\n<style lang="scss">\n.page {\n  min-height: 100vh;\n  padding: 32rpx;\n}\n</style>\n`,
        },
        {
          path: path.join(baseDir, 'index.config.ts'),
          content: `export default definePageConfig({\n  navigationBarTitleText: '${leaf}',\n});\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      createdFiles: created,
      registrationSnippet: `Add '${route}' to src/app.config.ts`,
      route,
    };
  }

  if (kind === 'cloud-function') {
    const cfRoot = meta.cloudfunctionRoot || path.join(dir, 'cloudfunctions');
    const fnDir = path.join(cfRoot, cleanName);
    const created = writeScaffoldFiles(
      [
        {
          path: path.join(fnDir, 'index.js'),
          content: `const cloud = require('wx-server-sdk');\n\ncloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });\nconst db = cloud.database();\n\nexports.main = async (event) => {\n  const { OPENID, APPID } = cloud.getWXContext();\n  return {\n    ok: true,\n    openid: OPENID,\n    appid: APPID,\n    event,\n  };\n};\n`,
        },
        {
          path: path.join(fnDir, 'package.json'),
          content: `{\n  "name": "${leaf}",\n  "version": "1.0.0",\n  "main": "index.js",\n  "dependencies": {\n    "wx-server-sdk": "~2.6.3"\n  }\n}\n`,
        },
        {
          path: path.join(fnDir, 'config.json'),
          content: `{\n  "permissions": {\n    "openapi": []\n  }\n}\n`,
        },
      ],
      overwrite
    );
    return {
      kind,
      createdFiles: created,
      registrationSnippet: `Deploy "${cleanName}" via WeChat DevTools (cloud-side dependency install recommended).`,
    };
  }

  throw new Error(`Unsupported scaffold kind "${kind}".`);
}

function buildDevToolsArgs(action, opts = {}) {
  const requireProj = () => assertExistingDir(opts.projectPath, 'projectPath');
  switch (action) {
    case 'islogin':
      return ['islogin'];
    case 'open':
      return ['open', '--project', requireProj()];
    case 'build-npm':
      return ['build-npm', '--project', requireProj()];
    case 'preview': {
      const args = ['preview', '--project', requireProj()];
      if (opts.qrOutputPath) {
        args.push('--qr-format', 'image', '--qr-output', path.resolve(opts.qrOutputPath));
      }
      return args;
    }
    case 'auto-preview':
      return ['auto-preview', '--project', requireProj()];
    case 'upload':
      return [
        'upload',
        '--project',
        requireProj(),
        '--version',
        opts.version || '1.0.0',
        ...(opts.desc ? ['--desc', opts.desc] : []),
      ];
    case 'auto':
      return ['auto', '--project', requireProj(), '--auto-port', String(opts.autoPort || 9420)];
    default:
      throw new Error(`Unsupported DevTools CLI action "${action}".`);
  }
}

async function handleDevToolsCli(argsInput) {
  const { action = 'status', dryRun = false } = argsInput || {};
  const cliPath = findDevToolsCli();

  if (action === 'status') {
    return {
      ok: Boolean(cliPath),
      action: 'status',
      cliFound: Boolean(cliPath),
      cliPath,
      platform: process.platform,
      hint: cliPath
        ? 'WeChat DevTools CLI found. Ensure Service Port is enabled in DevTools -> Settings -> Security.'
        : 'WeChat DevTools CLI not found. Set WECHAT_DEVTOOLS_CLI or install WeChat DevTools.',
    };
  }

  const cliArgs = buildDevToolsArgs(action, argsInput);
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      action,
      cliFound: Boolean(cliPath),
      cliPath,
      args: cliArgs,
    };
  }

  if (!cliPath) {
    return {
      ok: false,
      action,
      cliFound: false,
      cliPath: null,
      args: cliArgs,
      error: 'WeChat DevTools CLI not found.',
    };
  }

  try {
    const { stdout, stderr } = await execFileAsync(cliPath, cliArgs, {
      encoding: 'utf8',
      timeout: 60000,
    });
    return {
      ok: true,
      action,
      cliFound: true,
      cliPath,
      args: cliArgs,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    };
  } catch (err) {
    const combined = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
    let hint = 'Verify project.config.json and DevTools login state.';
    if (/服务端口|service port|ECONNREFUSED/i.test(combined)) {
      hint = 'Enable Service Port in WeChat DevTools: Settings -> Security Settings -> Service Port.';
    } else if (/login|登录/i.test(combined)) {
      hint = 'DevTools is not logged in. Sign in inside WeChat DevTools or run `cli login`.';
    }
    return {
      ok: false,
      action,
      cliFound: true,
      cliPath,
      args: cliArgs,
      error: err.message,
      stdout: err.stdout ? String(err.stdout).trim() : '',
      stderr: err.stderr ? String(err.stderr).trim() : '',
      hint,
    };
  }
}

function probePort(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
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
    socket.connect(port, host);
  });
}

async function handleAutomatorProbe({ projectPath, port = 9420, generateTemplate = false, outputPath }) {
  const dir = assertExistingDir(projectPath);
  const cliPath = findDevToolsCli();
  const localAutomatorPkg = path.join(dir, 'node_modules', 'miniprogram-automator', 'package.json');
  const localInstalled = fs.existsSync(localAutomatorPkg);

  let globalInstalled = false;
  try {
    const { stdout } = await execFileAsync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 5000 });
    const globalRoot = stdout.trim();
    if (globalRoot && fs.existsSync(path.join(globalRoot, 'miniprogram-automator', 'package.json'))) {
      globalInstalled = true;
    }
  } catch {
    // ignore npm root failure
  }

  const portListening = await probePort(port);
  const template = `import automator from 'miniprogram-automator';
import assert from 'node:assert/strict';

const projectPath = ${JSON.stringify(dir)};
const cliPath = ${JSON.stringify(cliPath || '/Applications/wechatwebdevtools.app/Contents/MacOS/cli')};

let miniProgram;
try {
  miniProgram = ${portListening
    ? `await automator.connect({ wsEndpoint: 'ws://127.0.0.1:${port}' });`
    : `await automator.launch({ cliPath, projectPath, timeout: 60000 });`}
  const page = await miniProgram.currentPage();
  assert.ok(page, 'Expected active page');
  await page.waitFor(300);
  await miniProgram.screenshot({ path: '/tmp/miniprogram-e2e.png' });
  console.log('E2E smoke passed on:', page.path);
} finally {
  if (miniProgram) await miniProgram.close();
}
`;

  let wroteTemplatePath = null;
  if (outputPath) {
    const resolvedOut = path.resolve(dir, outputPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, template, 'utf8');
    wroteTemplatePath = resolvedOut;
  }

  return {
    projectDir: dir,
    devtoolsCliFound: Boolean(cliPath),
    devtoolsCliPath: cliPath,
    automatorInstalled: localInstalled || globalInstalled,
    localAutomatorInstalled: localInstalled,
    globalAutomatorInstalled: globalInstalled,
    automationPort: port,
    portListening,
    recommendedMode: portListening ? `automator.connect({ wsEndpoint: 'ws://127.0.0.1:${port}' })` : 'automator.launch({ cliPath, projectPath })',
    wroteTemplatePath,
    ...(generateTemplate ? { template } : {}),
  };
}

const TOOLS = [
  {
    name: 'wx_detect_project',
    description: 'Detect WeChat Mini Program stack (Native, Taro React/Vue, CloudBase), configs, pages, subpackages, and local DevTools CLI.',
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
    description: 'Analyze Mini Program Main Package vs Subpackage byte sizes against 2 MB / 20 MB limits and flag oversized local assets.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        targetDir: { type: 'string', description: 'Optional relative build directory (e.g., "dist" for Taro).' },
      },
      required: ['projectPath'],
    },
    handler: handleAnalyzeBundle,
  },
  {
    name: 'wx_audit_project',
    description: 'Statically audit Mini Program code and config for secrets, insecure HTTP, missing wx:key, setData anti-patterns, privacy scopes, and missing pages.',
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
    description: 'Scaffold a Native page/component, Taro React/Vue page, or CloudBase cloud function without overwriting existing files by default.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        kind: {
          type: 'string',
          enum: ['native-page', 'native-component', 'taro-react-page', 'taro-vue-page', 'cloud-function'],
          description: 'Item template type to generate.',
        },
        name: { type: 'string', description: 'Relative item name (e.g., "order-detail" or "orders/detail").' },
        subpackage: { type: 'string', description: 'Optional subpackage root (e.g., "packages/trade").' },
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
          enum: ['status', 'islogin', 'open', 'build-npm', 'preview', 'auto-preview', 'upload', 'auto'],
          description: 'CLI action to run.',
        },
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        version: { type: 'string', description: 'Version tag for upload action.' },
        desc: { type: 'string', description: 'Release description for upload action.' },
        qrOutputPath: { type: 'string', description: 'Optional image path for preview QR output.' },
        autoPort: { type: 'number', description: 'Port for auto action (default 9420).' },
        dryRun: { type: 'boolean', description: 'Return resolved CLI path and arguments without executing.' },
      },
      required: ['action'],
    },
    handler: handleDevToolsCli,
  },
  {
    name: 'wx_automator_probe',
    description: 'Check miniprogram-automator installation, DevTools CLI, and automation port readiness, and optionally emit an E2E smoke script.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Absolute path to the Mini Program project root.' },
        port: { type: 'number', description: 'Automation WebSocket port to probe (default 9420).' },
        generateTemplate: { type: 'boolean', description: 'Include a ready-to-run E2E smoke test script in the output.' },
        outputPath: { type: 'string', description: 'Optional relative path inside projectPath to write the generated E2E script.' },
      },
      required: ['projectPath'],
    },
    handler: handleAutomatorProbe,
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

function sendMessage(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  sendMessage({
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && msg.id !== undefined) {
      sendError(msg.id, -32600, 'Invalid JSON-RPC 2.0 request.');
    }
    return;
  }

  const { id, method, params } = msg;

  // Notifications have no id and expect no response.
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      const requestedVersion = params?.protocolVersion;
      sendResult(id, {
        protocolVersion: typeof requestedVersion === 'string' && requestedVersion ? requestedVersion : SUPPORTED_PROTOCOL_VERSION,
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
      try {
        const result = await tool.handler(params?.arguments || {});
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        });
      } catch (toolErr) {
        sendResult(id, {
          isError: true,
          content: [{ type: 'text', text: toolErr.message || String(toolErr) }],
        });
      }
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err.message || 'Internal server error');
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err.message}`);
    return;
  }
  void handleRequest(parsed);
});

process.on('uncaughtException', (err) => {
  process.stderr.write(`[wechat-miniprogram-tools] Uncaught exception: ${err.stack || err.message}\n`);
});

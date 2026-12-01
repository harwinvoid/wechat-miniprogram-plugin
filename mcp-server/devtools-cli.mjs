/**
 * Shared zero-dependency WeChat DevTools CLI & path-safety helper.
 * Used by both mcp-server/server.mjs and skills/wechat-devtools-cli/scripts/wx-cli.mjs.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_TIMEOUT_MS = 60000;
export const MAX_TIMEOUT_MS = 600000;
export const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024; // 10 MB

export const SUPPORTED_DEVTOOLS_ACTIONS = [
  'status',
  'islogin',
  'open',
  'build-npm',
  'preview',
  'auto-preview',
  'upload',
  'auto',
];

const WIN_BATCH_UNSAFE_RE = /[&|<>^%!"\r\n\0]/;
const ANSI_ESCAPE_RE = /\x1B\[[0-9;]*[a-zA-Z]/g;

export function isExistingFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function assertExistingDir(dirPath, label = 'projectPath') {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new Error(`${label} is required and must be a string.`);
  }
  if (dirPath.includes('\0')) {
    throw new Error(`${label} contains invalid null byte.`);
  }
  const resolved = path.resolve(dirPath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`${label} does not exist or is not accessible: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`${label} is not a directory: ${resolved}`);
  }
  return resolved;
}

/**
 * Resolve `inputPath` relative to `baseDir` and enforce strict containment inside `baseDir`,
 * including canonicalizing existing ancestors and rejecting symlink escapes.
 */
export function assertPathWithinDir(baseDir, inputPath, label = 'path', { allowRoot = false } = {}) {
  if (!inputPath || typeof inputPath !== 'string') {
    throw new Error(`${label} is required and must be a string.`);
  }
  if (inputPath.includes('\0')) {
    throw new Error(`${label} contains invalid null byte.`);
  }
  const realBase = fs.realpathSync(baseDir);
  const rawResolved = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(realBase, inputPath);

  // Canonicalize the nearest existing ancestor (handles macOS /var -> /private/var and symlink escapes)
  let ancestor = rawResolved;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }

  let canonicalTarget = rawResolved;
  if (fs.existsSync(ancestor)) {
    const realAncestor = fs.realpathSync(ancestor);
    const tail = path.relative(ancestor, rawResolved);
    canonicalTarget = tail ? path.join(realAncestor, tail) : realAncestor;
  }

  // Also check if target itself is a dangling symlink pointing outside realBase
  try {
    const lstat = fs.lstatSync(rawResolved);
    if (lstat.isSymbolicLink()) {
      const linkDest = fs.readlinkSync(rawResolved);
      const resolvedLink = path.resolve(path.dirname(canonicalTarget), linkDest);
      const linkRel = path.relative(realBase, resolvedLink);
      if (linkRel.startsWith('..') || path.isAbsolute(linkRel)) {
        throw new Error(`${label} symlink points outside project directory: ${inputPath}`);
      }
    }
  } catch (err) {
    if (err && err.message && err.message.includes('symlink points outside')) {
      throw err;
    }
    // ENOENT is expected when creating a new file
  }

  const rel = path.relative(realBase, canonicalTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${label} must stay inside project directory (${realBase}): ${inputPath}`);
  }
  if (!allowRoot && rel === '') {
    throw new Error(`${label} must point to a file path inside project directory, not the project root itself.`);
  }
  return canonicalTarget;
}

export function validatePort(port, label = 'port', defaultPort = 9420) {
  if (port === undefined || port === null || port === '') {
    return defaultPort;
  }
  const num = typeof port === 'number' ? port : Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid ${label} "${port}". Must be an integer between 1 and 65535.`);
  }
  return num;
}

export function validateTimeoutMs(timeoutMs, defaultMs = DEFAULT_TIMEOUT_MS) {
  if (timeoutMs === undefined || timeoutMs === null || timeoutMs === '') {
    return defaultMs;
  }
  const num = typeof timeoutMs === 'number' ? timeoutMs : Number(timeoutMs);
  if (!Number.isFinite(num) || num < 1000 || num > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeoutMs "${timeoutMs}". Must be between 1000 and ${MAX_TIMEOUT_MS}.`);
  }
  return Math.floor(num);
}

export function getDevToolsCliCandidates({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  const candidates = [];
  if (env.WECHAT_DEVTOOLS_CLI) {
    candidates.push(env.WECHAT_DEVTOOLS_CLI);
  }

  const macCandidates = [
    '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
    path.join(homedir, 'Applications', 'wechatwebdevtools.app', 'Contents', 'MacOS', 'cli'),
  ];

  const winBases = Array.from(
    new Set(
      [
        env['ProgramFiles(x86)'],
        env.ProgramFiles,
        'C:\\Program Files (x86)',
        'C:\\Program Files',
      ].filter(Boolean)
    )
  );
  const winCandidates = winBases.map((base) => path.win32.join(base, 'Tencent', '微信web开发者工具', 'cli.bat'));
  if (env.LOCALAPPDATA) {
    winCandidates.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'Tencent', '微信web开发者工具', 'cli.bat'));
    winCandidates.push(path.win32.join(env.LOCALAPPDATA, 'Tencent', '微信web开发者工具', 'cli.bat'));
  }

  if (platform === 'win32') {
    candidates.push(...winCandidates, ...macCandidates);
  } else {
    candidates.push(...macCandidates, ...winCandidates);
  }

  return Array.from(new Set(candidates.filter(Boolean)));
}

export function getDefaultDevToolsCliPath(platform = process.platform) {
  return platform === 'win32'
    ? 'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat'
    : '/Applications/wechatwebdevtools.app/Contents/MacOS/cli';
}

export function findDevToolsCli(options = {}) {
  for (const candidate of getDevToolsCliCandidates(options)) {
    if (isExistingFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Quote a single argument safely for Windows cmd.exe /d /s /c execution of .bat/.cmd scripts.
 * Rejects cmd.exe metacharacters that cannot be safely neutralized across batch `%*` re-expansion
 * (CVE-2024-27980 defense-in-depth).
 */
export function quoteWinBatchArg(arg, label = 'argument') {
  const str = String(arg);
  if (WIN_BATCH_UNSAFE_RE.test(str)) {
    throw new Error(
      `Unsafe character in Windows batch ${label}: characters & | < > ^ % ! " and newlines are not permitted when invoking .bat/.cmd scripts.`
    );
  }
  if (str === '' || /[\s();,=]/.test(str)) {
    return `"${str}"`;
  }
  return str;
}

/**
 * Build a cross-platform execFile invocation spec.
 * On Windows, .bat/.cmd targets must run through ComSpec (`/d /s /c`) because Node >= 18.20.2 / 20.12.2 / 22+
 * rejects direct spawn/execFile of batch files with EINVAL (CVE-2024-27980).
 */
export function buildExecSpec(command, args = [], { platform = process.platform, env = process.env } = {}) {
  if (!command || typeof command !== 'string') {
    throw new Error('Executable command is required.');
  }
  if (platform === 'win32' && /\.(bat|cmd)$/i.test(command)) {
    if (WIN_BATCH_UNSAFE_RE.test(command)) {
      throw new Error('Unsafe character in Windows batch executable path.');
    }
    const quotedCmd = `"${command}"`;
    const quotedArgs = args.map((a, idx) => quoteWinBatchArg(a, `arg[${idx}]`));
    const commandLine = [quotedCmd, ...quotedArgs].join(' ');
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    return {
      file: comspec,
      args: ['/d', '/s', '/c', `"${commandLine}"`],
      options: { windowsVerbatimArguments: true },
      viaComSpec: true,
    };
  }
  return {
    file: command,
    args: args.map((a) => String(a)),
    options: {},
    viaComSpec: false,
  };
}

export async function execCommandSafe(command, args = [], opts = {}) {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBuffer = DEFAULT_MAX_BUFFER,
    platform = process.platform,
    env = process.env,
    cwd,
  } = opts;
  const spec = buildExecSpec(command, args, { platform, env });
  const result = await execFileAsync(spec.file, spec.args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer,
    ...(cwd ? { cwd } : {}),
    ...spec.options,
  });
  return { stdout: result.stdout, stderr: result.stderr, spec };
}

export function buildCliArgs(action, opts = {}) {
  const rawProject = opts.projectPath ?? opts.project;
  const requireProject = () => assertExistingDir(rawProject, 'projectPath');
  const rawQrOutput = opts.qrOutputPath ?? opts.qrOutput;
  const rawInfoOutput = opts.infoOutputPath ?? opts.infoOutput;

  switch (action) {
    case 'islogin':
      return ['islogin'];
    case 'open':
      return ['open', '--project', requireProject()];
    case 'build-npm':
      return ['build-npm', '--project', requireProject()];
    case 'preview': {
      const projDir = requireProject();
      const args = ['preview', '--project', projDir];
      if (rawQrOutput) {
        const resolvedQr = assertPathWithinDir(projDir, rawQrOutput, 'qrOutputPath', { allowRoot: false });
        args.push('--qr-format', 'image', '--qr-output', resolvedQr);
      }
      if (rawInfoOutput) {
        const resolvedInfo = assertPathWithinDir(projDir, rawInfoOutput, 'infoOutputPath', { allowRoot: false });
        args.push('--info-output', resolvedInfo);
      }
      return args;
    }
    case 'auto-preview': {
      const projDir = requireProject();
      const args = ['auto-preview', '--project', projDir];
      if (rawInfoOutput) {
        const resolvedInfo = assertPathWithinDir(projDir, rawInfoOutput, 'infoOutputPath', { allowRoot: false });
        args.push('--info-output', resolvedInfo);
      }
      return args;
    }
    case 'upload': {
      const projDir = requireProject();
      const version = opts.version === undefined || opts.version === null || opts.version === '' ? '1.0.0' : String(opts.version);
      if (version.startsWith('-') || /[\r\n\0]/.test(version)) {
        throw new Error(`Invalid version "${version}". Version must not start with "-" or contain control characters.`);
      }
      const args = ['upload', '--project', projDir, '--version', version];
      if (opts.desc !== undefined && opts.desc !== null && String(opts.desc) !== '') {
        const desc = String(opts.desc);
        if (/[\r\n\0]/.test(desc)) {
          throw new Error('Invalid desc: must not contain newlines or null bytes.');
        }
        args.push('--desc', desc);
      }
      if (rawInfoOutput) {
        const resolvedInfo = assertPathWithinDir(projDir, rawInfoOutput, 'infoOutputPath', { allowRoot: false });
        args.push('--info-output', resolvedInfo);
      }
      return args;
    }
    case 'auto': {
      const projDir = requireProject();
      const port = validatePort(opts.autoPort, 'autoPort', 9420);
      return ['auto', '--project', projDir, '--auto-port', String(port)];
    }
    default:
      throw new Error(
        `Unsupported DevTools CLI action "${action}". Supported: ${SUPPORTED_DEVTOOLS_ACTIONS.join(', ')}`
      );
  }
}

export function parseIsLoginOutput(stdout) {
  if (!stdout || typeof stdout !== 'string') return null;
  const clean = stdout.replace(ANSI_ESCAPE_RE, '').trim();
  if (!clean) return null;
  try {
    const parsed = JSON.parse(clean);
    if (parsed && typeof parsed.login === 'boolean') return parsed.login;
  } catch {
    // Fallback: extract embedded JSON line like {"login":true}
    const match = /\{\s*"login"\s*:\s*(true|false)\s*\}/i.exec(clean);
    if (match) return match[1].toLowerCase() === 'true';
  }
  return null;
}

export async function runDevToolsAction(action = 'status', opts = {}) {
  const cliPath = findDevToolsCli();
  const timeoutMs = validateTimeoutMs(opts.timeoutMs, DEFAULT_TIMEOUT_MS);

  if (action === 'status') {
    return {
      ok: Boolean(cliPath),
      action: 'status',
      cliFound: Boolean(cliPath),
      cliPath,
      platform: process.platform,
      hint: cliPath
        ? 'WeChat DevTools CLI detected. Ensure Service Port is enabled in DevTools -> Settings -> Security.'
        : 'WeChat DevTools CLI not found. Install WeChat DevTools or set WECHAT_DEVTOOLS_CLI.',
    };
  }

  const cliArgs = buildCliArgs(action, opts);

  if (opts.dryRun) {
    const execSpec = cliPath ? buildExecSpec(cliPath, cliArgs) : null;
    return {
      ok: true,
      dryRun: true,
      action,
      cliFound: Boolean(cliPath),
      cliPath,
      args: cliArgs,
      timeoutMs,
      ...(execSpec ? { viaComSpec: execSpec.viaComSpec } : {}),
    };
  }

  if (!cliPath) {
    return {
      ok: false,
      action,
      cliFound: false,
      cliPath: null,
      args: cliArgs,
      exitCode: 127,
      error: 'WeChat DevTools CLI not found. Install WeChat DevTools or set WECHAT_DEVTOOLS_CLI.',
    };
  }

  try {
    const { stdout, stderr } = await execCommandSafe(cliPath, cliArgs, {
      timeoutMs,
      maxBuffer: DEFAULT_MAX_BUFFER,
    });
    const trimmedOut = stdout.trim();
    const trimmedErr = stderr.trim();
    const loggedIn = action === 'islogin' ? parseIsLoginOutput(trimmedOut) : undefined;
    return {
      ok: true,
      action,
      cliFound: true,
      cliPath,
      args: cliArgs,
      exitCode: 0,
      stdout: trimmedOut,
      stderr: trimmedErr,
      ...(loggedIn !== undefined ? { loggedIn } : {}),
    };
  } catch (err) {
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const combined = `${stdout}\n${stderr}\n${err.message || ''}`;
    const timedOut = Boolean(err.killed || err.code === 'ETIMEDOUT' || /timed out/i.test(err.message || ''));

    let hint = 'Verify project.config.json and DevTools login state.';
    if (timedOut) {
      hint = `DevTools CLI timed out after ${timeoutMs} ms. Cold starts, large npm builds/uploads, or \`auto\` may require a higher timeoutMs or checking for a DevTools modal dialog.`;
    } else if (/服务端口|service port|ECONNREFUSED/i.test(combined)) {
      hint = 'Enable Service Port in WeChat DevTools: Settings -> Security Settings -> Service Port.';
    } else if (/login|登录|needLogin/i.test(combined)) {
      hint = 'WeChat DevTools is not logged in. Sign in inside WeChat DevTools or run `cli login`.';
    }

    const exitCode = typeof err.code === 'number' ? err.code : typeof err.status === 'number' ? err.status : 1;
    return {
      ok: false,
      action,
      cliFound: true,
      cliPath,
      args: cliArgs,
      exitCode,
      timedOut,
      stdout,
      stderr,
      error: err.message || String(err),
      hint,
    };
  }
}

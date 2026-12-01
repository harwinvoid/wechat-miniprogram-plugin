#!/usr/bin/env node
/**
 * Zero-dependency WeChat DevTools CLI wrapper.
 * Resolves the local CLI binary and executes subcommands via execFileSync (argv arrays).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CANDIDATE_PATHS = [
  process.env.WECHAT_DEVTOOLS_CLI,
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
  'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat',
  'C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat',
].filter(Boolean);

export function findDevToolsCli() {
  for (const candidate of CANDIDATE_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function buildCliArgs(action, opts = {}) {
  const projectPath = opts.project ? path.resolve(opts.project) : undefined;
  const requireProject = () => {
    if (!projectPath) {
      throw new Error(`--project is required for action "${action}"`);
    }
    return projectPath;
  };

  switch (action) {
    case 'islogin':
      return ['islogin'];
    case 'open':
      return ['open', '--project', requireProject()];
    case 'build-npm':
      return ['build-npm', '--project', requireProject()];
    case 'preview': {
      const args = ['preview', '--project', requireProject()];
      if (opts.qrOutput) {
        args.push('--qr-format', 'image', '--qr-output', path.resolve(opts.qrOutput));
      }
      if (opts.infoOutput) {
        args.push('--info-output', path.resolve(opts.infoOutput));
      }
      return args;
    }
    case 'auto-preview': {
      const args = ['auto-preview', '--project', requireProject()];
      if (opts.infoOutput) {
        args.push('--info-output', path.resolve(opts.infoOutput));
      }
      return args;
    }
    case 'upload': {
      const args = ['upload', '--project', requireProject()];
      args.push('--version', opts.version || '1.0.0');
      if (opts.desc) {
        args.push('--desc', opts.desc);
      }
      return args;
    }
    case 'auto': {
      const args = ['auto', '--project', requireProject()];
      args.push('--auto-port', String(opts.autoPort || 9420));
      return args;
    }
    default:
      throw new Error(
        `Unsupported action "${action}". Supported: status, islogin, open, build-npm, preview, auto-preview, upload, auto`
      );
  }
}

export function runDevToolsAction(action, opts = {}) {
  const cliPath = findDevToolsCli();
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

  const args = buildCliArgs(action, opts);
  if (opts.dryRun) {
    return {
      ok: true,
      dryRun: true,
      action,
      cliFound: Boolean(cliPath),
      cliPath,
      args,
    };
  }

  if (!cliPath) {
    return {
      ok: false,
      action,
      cliFound: false,
      cliPath: null,
      args,
      error: 'WeChat DevTools CLI not found. Install WeChat DevTools or set WECHAT_DEVTOOLS_CLI.',
    };
  }

  try {
    const stdout = execFileSync(cliPath, args, {
      encoding: 'utf8',
      timeout: opts.timeoutMs || 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return {
      ok: true,
      action,
      cliFound: true,
      cliPath,
      args,
      stdout: stdout.trim(),
    };
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const combined = `${stdout}\n${stderr}\n${err.message || ''}`;
    let hint = 'Check project.config.json and DevTools login state.';
    if (/服务端口|service port|ECONNREFUSED/i.test(combined)) {
      hint = 'Enable Service Port in WeChat DevTools: Settings -> Security Settings -> Service Port.';
    } else if (/login|登录/i.test(combined)) {
      hint = 'WeChat DevTools is not logged in. Sign in inside DevTools or run `cli login`.';
    }
    return {
      ok: false,
      action,
      cliFound: true,
      cliPath,
      args,
      exitCode: err.status ?? 1,
      stdout,
      stderr,
      error: err.message,
      hint,
    };
  }
}

function parseArgv(argv) {
  const [action = 'status', ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--json') opts.json = true;
    else if (token === '--dry-run') opts.dryRun = true;
    else if (token === '--project') opts.project = rest[++i];
    else if (token === '--version') opts.version = rest[++i];
    else if (token === '--desc') opts.desc = rest[++i];
    else if (token === '--qr-output') opts.qrOutput = rest[++i];
    else if (token === '--info-output') opts.infoOutput = rest[++i];
    else if (token === '--auto-port') opts.autoPort = Number(rest[++i]);
    else if (token === '--help' || token === '-h') opts.help = true;
  }
  return { action, opts };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { action, opts } = parseArgv(process.argv.slice(2));
  if (opts.help || action === 'help') {
    console.log(
      'Usage: node wx-cli.mjs <status|islogin|open|build-npm|preview|auto-preview|upload|auto> [--project <dir>] [--version <v>] [--desc <text>] [--qr-output <file>] [--auto-port <port>] [--dry-run] [--json]'
    );
    process.exit(0);
  }
  const result = runDevToolsAction(action, opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.ok ? `[OK] ${action}: ${result.stdout || result.hint || 'done'}` : `[ERR] ${action}: ${result.error}`);
    if (result.hint && !result.ok) console.error(`Hint: ${result.hint}`);
  }
  process.exit(result.ok ? 0 : 1);
}

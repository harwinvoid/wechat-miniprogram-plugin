#!/usr/bin/env node
/**
 * Zero-dependency WeChat DevTools CLI wrapper.
 * Thin CLI entrypoint backed by mcp-server/devtools-cli.mjs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_DEVTOOLS_ACTIONS,
  buildCliArgs,
  buildExecSpec,
  findDevToolsCli,
  runDevToolsAction,
  validatePort,
  validateTimeoutMs,
} from '../../../mcp-server/devtools-cli.mjs';

export {
  SUPPORTED_DEVTOOLS_ACTIONS,
  buildCliArgs,
  buildExecSpec,
  findDevToolsCli,
  runDevToolsAction,
};

const USAGE =
  'Usage: node wx-cli.mjs <status|islogin|open|build-npm|preview|auto-preview|upload|auto> [--project <dir>] [--version <v>] [--desc <text>] [--qr-output <file>] [--info-output <file>] [--auto-port <port>] [--timeout <ms>] [--dry-run] [--json]';

const VALUE_FLAGS = new Set([
  '--project',
  '--version',
  '--desc',
  '--qr-output',
  '--info-output',
  '--auto-port',
  '--timeout',
]);

function parseArgv(argv) {
  const opts = {};
  if (argv.length === 0) {
    return { action: 'status', opts };
  }
  if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    opts.help = true;
    return { action: 'help', opts };
  }

  const [action, ...rest] = argv;
  if (action.startsWith('-')) {
    throw new Error(`Expected an action before option "${action}". ${USAGE}`);
  }

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--json') {
      opts.json = true;
    } else if (token === '--dry-run') {
      opts.dryRun = true;
    } else if (token === '--help' || token === '-h') {
      opts.help = true;
    } else if (VALUE_FLAGS.has(token)) {
      if (i + 1 >= rest.length) {
        throw new Error(`Missing value for option "${token}".`);
      }
      const value = rest[++i];
      if (token === '--project') opts.projectPath = value;
      else if (token === '--version') opts.version = value;
      else if (token === '--desc') opts.desc = value;
      else if (token === '--qr-output') opts.qrOutputPath = value;
      else if (token === '--info-output') opts.infoOutputPath = value;
      else if (token === '--auto-port') opts.autoPort = validatePort(value, '--auto-port');
      else if (token === '--timeout') opts.timeoutMs = validateTimeoutMs(value);
    } else {
      throw new Error(`Unknown argument "${token}". ${USAGE}`);
    }
  }

  return { action, opts };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isExecutedDirectly()) {
  process.stderr.on('error', () => {});
  process.stdout.on('error', (err) => {
    if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED')) {
      process.exit(0);
    }
    process.exit(1);
  });

  const rawArgv = process.argv.slice(2);
  const wantsJson = rawArgv.includes('--json');

  try {
    const { action, opts } = parseArgv(rawArgv);
    if (opts.help || action === 'help') {
      console.log(USAGE);
      process.exit(0);
    }

    const result = await runDevToolsAction(action, opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      const detail =
        result.loggedIn !== undefined
          ? `loggedIn=${result.loggedIn}${result.stdout ? ` (${result.stdout})` : ''}`
          : result.stdout || result.hint || 'done';
      console.log(`[OK] ${action}: ${detail}`);
    } else {
      console.log(`[ERR] ${action}: ${result.error}`);
      if (result.hint) console.error(`Hint: ${result.hint}`);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const actionGuess = rawArgv[0] && !rawArgv[0].startsWith('-') ? rawArgv[0] : null;
    if (wantsJson) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            action: actionGuess,
            error: message,
          },
          null,
          2
        )
      );
    } else {
      console.error(`[ERR] ${actionGuess || 'cli'}: ${message}`);
    }
    process.exit(1);
  }
}

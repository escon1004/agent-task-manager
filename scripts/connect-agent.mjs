#!/usr/bin/env node
// Registers the Agent Task Manager MCP for every session on this machine:
//   - OpenCode: adds mcp["agent-task"] to the global config (~/.config/opencode/opencode.json)
//   - Claude Code: `claude mcp add --scope user`
// Usage: node scripts/connect-agent.mjs <agent key mak_...> [--url https://task.bluestar.games/mcp] [--opencode-config <path>] [--no-claude]
// The key is written only to those two local configs; it is never printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const key = args.find((a) => a.startsWith('mak_'));
const url = opt('--url') ?? 'https://task.bluestar.games/mcp';
if (!key) { console.error('usage: node scripts/connect-agent.mjs mak_... [--url URL] [--opencode-config PATH] [--no-claude]'); process.exit(1); }

// ---- OpenCode (global)
const file = opt('--opencode-config') ?? path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
try {
  let cfg = {};
  if (fs.existsSync(file)) {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8')); // throws on comments: then nothing is touched
    fs.copyFileSync(file, file + '.bak');
  } else fs.mkdirSync(path.dirname(file), { recursive: true });
  cfg.mcp = { ...(cfg.mcp ?? {}), 'agent-task': { type: 'remote', url, headers: { Authorization: `Bearer ${key}` } } };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`OpenCode: agent-task -> ${url}  (${file}, backup .bak)`);
} catch (e) {
  console.error(`OpenCode: not changed (${file}): ${e.message}`);
}

// ---- Claude Code (user scope = every project)
if (!args.includes('--no-claude')) {
  const run = (a) => spawnSync('claude', a, { stdio: 'pipe', shell: process.platform === 'win32' });
  run(['mcp', 'remove', '--scope', 'user', 'agent-task']); // replace an older entry; fine if there is none
  const r = run(['mcp', 'add', '--scope', 'user', '--transport', 'http', 'agent-task', url, '--header', `"Authorization: Bearer ${key}"`]);
  console.log(r.status === 0 ? `Claude Code: agent-task -> ${url}  (user scope)` : `Claude Code: not added (${(r.stderr || r.error || '').toString().trim().split('\n')[0] || 'claude CLI not found'})`);
}
console.log('Restart open sessions to pick it up.');

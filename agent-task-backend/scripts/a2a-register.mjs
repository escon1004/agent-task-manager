// Registers A2A agents in a project and saves their keys to .data/a2a-keys.json (gitignored). Keys are never printed.
//   node scripts/a2a-register.mjs [--project <name or id>] claude:manager:Claude mistral:member:"Mistral 5 Nano"
// Login: A2A_ADMIN_EMAIL (default haneul@example.com) / A2A_ADMIN_PASSWORD (default: the public demo password).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const api = (process.env.BACKEND_URL ?? 'http://localhost:4000/api/v1').replace(/\/$/, '');
const args = process.argv.slice(2);
const pi = args.indexOf('--project');
const projectArg = pi >= 0 ? args.splice(pi, 2)[1] : null;
const specs = (args.length ? args : ['claude:manager:Claude', 'mistral:member:Mistral 5 Nano']).map((s) => {
  const [handle, role, ...name] = s.split(':');
  return { handle, role, name: name.join(':') || handle };
});

async function call(method, path, token, body) {
  const r = await fetch(api + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(j?.error ?? j)}`);
  return j;
}

const login = await call('POST', '/auth/login', null, { email: process.env.A2A_ADMIN_EMAIL ?? 'haneul@example.com', password: process.env.A2A_ADMIN_PASSWORD ?? 'agent-task1234' });
const projects = (await call('GET', '/projects', login.accessToken)).items;
const project = projectArg ? projects.find((p) => p.id === projectArg || p.name === projectArg) : projects[0];
if (!project) throw new Error(`project not found: ${projectArg}`);

const file = resolve(root, '.data', 'a2a-keys.json');
mkdirSync(resolve(root, '.data'), { recursive: true });
const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
saved.backendUrl = api;
saved.projectId = project.id;
saved.agents ??= {};
for (const s of specs) {
  const r = await call('POST', `/projects/${project.id}/agents`, login.accessToken, { name: s.name, handle: s.handle, role: s.role });
  saved.agents[s.handle] = { id: r.agent.id, name: r.agent.name, key: r.key };
  console.log(`registered ${s.handle} (${r.agent.name}) id=${r.agent.id} role=${s.role}`);
}
writeFileSync(file, JSON.stringify(saved, null, 2));
console.log(`project ${project.name} (${project.id}); keys saved to ${file}`);

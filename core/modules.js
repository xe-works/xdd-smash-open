import { readdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InterfaceError } from './interfaces.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dir, '..');

async function loadDir(kind, invoke, dir = resolve(ROOT, kind)) {
  if (!existsSync(dir)) return [];

  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = resolve(dir, entry.name, 'index.js');
    if (!existsSync(path)) continue;

    const mod = await import(path);
    if (typeof mod.register !== 'function') continue;

    let res;
    try {
      res = await invoke(mod);
    } catch (err) {
      // A dependency that does not fit leaves this one module out; anything
      // else is a bug and stops the start.
      if (!(err instanceof InterfaceError)) throw err;
      out.push({ side: kind.slice(0, -1), bidder: entry.name, label: `${kind}/${entry.name}`, error: err.message });
      console.log(`[modules] skipped ${kind.slice(0, -1)}: ${entry.name} - ${err.message}`);
      continue;
    }
    if (Array.isArray(res)) out.push(...res);
    else if (res) out.push(res);
    console.log(`[modules] loaded ${kind.slice(0, -1)}: ${entry.name}`);
  }
  return out;
}

export async function loadModules({ registry, services, cfg, root = ROOT }) {
  const svc = await loadDir('services', mod => mod.register(services, cfg), resolve(root, 'services'));
  const feat = await loadDir('features', mod => mod.register(registry, services, cfg), resolve(root, 'features'));
  return { services: svc, features: feat };
}

export function mountServiceRoutes(router, services) {
  for (const svc of services.all()) {
    for (const r of svc.routes?.() ?? []) router.add(r.method, r.path, r.handler);
  }
}

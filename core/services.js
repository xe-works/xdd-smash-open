import { assertServiceContract, InterfaceError } from './interfaces.js';

// Service registry.
//
// A "service" is a long-lived module that does not fit the per-auction hook
// model: HTTP endpoints, event sinks, background work. Services live here by
// name, expose their own methods, and know nothing about HTTP routing. A
// service may optionally declare routes as data via `routes()` — the wiring in
// index.js is the only place that binds those declarations to the router, so
// services stay independent of routes (and testable without a server).
//
// A service may also declare a contract, { version, methods }. A feature that
// depends on it asks with require() and learns at startup, not on the first
// request, that the service is missing, too old or lacks a method.
export function createServices() {
  const index = new Map();
  const declared = new Map();

  function register(name, instance, contract = null) {
    if (index.has(name)) throw new Error(`Service "${name}" already registered`);
    if (contract) {
      assertServiceContract(name, instance, contract);
      declared.set(name, { version: contract.version, methods: [...contract.methods] });
    }
    index.set(name, instance);
    return instance;
  }

  function get(name) {
    return index.get(name) ?? null;
  }

  // `by` names the caller in the error, so the startup log says who is left out.
  function require(name, { version = 1, methods = [] } = {}, by = 'feature') {
    const need = `${by}: needs service "${name}" version ${version}` + (methods.length ? ` with ${methods.join(', ')}` : '');
    if (!index.has(name)) throw new InterfaceError(`${need}, it is not registered`);
    const contract = declared.get(name);
    if (!contract) throw new InterfaceError(`${need}, it declares no contract`);
    if (contract.version < version) throw new InterfaceError(`${need}, found version ${contract.version}`);
    const missing = methods.filter(m => !contract.methods.includes(m));
    if (missing.length) throw new InterfaceError(`${need}, version ${contract.version} does not declare ${missing.join(', ')}`);
    return index.get(name);
  }

  function all() {
    return [...index.values()];
  }

  function contracts() {
    return [...declared].map(([name, c]) => ({ name, version: c.version, methods: [...c.methods] }));
  }

  return { register, get, require, all, contracts, has: name => index.has(name) };
}

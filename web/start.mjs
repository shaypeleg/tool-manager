import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { parseEnv } from 'node:util';
import { createWebServer } from './server.mjs';

async function source(name) {
  try { return await import(`../${name}.ts`); }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; return import(`../dist/${name}.js`); }
}

const services = [];
let server;
let stopping;
const close = () => stopping ??= (async () => {
  if (server) await new Promise(resolveClosed => {
    server.close(resolveClosed);
    server.closeAllConnections();
  });
  await Promise.all(services.map(service => service.close()));
})();
process.on('SIGINT', () => { void close(); });
process.on('SIGTERM', () => { void close(); });

try {
  let env = process.env;
  if (env.TOOL_MANAGER_WATSONX_MODEL) {
    const [{ initializeDevelopment, readDeveloperConfig }, { startDeveloperService }] = await Promise.all([
      source('src/developer/config'), source('src/developer/service'),
    ]);
    if (!env.TOOL_MANAGER_DEVELOPER_CONFIG && env.TOOL_MANAGER_START_SERVICES !== '0') await initializeDevelopment();
    const configFile = resolve(env.TOOL_MANAGER_DEVELOPER_CONFIG || '.local/development.json');
    const config = await readDeveloperConfig(configFile);
    // Secrets remain in the client process; MCP discovery receives only its own tokens.
    let serviceEnv = {};
    try { serviceEnv = parseEnv(await readFile(resolve(dirname(configFile), 'services.env'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    env = { ...serviceEnv, ...env };
    const certificates = await Promise.all(Object.values(config.listeners).map(listener => readFile(listener.certificateFile, 'utf8')));
    setDefaultCACertificates([...getCACertificates('default'), ...certificates]);
    if (env.TOOL_MANAGER_START_SERVICES !== '0') {
      for (const role of env.TOOL_MANAGER_DISCOVERY_MODE === 'wxo' ? ['fixtures'] : ['fixtures', 'discovery']) {
        services.push(await startDeveloperService(role, config, env));
      }
    }
  }
  ({ server } = await createWebServer(env));
  const port = Number(env.TOOL_MANAGER_WEB_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid_port');
  server.once('error', () => { console.error('Could not bind the web port.'); void close(); process.exitCode = 1; });
  server.listen(port, env.TOOL_MANAGER_WEB_HOST ?? '127.0.0.1', () => console.log(`Tool Manager chat: http://127.0.0.1:${port} (MCP discovery, direct UTCP execution).`));
} catch {
  console.error('Could not start the UTCP chat. Check model settings, discovery credentials, TLS configuration and ports. Set TOOL_MANAGER_START_SERVICES=0 to use services already running.');
  process.exitCode = 1;
  await close();
}

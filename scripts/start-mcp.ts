import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { DeveloperError, initializeDevelopment, readDeveloperConfig } from '../src/developer/config.ts';
import { developerEvent, startDeveloperService } from '../src/developer/service.ts';

const shutdown = new AbortController();
const stop = () => shutdown.abort();
const services: Awaited<ReturnType<typeof startDeveloperService>>[] = [];
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

try {
  const outcome = await initializeDevelopment();
  developerEvent('initialization', { code: outcome });
  const config = await readDeveloperConfig();
  const env = parseEnv(await readFile('.local/services.env', 'utf8'));
  // Compose publishes only the host's loopback interfaces.
  const listeners = {
    discovery: { ...config.listeners.discovery, host: '0.0.0.0' },
    fixtures: { ...config.listeners.fixtures, host: '0.0.0.0' },
  };
  for (const role of ['fixtures', 'discovery'] as const) {
    if (shutdown.signal.aborted) break;
    services.push(await startDeveloperService(role, { ...config, listeners }, env));
  }
  if (!shutdown.signal.aborted) await once(shutdown.signal, 'abort');
} catch (error) {
  developerEvent('error', { code: error instanceof DeveloperError ? error.code : 'service_start_failed' });
  process.exitCode = 1;
} finally {
  const closed = await Promise.allSettled(services.map(service => service.close()));
  if (closed.some(result => result.status === 'rejected')) {
    developerEvent('error', { code: 'service_shutdown_failed' });
    process.exitCode = 1;
  }
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}

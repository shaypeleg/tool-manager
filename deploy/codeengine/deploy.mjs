import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const state = join(root, '.local/codeengine');
async function envFile(path) {
  try { return parseEnv(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
async function exists(path) { try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
export async function stageSource(directory = root, destination) {
  const target = destination ?? await mkdtemp(join(state, 'build-'));
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const path of ['package.json', 'package-lock.json', 'tsconfig.json', 'src', 'scripts', 'test', 'catalog', 'web', 'examples']) {
    await cp(join(directory, path), join(target, path), { recursive: true, filter: async source => {
      const name = source.split('/').at(-1);
      return !(await lstat(source)).isSymbolicLink() && !/^(?:\.env(?:\..*)?|\.git|\.local|node_modules|secrets(?:\..*)?)$/.test(name)
        && !/\.(?:key|pem|p12|pfx|env)$/.test(name);
    } });
  }
  const container = await readFile(join(directory, 'Containerfile'), 'utf8');
  if (!/^FROM runtime AS default-runtime\s*$/m.test(container)) throw new Error('The container layout changed; review the cloud build configuration.');
  await writeFile(join(target, 'Containerfile'), container.replace(/^FROM runtime AS default-runtime\s*$/m,
    'FROM mcp AS default-runtime\nENTRYPOINT ["node", "/app/web/start.mjs"]\nCMD []\n'));
  return target;
}
export function runtimeSettings(env) {
  for (const name of ['TOOL_MANAGER_WATSONX_URL', 'TOOL_MANAGER_WATSONX_MODEL', 'TOOL_MANAGER_WATSONX_API_KEY']) {
    if (!env[name]?.trim()) throw new Error(`Configure ${name} in .env before deploying.`);
  }
  return Object.fromEntries(Object.entries(env).filter(([name]) => [
    'TOOL_MANAGER_WATSONX_URL', 'TOOL_MANAGER_WATSONX_MODEL', 'TOOL_MANAGER_WATSONX_API_KEY',
    'TOOL_MANAGER_EXTERNAL_AGENT_TOKEN', 'TOOL_MANAGER_WATSONX_TRACE_AGENT_ID', 'TOOL_MANAGER_WATSONX_TENANT_ID',
    'TOOL_MANAGER_TRACE_CAPTURE_CONTENT',
    'TOOL_MANAGER_DISCOVERY_MODE',
  ].includes(name)));
}
export function tenantFromTraces(data, instance) {
  const tenants = [...new Set((data ?? []).map(value => value.metadata?.attributes?.['tenant.id'])
    .filter(value => typeof value === 'string' && value.endsWith(`_${instance}`)))];
  return tenants.length === 1 ? tenants[0] : undefined;
}
export async function registerTracing(origin, config, env) {
  if (!env.TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT) throw new Error('Configure the existing WxO ADK profile for client tracing.');
  const childEnv = { ...process.env, ...env, ...config, TOOL_MANAGER_PUBLIC_ORIGIN: origin };
  await execute(process.execPath, [join(root, 'deploy/wxo/activate.mjs'), env.TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT],
    { cwd: root, env: childEnv, timeout: 90_000 });
  const { stdout } = await execute('which', ['orchestrate']);
  const script = await readFile(stdout.trim(), 'utf8');
  const python = script.split('\n')[0].replace(/^#!/, '').trim().split(/\s+/);
  if (!python[0]?.startsWith('/')) throw new Error('Could not locate the installed WxO ADK interpreter.');
  const result = await execute(python[0], [...python.slice(1), join(root, 'deploy/codeengine/wxo-agent.py')],
    { cwd: root, env: childEnv, timeout: 120_000 });
  const agentId = JSON.parse(result.stdout).agentId;
  if (typeof agentId !== 'string' || !/^[a-f0-9-]{36}$/i.test(agentId)) throw new Error('Could not verify the client tracing agent ID.');
  config.TOOL_MANAGER_WATSONX_TRACE_AGENT_ID = agentId;
  const response = await fetch('https://account-iam.platform.saas.ibm.com/api/2.0/apikeys/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: {
      'content-type': 'application/json', 'X-API-Key': config.TOOL_MANAGER_WATSONX_API_KEY,
    }, body: JSON.stringify({ apikey: config.TOOL_MANAGER_WATSONX_API_KEY }),
  });
  if (!response.ok) throw new Error('Could not authenticate the tracing exporter.');
  const authenticated = await response.json();
  const instance = new URL(config.TOOL_MANAGER_WATSONX_URL).pathname.split('/').filter(Boolean).at(-1);
  let tenantId = env.TOOL_MANAGER_WATSONX_TENANT_ID;
  if (!tenantId) {
    // A service key's account can differ from the instance owner's account.
    // Read tenant routing from this instance's authenticated trace API instead of guessing from JWT claims.
    await execute(process.execPath, [join(root, 'deploy/wxo/lifecycle.mjs'), 'check-model'],
      { cwd: root, env: childEnv, timeout: 120_000 });
    for (let attempt = 0; attempt < 5 && !tenantId; attempt++) {
      const query = new URLSearchParams({ limit: '20', fromTimestamp: new Date(Date.now() - 3_600_000).toISOString(), toTimestamp: new Date().toISOString() });
      const traces = await fetch(`${config.TOOL_MANAGER_WATSONX_URL}/v1/agentops-v3/traces?${query}`, {
        redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${authenticated.token}` },
      });
      if (!traces.ok) break;
      tenantId = tenantFromTraces((await traces.json()).data, instance);
      if (tenantId) break;
      else await delay(2000);
    }
  }
  if (!instance || !tenantId || !/^[A-Za-z0-9_.-]+$/.test(tenantId)) throw new Error('Configure TOOL_MANAGER_WATSONX_TENANT_ID from the WxO instance About page.');
  config.TOOL_MANAGER_WATSONX_TENANT_ID = tenantId;
}
export async function deploy() {
  const env = { ...await envFile(join(root, '.env')), ...await envFile(join(root, '.env.codeengine')), ...process.env };
  await mkdir(state, { recursive: true, mode: 0o700 });
  const bundledCli = join(state, 'cli-2.48.1/IBM_Cloud_CLI/ibmcloud');
  const useBundledCli = !env.TOOL_MANAGER_IBM_CLOUD_CLI && await exists(bundledCli);
  const cli = env.TOOL_MANAGER_IBM_CLOUD_CLI || (useBundledCli ? bundledCli : 'ibmcloud');
  const cliEnv = { ...process.env,
    ...(env.IBMCLOUD_HOME ? { IBMCLOUD_HOME: env.IBMCLOUD_HOME } : useBundledCli ? { IBMCLOUD_HOME: join(state, 'session') } : {}),
    IBMCLOUD_COLOR: 'false', IBMCLOUD_VERSION_CHECK: 'false', IBMCLOUD_TRACE: 'false' };
  async function run(args, quiet = false) {
    try {
      const result = await execute(cli, args, { cwd: root, env: cliEnv, timeout: 1_200_000, maxBuffer: 4_194_304 });
      if (!quiet && result.stderr.trim()) console.error(result.stderr.trim());
      return result.stdout.trim();
    } catch (error) {
      if (!quiet) console.error(String(error.stderr ?? '').replaceAll(env.TOOL_MANAGER_WATSONX_API_KEY ?? '\0', '[redacted]').slice(-2000));
      throw new Error(`IBM Cloud command failed: ${args.slice(0, 3).join(' ')}. Check authentication, permissions, and build status.`);
    }
  }
  const region = env.TOOL_MANAGER_CODE_ENGINE_REGION || 'au-syd';
  const project = env.TOOL_MANAGER_CODE_ENGINE_PROJECT || 'tool-manager';
  const app = env.TOOL_MANAGER_CODE_ENGINE_APP || 'tool-manager';
  const config = runtimeSettings(env);
  config.TOOL_MANAGER_EXTERNAL_AGENT_TOKEN ||= randomBytes(32).toString('hex');
  const keyFile = join(state, 'runtime.env');
  const saveSecret = async () => {
    await writeFile(keyFile, Object.entries({ ...config, TOOL_MANAGER_PUBLIC_DEMO: '1', TOOL_MANAGER_WEB_HOST: '0.0.0.0',
      TOOL_MANAGER_WATSONX_TRACING: config.TOOL_MANAGER_WATSONX_TRACE_AGENT_ID && config.TOOL_MANAGER_WATSONX_TENANT_ID && env.TOOL_MANAGER_WATSONX_TRACING !== '0' ? '1' : '0',
      TOOL_MANAGER_TRACE_CAPTURE_CONTENT: env.TOOL_MANAGER_TRACE_CAPTURE_CONTENT || '0',
    }).map(([name, value]) => {
      if (/[\r\n]/.test(value)) throw new Error('Runtime settings must be single-line values.');
      return `${name}=${value}`;
    }).join('\n') + '\n', { mode: 0o600 });
    let secrets = JSON.parse(await run(['ce', 'secret', 'list', '--output', 'json'], true));
    secrets = secrets.secrets ?? secrets.items ?? secrets;
    if (!Array.isArray(secrets)) throw new Error('Could not inspect project secrets.');
    const action = secrets.some(secret => (secret.metadata?.name ?? secret.name) === 'tool-manager-runtime') ? 'update' : 'create';
    await run(['ce', 'secret', action, '--name', 'tool-manager-runtime', '--from-env-file', keyFile], true);
  };
  console.log(`Preparing Code Engine project ${project} in ${region}; existing local and hosted backends are retained.`);
  const target = ['target', '-r', region];
  if (env.TOOL_MANAGER_CODE_ENGINE_RESOURCE_GROUP) target.push('-g', env.TOOL_MANAGER_CODE_ENGINE_RESOURCE_GROUP);
  await run(target);
  const projects = JSON.parse(await run(['ce', 'project', 'list', '--output', 'json'], true));
  if (!Array.isArray(projects)) throw new Error('Could not inspect Code Engine projects.');
  if (!projects.some(value => value.name === project)) await run(['ce', 'project', 'create', '--name', project]);
  await run(['ce', 'project', 'select', '--name', project]);
  await saveSecret();
  const source = await stageSource();
  try {
    let apps = JSON.parse(await run(['ce', 'app', 'list', '--output', 'json'], true));
    apps = apps.applications ?? apps.items ?? apps;
    if (!Array.isArray(apps)) throw new Error('Could not inspect project applications.');
    const action = apps.some(value => (value.metadata?.name ?? value.name) === app) ? 'update' : 'create';
    const previousBuild = apps.find(value => (value.metadata?.name ?? value.name) === app)?.spec?.template?.metadata?.labels?.['codeengine.cloud.ibm.com/buildRunRef'];
    console.log(`Building and deploying ${app}. This can take several minutes.`);
    try { await run(['ce', 'app', action, '--name', app, '--build-source', source, '--build-dockerfile', 'Containerfile',
      '--build-strategy', 'dockerfile', '--port', '8080', '--cpu', '0.5', '--memory', '1G', '--min-scale', '0', '--max-scale', '1',
      '--concurrency', '4', '--request-timeout', '120', '--service-account', 'none', '--user', '1000',
      '--env-from-secret', 'tool-manager-runtime', '--probe-ready', 'type=http', '--probe-ready', 'path=/healthz',
      '--probe-live', 'type=http', '--probe-live', 'path=/healthz', '--wait-timeout', '900']);
    } catch (error) {
      // Code Engine can report a transient revision failure while the new image starts.
      // Only recover when this deployment's build succeeded and its latest revision is ready.
      const deadline = Date.now() + 120_000;
      let recovered = false;
      while (Date.now() < deadline) {
        const current = JSON.parse(await run(['ce', 'app', 'get', '--name', app, '--output', 'json'], true));
        const build = current.spec?.template?.metadata?.labels?.['codeengine.cloud.ibm.com/buildRunRef'];
        if (build && build !== previousBuild) {
          const result = JSON.parse(await run(['ce', 'buildrun', 'get', '--name', build, '--output', 'json'], true));
          if (result.status === 'failed') break;
          if (result.status === 'succeeded' && current.status?.observedGeneration === current.metadata?.generation
            && current.status?.latestCreatedRevisionName === current.status?.latestReadyRevisionName
            && current.status?.conditions?.some(value => value.type === 'Ready' && value.status === 'True')) {
            recovered = true; break;
          }
        }
        await delay(5000);
      }
      if (!recovered) throw error;
      console.log('The new cloud revision is ready.');
    }
    const url = await run(['ce', 'app', 'get', '--name', app, '--output', 'url'], true);
    const origin = new URL(url).origin;
    if (!origin.endsWith('.codeengine.appdomain.cloud')) throw new Error('Unexpected Code Engine application URL.');
    const status = await fetch(`${origin}/api/status`, { signal: AbortSignal.timeout(120_000) }).then(response => response.json());
    if (status.mode !== 'watsonx' || status.model !== config.TOOL_MANAGER_WATSONX_MODEL || status.execution !== 'utcp') throw new Error('The deployed backend configuration could not be verified.');
    const settings = { TOOL_MANAGER_CODE_ENGINE_REGION: region, TOOL_MANAGER_CODE_ENGINE_PROJECT: project,
      TOOL_MANAGER_CODE_ENGINE_APP: app, TOOL_MANAGER_PUBLIC_ORIGIN: origin, ...config };
    const saveSettings = () => writeFile(join(root, '.env.codeengine'), Object.entries({ ...settings, ...config })
      .map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
    await saveSettings();
    if (env.TOOL_MANAGER_WATSONX_TRACING !== '0') {
      console.log('Registering the client tracing identity without modifying hosted billing agents.');
      try { await registerTracing(origin, config, env); }
      finally { await saveSettings(); }
      await saveSecret();
      await run(['ce', 'app', 'update', '--name', app, '--env-from-secret', 'tool-manager-runtime',
        '--revision-name', `${app}-${Date.now().toString(36)}`, '--wait-timeout', '900']);
      await saveSettings();
    }
    await writeFile(join(state, 'deployment.json'), JSON.stringify({ region, project, app, url: origin }, null, 2) + '\n', { mode: 0o600 });
    console.log(`Deployed ${origin}`);
    return { origin };
  } finally { await rm(source, { recursive: true, force: true }); await rm(keyFile, { force: true }); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await deploy(); } catch { console.error('Code Engine deployment did not complete. Check the build, IAM access, and WxO tracing configuration; existing local settings were retained.'); process.exitCode = 1; }
}

import { spawnSync } from 'node:child_process';

const env = { ...process.env };
const key = env.TOOL_MANAGER_WATSONX_API_KEY;
if (!key || /[\r\n]/.test(key)) {
  console.error('Set a WxO API key in .env before deploying.');
  process.exit(1);
}
delete env.TOOL_MANAGER_WATSONX_API_KEY;

// Detach the login from the terminal so ADK reads its password prompt from the pipe.
const result = spawnSync('orchestrate', ['env', 'activate', process.argv[2]], {
  detached: true,
  encoding: 'utf8',
  env,
  input: `${key}\n`,
  timeout: 60_000,
});
const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.replaceAll(key, '[redacted]');
if (result.status !== 0 || !output.includes(`Environment '${process.argv[2]}' is now active`)) {
  const reason = /1016|origin_dns_error/i.test(output) ? ' IBM reported an origin DNS error.'
    : /key secret is not valid/i.test(output) ? ' IBM rejected the configured key.' : '';
  console.error(`Could not activate the WxO ADK profile.${reason} Check its instance and deployment credentials.`);
  process.exitCode = 1;
}

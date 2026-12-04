import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (!args.length) {
  console.error('environment_launcher_arguments_required');
  process.exitCode = 2;
} else {
  const child = spawn(process.execPath, args, { env: process.env, stdio: 'inherit' });
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try {
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    process.exitCode = result.code ?? (result.signal === 'SIGINT' ? 130 : 143);
  } catch { console.error('environment_launcher_failed'); process.exitCode = 1; }
  finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); }
}

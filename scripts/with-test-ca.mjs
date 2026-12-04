import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: node scripts/with-test-ca.mjs <node arguments>');
  process.exitCode = 2;
} else {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-ca-'));
  const certificate = join(directory, 'certificate.pem');
  const key = join(directory, 'key.pem');
  try {
    const result = spawnSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-keyout', key, '-out', certificate,
    ], { encoding: 'utf8', stdio: 'pipe' });
    if (result.status !== 0) throw new Error('test_certificate_generation_failed');
    await chmod(key, 0o600);
    let trust = certificate;
    if (process.env.NODE_EXTRA_CA_CERTS) {
      trust = join(directory, 'trust.pem');
      await writeFile(trust, Buffer.concat([await readFile(process.env.NODE_EXTRA_CA_CERTS), Buffer.from('\n'), await readFile(certificate)]));
    }
    const child = spawn(process.execPath, args, {
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: trust,
        TOOL_MANAGER_TEST_CERT: certificate,
        TOOL_MANAGER_TEST_KEY: key,
      },
      stdio: 'inherit',
    });
    const forwardInterrupt = () => child.kill('SIGINT');
    const forwardTermination = () => child.kill('SIGTERM');
    process.on('SIGINT', forwardInterrupt);
    process.on('SIGTERM', forwardTermination);
    try {
      const result = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      process.exitCode = result.code ?? (result.signal === 'SIGINT' ? 130 : 143);
    } finally {
      process.off('SIGINT', forwardInterrupt);
      process.off('SIGTERM', forwardTermination);
    }
  } catch {
    console.error('test_runner_failed');
    process.exitCode = 1;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

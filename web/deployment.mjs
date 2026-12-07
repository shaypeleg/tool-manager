export function deploymentOptions(env) {
  const publicDemo = env.TOOL_MANAGER_PUBLIC_DEMO === '1';
  const configured = env.TOOL_MANAGER_PUBLIC_ORIGIN || (env.CE_APP && env.CE_SUBDOMAIN && env.CE_DOMAIN
    ? `https://${env.CE_APP}.${env.CE_SUBDOMAIN}.${env.CE_DOMAIN}` : undefined);
  if (!configured) return { publicDemo, origin: undefined };
  const url = new URL(configured);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Configure a valid HTTPS public origin.');
  }
  return { publicDemo, origin: url.origin, host: url.host };
}

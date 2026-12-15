import { getConfig as readConfig } from './config.ts';

function dashboardEndpoint(serverUrl: string, path: string, query?: URLSearchParams) {
  if (
    path !== 'jobs' &&
    path !== 'resumes/active' &&
    !/^jobs\/[a-zA-Z0-9_-]+\/artifacts\/resume\.pdf$/.test(path)
  )
    throw new Error('Unknown dashboard route');
  const endpoint = new URL(serverUrl);
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
    throw new Error('Invalid dashboard URL');
  const base = endpoint.pathname;
  let end = base.length;
  while (end && base[end - 1] === '/') end--;
  endpoint.pathname = base.slice(0, end) + '/api/v1/' + path;
  endpoint.search = query?.toString() ?? '';
  endpoint.hash = '';
  return endpoint;
}

export async function dashboardGet(
  path: string,
  query?: URLSearchParams,
  { getConfig = readConfig, fetchImpl = globalThis.fetch } = {}
) {
  const { serverUrl, apiKey } = await getConfig();
  if (!serverUrl || !apiKey) throw new Error('Dashboard not connected');
  const endpoint = dashboardEndpoint(serverUrl, path, query);
  if (endpoint.origin !== new URL(serverUrl).origin) throw new Error('Dashboard origin changed');
  const response = await fetchImpl(endpoint, {
    headers: { Authorization: 'Bearer ' + apiKey },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Dashboard returned HTTP ' + response.status);
  return response;
}

import { answerNamespace } from './screening.ts';
import { getConfig as readConfig } from './config.ts';

function dashboardEndpoint(
  serverUrl: string,
  path: string,
  query?: URLSearchParams,
  draft = false
) {
  if (
    draft
      ? !/^jobs\/[a-zA-Z0-9_-]+\/copilot\/screening$/.test(path)
      : path !== 'jobs' &&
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
  return dashboardRequest(await getConfig(), path, query, fetchImpl);
}

export async function requestDraft(
  job: { id: string; url: string; namespace: string },
  question: string
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(job.id)) throw new Error('Invalid job');
  const config = await readConfig();
  if (
    !config.serverUrl ||
    !config.apiKey ||
    (await answerNamespace(config.serverUrl, config.apiKey)) !== job.namespace
  )
    throw new Error('Connection changed');
  const response = await dashboardRequest(
    config,
    'jobs/' + job.id + '/copilot/screening',
    undefined,
    globalThis.fetch,
    JSON.stringify({ question, jobUrl: job.url })
  );
  const data = await response.json();
  return typeof data.answer === 'string' ? data.answer : '';
}

async function dashboardRequest(
  { serverUrl, apiKey }: Awaited<ReturnType<typeof readConfig>>,
  path: string,
  query: URLSearchParams | undefined,
  fetchImpl: typeof fetch,
  body?: string
) {
  if (!serverUrl || !apiKey) throw new Error('Dashboard not connected');
  const endpoint = dashboardEndpoint(serverUrl, path, query, Boolean(body));
  if (endpoint.origin !== new URL(serverUrl).origin) throw new Error('Dashboard origin changed');
  const response = await fetchImpl(endpoint, {
    method: body ? 'POST' : 'GET',
    body,
    headers: {
      Authorization: 'Bearer ' + apiKey,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(body ? 65000 : 10000),
  });
  if (!response.ok) throw new Error('Dashboard returned HTTP ' + response.status);
  return response;
}

import { answerNamespace } from './screening.ts';
import { getConfig as readConfig } from './config.ts';
import type { ApplicationSubmissionPayload } from './apply-submission.ts';

function dashboardEndpoint(
  serverUrl: string,
  path: string,
  query?: URLSearchParams,
  method: 'GET' | 'POST' | 'PATCH' = 'GET'
) {
  const isDraft = method === 'POST' && /^jobs\/[a-zA-Z0-9_-]+\/copilot\/screening$/.test(path);
  const isApplication =
    (method === 'GET' || method === 'POST' || method === 'PATCH') &&
    /^jobs\/[a-zA-Z0-9_-]+\/application$/.test(path);
  const isGetRoute =
    method === 'GET' &&
    (path === 'jobs' ||
      path === 'resumes/active' ||
      /^jobs\/[a-zA-Z0-9_-]+\/artifacts\/resume\.pdf$/.test(path));
  if (!isDraft && !isApplication && !isGetRoute) throw new Error('Unknown dashboard route');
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

export async function getApplication(
  jobId: string,
  { getConfig = readConfig, fetchImpl = globalThis.fetch } = {}
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) throw new Error('Invalid job');
  const response = await dashboardRequest(
    await getConfig(),
    'jobs/' + jobId + '/application',
    undefined,
    fetchImpl,
    undefined,
    'GET'
  );
  const data = await response.json();
  return data.application ?? null;
}

export async function confirmApplication(
  jobId: string,
  payload: ApplicationSubmissionPayload,
  { getConfig = readConfig, fetchImpl = globalThis.fetch } = {}
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) throw new Error('Invalid job');
  const response = await dashboardRequest(
    await getConfig(),
    'jobs/' + jobId + '/application',
    undefined,
    fetchImpl,
    JSON.stringify(payload),
    'POST'
  );
  return response.json();
}

export async function updateApplication(
  jobId: string,
  payload: Partial<ApplicationSubmissionPayload>,
  { getConfig = readConfig, fetchImpl = globalThis.fetch } = {}
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) throw new Error('Invalid job');
  const response = await dashboardRequest(
    await getConfig(),
    'jobs/' + jobId + '/application',
    undefined,
    fetchImpl,
    JSON.stringify(payload),
    'PATCH'
  );
  return response.json();
}

async function dashboardRequest(
  { serverUrl, apiKey }: Awaited<ReturnType<typeof readConfig>>,
  path: string,
  query: URLSearchParams | undefined,
  fetchImpl: typeof fetch,
  body?: string,
  method: 'GET' | 'POST' | 'PATCH' = body ? 'POST' : 'GET'
) {
  if (!serverUrl || !apiKey) throw new Error('Dashboard not connected');
  const endpoint = dashboardEndpoint(serverUrl, path, query, method);
  if (endpoint.origin !== new URL(serverUrl).origin) throw new Error('Dashboard origin changed');
  const response = await fetchImpl(endpoint, {
    method,
    body,
    headers: {
      Authorization: 'Bearer ' + apiKey,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(body && method === 'POST' ? 65000 : 10000),
  });
  if (!response.ok) throw new Error('Dashboard returned HTTP ' + response.status);
  return response;
}

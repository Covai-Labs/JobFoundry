import type { FillRequest } from './apply-plan.ts';
import type { inspectApplicationForm } from '../content/apply/extract.ts';
import type { inspectSubmissionStatus } from '../content/apply/submission.ts';
import { defineExtensionMessaging } from '@webext-core/messaging';

export interface ScanNowResult {
  ok: boolean;
  scanned?: number;
  error?: string;
}

export interface JobsDiscoveredPayload {
  jobs: Array<Record<string, any>>;
}

export interface CaptureActiveTabPayload {
  tabId?: number;
}

export interface CaptureActiveTabResult {
  ok: boolean;
  job?: Record<string, unknown>;
  count?: number;
  error?: string;
}

export interface ExtractActiveJobResult {
  ok: boolean;
  jobs?: Array<Record<string, unknown>>;
  error?: string;
}

export interface AutoConnectResult {
  ok: boolean;
  serverUrl?: string;
  apiKey?: string;
  email?: string;
  name?: string;
  error?: string;
}

export interface JobsDiscoveredResult {
  ok: boolean;
  ingested?: number;
  error?: string;
}

export interface SearchBoardsResult {
  ok: boolean;
  termsSearched?: string[];
  boardsSearched?: string[];
  totalFound?: number;
  afterLocationFilter?: number;
  afterNormalize?: number;
  afterExtensionDedup?: number;
  newIngested?: number;
  serverDeduped?: number;
  droppedDedup?: number;
  errors?: string[];
  error?: string;
}

export interface DiscoverNowResult {
  ok: boolean;
  newIngested?: number;
  totalFound?: number;
  serverDeduped?: number;
  boardIngested?: number;
  portalIngested?: number;
  boardsSearched?: string[];
  portalsSearched?: string[];
  errors?: string[];
  error?: string;
}

/* eslint-disable no-unused-vars, @typescript-eslint/no-unused-vars */
interface JobFoundryProtocol {
  'popup:discoverNow': () => DiscoverNowResult;
  'labs:openSpray': () => boolean;
  'popup:scanNow': () => ScanNowResult;
  'popup:searchBoardsNow': () => SearchBoardsResult;
  'popup:captureActiveTab': (payload?: CaptureActiveTabPayload) => CaptureActiveTabResult;
  'popup:autoConnect': () => AutoConnectResult;
  'content:jobsDiscovered': (payload: JobsDiscoveredPayload) => JobsDiscoveredResult;
  'content:inspectApplicationForm': () => ReturnType<typeof inspectApplicationForm>;
  'content:fillApproved': (request: FillRequest) => Promise<string[]>;
  'content:inspectSubmissionStatus': () => ReturnType<typeof inspectSubmissionStatus>;
  'content:extractActiveJob': () => ExtractActiveJobResult;
}
/* eslint-enable no-unused-vars, @typescript-eslint/no-unused-vars */

export const { sendMessage, onMessage } = defineExtensionMessaging<JobFoundryProtocol>();

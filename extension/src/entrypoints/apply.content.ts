import { fillApproved } from '../content/apply/fill.ts';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { onMessage } from '../shared/messaging.ts';
import { inspectApplicationForm } from '../content/apply/extract.ts';
import { inspectSubmissionStatus } from '../content/apply/submission.ts';

export default defineContentScript({
  matches: ['https://*.greenhouse.io/*', 'https://*.lever.co/*', 'https://jobs.ashbyhq.com/*'],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    onMessage('content:inspectApplicationForm', inspectApplicationForm);
    onMessage('content:fillApproved', ({ data }) => fillApproved(data));
    onMessage('content:inspectSubmissionStatus', inspectSubmissionStatus);
  },
});

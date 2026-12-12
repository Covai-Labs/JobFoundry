# JobFoundry resume tailoring

This internal Python worker scores jobs, runs the LangGraph tailoring pipeline,
renders PDF resumes and theme previews, and provides the Copilot and LLM connection checks
used by JobFoundry. The pipeline rephrases and prioritizes genuine experience
from the supplied resume. It preserves candidate identity and work history.

JobFoundry supplies the current user's resume and model settings with each
request. The service returns the tailored JSON Resume, PDF, and ATS plain text
to JobFoundry. The ingest service owns the schema for the shared `jobfoundry.db`.
Automated scoring calls tailoring directly and saves the results in the user’s
artifact directory.

The supported way to run the service is as part of [JobFoundry](../../README.md).
See [local development](../../DEVELOPMENT.md) for starting the internal service
and [EVALUATION.md](EVALUATION.md) for the tailoring quality checks.

The former standalone `resume-ops` CLI, container, callback API, and task status API
have been removed. Use a fresh JobFoundry installation for this release.
Previous `resume_ops.db` records and standalone tasks are outside the supported
data for the new installation.

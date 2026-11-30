import os

# Telemetry is opt-out by default for this service: evaluation payloads are
# platform task data and must not leave the deployment except to the
# configured judge model (see README "Data sending scope"). This must run
# before any deepeval import, which is why it lives in the package init.
os.environ.setdefault("DEEPEVAL_TELEMETRY_OPT_OUT", "YES")

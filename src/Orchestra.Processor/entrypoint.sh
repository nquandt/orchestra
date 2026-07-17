#!/bin/bash
set -e
mkdir -p "${ORCHESTRA_LOG_DIR:-/var/log/orchestra}"
if [ -n "$AZURE_CLIENT_ID" ]; then
  export ACA_SANDBOX_MANAGED_IDENTITY="$AZURE_CLIENT_ID"
fi
exec dotnet Orchestra.Processor.dll "$@"

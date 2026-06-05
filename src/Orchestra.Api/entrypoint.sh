#!/bin/bash
set -e
# Wire aca CLI managed identity from Aspire-injected AZURE_CLIENT_ID
if [ -n "$AZURE_CLIENT_ID" ]; then
  export ACA_SANDBOX_MANAGED_IDENTITY="$AZURE_CLIENT_ID"
fi
exec dotnet Orchestra.Api.dll "$@"

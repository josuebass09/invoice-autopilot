#!/usr/bin/env bash
# Deploys the whole stack to the running AWS Emulator and writes the stack outputs to cdk.out/outputs.json.
set -euo pipefail
cd "$(dirname "$0")/.."
source emulator/env.sh
npx cdk bootstrap "aws://$CDK_DEFAULT_ACCOUNT/$CDK_DEFAULT_REGION" --quiet
npx cdk deploy InvoiceAutopilot -c emulator=true --require-approval never --outputs-file cdk.out/outputs.json

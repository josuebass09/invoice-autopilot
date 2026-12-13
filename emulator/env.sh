# Source me: points the AWS CLI v2, the AWS SDKs and the CDK CLI at the local AWS Emulator.
# The emulator writes a config, per-run credentials and its CA certificate under ~/.aws/emulator/<port>/.
_port="${EMULATOR_PORT:-9297}"
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
export AWS_CONFIG_FILE="$HOME/.aws/emulator/$_port/config"
export AWS_SHARED_CREDENTIALS_FILE="$HOME/.aws/emulator/$_port/emulator_credentials"
export AWS_CA_BUNDLE="$HOME/.aws/emulator/$_port/ca.pem"
export NODE_EXTRA_CA_CERTS="$AWS_CA_BUNDLE"
export AWS_ENDPOINT_URL="https://127.0.0.1:$_port"
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
export CDK_DEFAULT_ACCOUNT=000000000000 CDK_DEFAULT_REGION=us-east-1

import * as path from 'node:path';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import type { Construct } from 'constructs';

const ROOT = path.join(__dirname, '..', '..');

export interface AppFunctionProps {
  /** File name in src/handlers, without extension. */
  handler: string;
  description: string;
  environment?: Record<string, string>;
  timeout?: Duration;
  memorySize?: number;
}

/** True when deploying to AWS Emulator: `cdk deploy -c emulator=true`. */
export const onEmulator = (scope: Construct): boolean => String(Stack.of(scope).node.tryGetContext('emulator')) === 'true';

/**
 * Node.js 22 Lambda on Graviton with X-Ray, a retained log group and the AWS SDK v3 bundled by esbuild.
 * On AWS Emulator only, a compatibility shim is injected (see emulator/runtime-compat.ts).
 */
export class AppFunction extends NodejsFunction {
  constructor(scope: Construct, id: string, props: AppFunctionProps) {
    const emulator = onEmulator(scope);
    super(scope, id, {
      entry: path.join(ROOT, 'src', 'handlers', `${props.handler}.ts`),
      description: props.description,
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: props.memorySize ?? 512,
      timeout: props.timeout ?? Duration.seconds(30),
      tracing: lambda.Tracing.ACTIVE,
      logGroup: new logs.LogGroup(scope, `${id}Logs`, { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
      bundling: {
        minify: true,
        target: 'node22',
        externalModules: [], // bundle a pinned AWS SDK v3 instead of relying on the runtime's copy
        esbuildArgs: emulator ? { [`--inject:${path.join(ROOT, 'emulator', 'runtime-compat.ts')}`]: true } : {},
      },
      environment: {
        ...(emulator ? { AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA: '1' } : {}),
        ...props.environment,
      },
    });
  }
}

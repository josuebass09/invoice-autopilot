import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { SchedulerClient } from '@aws-sdk/client-scheduler';
import { TextractClient } from '@aws-sdk/client-textract';
import { BedrockConverseModel } from '../agents/model';

// AWS SDK for JavaScript v3 clients, created once per Lambda execution environment.
export const s3 = new S3Client({});
export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
export const sfn = new SFNClient({});
export const ses = new SESv2Client({});
export const scheduler = new SchedulerClient({});
export const textract = new TextractClient({});

let model: BedrockConverseModel | undefined;
export const bedrockModel = (): BedrockConverseModel => (model ??= new BedrockConverseModel(env('MODEL_ID')));

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

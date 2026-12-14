import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as athena from 'aws-cdk-lib/aws-athena';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as firehose from 'aws-cdk-lib/aws-kinesisfirehose';
import * as glue from 'aws-cdk-lib/aws-glue';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { onEmulator } from './app-function';
import { EVENT_SOURCE } from './outbox';

export const GLUE_DATABASE = 'invoice_autopilot';
export const GLUE_TABLE = 'approved_invoices';

/** Every domain event lands in S3 through Firehose; Glue describes it and Athena queries it (spend by supplier, GL account, month). */
export class Analytics extends Construct {
  readonly lake: s3.Bucket;
  readonly workgroup: athena.CfnWorkGroup;

  constructor(scope: Construct, id: string, props: { bus: events.IEventBus }) {
    super(scope, id);
    const account = Stack.of(this).account;
    // AWS Emulator evaluates aws:SecureTransport as false for its own Firehose and Athena writes, so the TLS-only
    // bucket policy would block them there. On AWS both buckets deny non-TLS requests.
    const enforceSSL = !onEmulator(this);
    this.lake = new s3.Bucket(this, 'Lake', { encryption: s3.BucketEncryption.S3_MANAGED, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL, removalPolicy: RemovalPolicy.DESTROY });
    const results = new s3.Bucket(this, 'QueryResults', {
      encryption: s3.BucketEncryption.S3_MANAGED, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL,
      lifecycleRules: [{ expiration: Duration.days(7) }], removalPolicy: RemovalPolicy.DESTROY,
    });

    const role = new iam.Role(this, 'FirehoseRole', { assumedBy: new iam.ServicePrincipal('firehose.amazonaws.com') });
    this.lake.grantWrite(role);
    const stream = new firehose.CfnDeliveryStream(this, 'ApprovedInvoices', {
      deliveryStreamType: 'DirectPut',
      extendedS3DestinationConfiguration: {
        bucketArn: this.lake.bucketArn,
        roleArn: role.roleArn,
        prefix: 'approved-invoices/',
        errorOutputPrefix: 'firehose-errors/',
        compressionFormat: 'UNCOMPRESSED',
        bufferingHints: { intervalInSeconds: 0, sizeInMBs: 1 },
        // One JSON document per line, so the Glue JSON SerDe can read it.
        processingConfiguration: { enabled: true, processors: [{ type: 'AppendDelimiterToRecord', parameters: [{ parameterName: 'Delimiter', parameterValue: '\\n' }] }] },
      },
    });
    stream.node.addDependency(role);

    new events.Rule(this, 'ToLake', {
      eventBus: props.bus,
      eventPattern: { source: [EVENT_SOURCE], detailType: ['InvoiceApproved'] },
      targets: [new targets.FirehoseDeliveryStream(firehose.DeliveryStream.fromDeliveryStreamArn(this, 'ApprovedInvoicesRef', stream.attrArn))],
    });

    const database = new glue.CfnDatabase(this, 'Database', { catalogId: account, databaseInput: { name: GLUE_DATABASE } });
    const table = new glue.CfnTable(this, 'ApprovedInvoicesTable', {
      catalogId: account,
      databaseName: GLUE_DATABASE,
      tableInput: {
        name: GLUE_TABLE,
        tableType: 'EXTERNAL_TABLE',
        parameters: { classification: 'json' },
        storageDescriptor: {
          location: `s3://${this.lake.bucketName}/approved-invoices/`,
          inputFormat: 'org.apache.hadoop.mapred.TextInputFormat',
          outputFormat: 'org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat',
          serdeInfo: { serializationLibrary: 'org.openx.data.jsonserde.JsonSerDe' },
          columns: [
            { name: 'id', type: 'string' },
            { name: 'time', type: 'string' },
            { name: 'detail', type: 'struct<invoiceId:string,supplierName:string,supplierTaxId:string,total:double,currency:string,issuedAt:string,creditDays:int,glAccount:string,approvedBy:string>' },
          ],
        },
      },
    });
    table.node.addDependency(database);

    this.workgroup = new athena.CfnWorkGroup(this, 'Workgroup', {
      name: 'invoice-autopilot',
      recursiveDeleteOption: true,
      workGroupConfiguration: { enforceWorkGroupConfiguration: true, resultConfiguration: { outputLocation: `s3://${results.bucketName}/` } },
    });
  }
}

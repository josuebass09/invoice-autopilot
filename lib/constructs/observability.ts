import { Duration } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import type * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import type * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

export interface ObservabilityProps {
  workflow: sfn.StateMachine;
  paymentQueue: sqs.IQueue;
  deadLetterQueues: sqs.IQueue[];
  alarmEmail?: string;
}

/** Alarms on what needs a human (failed workflows, anything in a dead-letter queue) and one dashboard. */
export class Observability extends Construct {
  constructor(scope: Construct, id: string, props: ObservabilityProps) {
    super(scope, id);
    const topic = new sns.Topic(this, 'Alarms');
    if (props.alarmEmail) topic.addSubscription(new subscriptions.EmailSubscription(props.alarmEmail));
    const notify = new actions.SnsAction(topic);

    new cloudwatch.Alarm(this, 'WorkflowFailures', {
      alarmDescription: 'An invoice workflow execution failed',
      metric: props.workflow.metricFailed({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(notify);

    props.deadLetterQueues.forEach((queue, i) =>
      new cloudwatch.Alarm(this, `DeadLetters${i}`, {
        alarmDescription: `Messages waiting in ${queue.node.path}`,
        metric: queue.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: 'Maximum' }),
        threshold: 1, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(notify));

    new cloudwatch.Dashboard(this, 'Dashboard', {
      dashboardName: 'invoice-autopilot',
      widgets: [[
        new cloudwatch.GraphWidget({ title: 'Invoice workflows', left: [props.workflow.metricStarted(), props.workflow.metricSucceeded(), props.workflow.metricFailed()] }),
        new cloudwatch.GraphWidget({ title: 'Workflow duration (p90)', left: [props.workflow.metricTime({ statistic: 'p90' })] }),
        new cloudwatch.GraphWidget({ title: 'Payment queue depth', left: [props.paymentQueue.metricApproximateNumberOfMessagesVisible()] }),
      ]],
    });
  }
}

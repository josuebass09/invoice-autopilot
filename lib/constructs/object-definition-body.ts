import type * as iam from 'aws-cdk-lib/aws-iam';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import type { Construct } from 'constructs';

/**
 * Like `DefinitionBody.fromChainable`, but emits the state machine as a `Definition` JSON object instead of one
 * `DefinitionString` assembled with Fn::Join. References resolve field by field, the synthesized template stays
 * readable, and it sidesteps AWS Emulator's ~8 KB limit on Fn::Join results.
 */
export class ObjectDefinitionBody extends sfn.ChainDefinitionBody {
  static of(chainable: sfn.IChainable): ObjectDefinitionBody {
    return new ObjectDefinitionBody(chainable);
  }

  override bind(_scope: Construct, _principal: iam.IPrincipal, props: sfn.StateMachineProps, graph?: sfn.StateGraph): sfn.DefinitionConfig {
    if (!graph) throw new Error('ObjectDefinitionBody needs the state graph built by StateMachine');
    return { definition: { ...graph.toGraphJson(props.queryLanguage), Comment: props.comment, QueryLanguage: props.queryLanguage } };
  }
}

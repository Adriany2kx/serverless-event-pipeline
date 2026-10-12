import { Stack, Duration, RemovalPolicy, CfnOutput, aws_s3 as s3, aws_sqs as sqs, aws_dynamodb as dynamodb, aws_lambda as lambda, aws_lambda_event_sources as sources, aws_s3_notifications as notifications, aws_iam as iam, aws_logs as logs, aws_cloudwatch as cw } from 'aws-cdk-lib';
import { HttpApi, CfnStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Construct } from 'constructs';
import { join } from 'node:path';
export class Pipeline extends Stack {
  constructor(scope: Construct, id: string) {
    super(scope, id);
    const bucket = new s3.Bucket(this, 'Uploads', { versioned: true, encryption: s3.BucketEncryption.S3_MANAGED, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, removalPolicy: RemovalPolicy.RETAIN });
    const dlq = new sqs.Queue(this, 'DeadLetters', { retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
    const queue = new sqs.Queue(this, 'Jobs', { visibilityTimeout: Duration.seconds(180), retentionPeriod: Duration.days(4), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true, deadLetterQueue: { queue: dlq, maxReceiveCount: 5 } });
    const table = new dynamodb.Table(this, 'Results', { partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING }, billingMode: dynamodb.BillingMode.PAY_PER_REQUEST, encryption: dynamodb.TableEncryption.AWS_MANAGED, removalPolicy: RemovalPolicy.RETAIN });
    const logGroup = new logs.LogGroup(this, 'WorkerLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });
    const worker = new lambda.Function(this, 'Worker', { runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64, handler: 'handler.handler', code: lambda.Code.fromAsset(join(__dirname, '../dist')), memorySize: 256, timeout: Duration.seconds(30), logGroup, environment: { BUCKET_NAME: bucket.bucketName, TABLE_NAME: table.tableName } });
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObjectVersion'], resources: [bucket.arnForObjects('uploads/*')] }));
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:PutItem'], resources: [table.tableArn] }));
    worker.addEventSource(new sources.SqsEventSource(queue, { batchSize: 1, reportBatchItemFailures: true, maxConcurrency: 2 }));
    bucket.addEventNotification(s3.EventType.OBJECT_CREATED, new notifications.SqsDestination(queue), { prefix: 'uploads/' });
    const demoLogs = new logs.LogGroup(this, 'DemoLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });
    const demo = new lambda.Function(this, 'Demo', { runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64, handler: 'handler.handler', code: lambda.Code.fromAsset(join(__dirname, '../dist-demo')), memorySize: 256, timeout: Duration.seconds(10), logGroup: demoLogs, environment: { BUCKET_NAME: bucket.bucketName, TABLE_NAME: table.tableName } });
    demo.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [bucket.arnForObjects('uploads/demo/*')] }));
    demo.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:GetItem'], resources: [table.tableArn] }));
    demo.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:UpdateItem'], resources: [table.tableArn], conditions: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['demo-quota'] } } }));
    const api = new HttpApi(this, 'DemoApi', { defaultIntegration: new HttpLambdaIntegration('DemoIntegration', demo) });
    const stage = api.defaultStage?.node.defaultChild;
    if (!(stage instanceof CfnStage)) throw new Error('Missing demo API stage');
    stage.defaultRouteSettings = { throttlingRateLimit: 2, throttlingBurstLimit: 5 };
    new CfnOutput(this, 'DemoUrl', { value: api.apiEndpoint });
    const rejected = new logs.MetricFilter(this, 'RejectedMetric', { logGroup, filterPattern: logs.FilterPattern.literal('{ $.event = "rejected" }'), metricNamespace: 'EventPipeline', metricName: 'RejectedJobs', metricValue: '1', defaultValue: 0 });
    const metrics = { RejectedJobs: rejected.metric({ statistic: 'Sum' }), AttemptErrors: worker.metricErrors(), DeadLetters: dlq.metricApproximateNumberOfMessagesVisible({ statistic: 'Maximum' }), QueueAge: queue.metricApproximateAgeOfOldestMessage({ statistic: 'Maximum' }) };
    for (const [name, metric] of Object.entries(metrics)) new cw.Alarm(this, `${name}Alarm`, { metric, threshold: name === 'QueueAge' ? 300 : 1, evaluationPeriods: 1, comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, treatMissingData: cw.TreatMissingData.NOT_BREACHING });
    const failures = new logs.MetricFilter(this, 'AttemptFailures', { logGroup, filterPattern: logs.FilterPattern.literal('{ $.event = "attemptFailed" }'), metricNamespace: 'EventPipeline', metricName: 'AttemptFailures', metricValue: '1', defaultValue: 0 });
    new cw.Alarm(this, 'AttemptFailuresAlarm', { metric: failures.metric({ statistic: 'Sum' }), threshold: 1, evaluationPeriods: 1, treatMissingData: cw.TreatMissingData.NOT_BREACHING });
    for (const [name, value] of Object.entries({ BucketName: bucket.bucketName, TableName: table.tableName, QueueUrl: queue.queueUrl, QueueArn: queue.queueArn, DlqUrl: dlq.queueUrl, DlqArn: dlq.queueArn })) new CfnOutput(this, name, { value });
  }
}

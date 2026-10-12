import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { Pipeline } from '../infra/stack';
test('versioning, bounded worker, retries, partial failures, retention, encryption and alarms', () => {
 const template = Template.fromStack(new Pipeline(new App(), 'Test'));
 template.hasResourceProperties('AWS::S3::Bucket', { VersioningConfiguration: { Status: 'Enabled' }, PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } });
 template.hasResourceProperties('AWS::SQS::Queue', { VisibilityTimeout: 180, SqsManagedSseEnabled: true, RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }) });
 template.hasResourceProperties('AWS::Lambda::Function', { Timeout: 30, MemorySize: 256, ReservedConcurrentExecutions: Match.absent(), Runtime: 'nodejs22.x', Architectures: ['arm64'] });
 template.hasResourceProperties('AWS::Lambda::EventSourceMapping', { BatchSize: 1, FunctionResponseTypes: ['ReportBatchItemFailures'], ScalingConfig: { MaximumConcurrency: 2 } });
 template.hasResourceProperties('AWS::DynamoDB::Table', { BillingMode: 'PAY_PER_REQUEST', KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }] });
 template.resourceCountIs('AWS::CloudWatch::Alarm', 5);
 template.hasResourceProperties('AWS::ApiGatewayV2::Stage', { DefaultRouteSettings: { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 5 } });
 template.hasResourceProperties('AWS::IAM::Policy', { PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: 'dynamodb:UpdateItem', Condition: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['demo-quota'] } } })]) } });
 template.hasResourceProperties('AWS::IAM::Policy', { PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: 's3:GetObjectVersion' }), Match.objectLike({ Action: 'dynamodb:PutItem' })]) } });
 template.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain' });
 template.hasResource('AWS::DynamoDB::Table', { DeletionPolicy: 'Retain' });
});

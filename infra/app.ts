import { App } from 'aws-cdk-lib';
import { Pipeline } from './stack';
new Pipeline(new App(), 'EventPipeline');

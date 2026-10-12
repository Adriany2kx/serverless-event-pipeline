param(
  [Parameter(Mandatory = $true)][string]$ExpectedAccount,
  [string]$Region = 'eu-west-2'
)
$ErrorActionPreference = 'Stop'
function Invoke-AwsJson {
  param([string[]]$Arguments)
  $response = & aws @Arguments --region $Region --output json --no-cli-pager
  if ($LASTEXITCODE -ne 0) { throw "AWS command failed: $($Arguments[0]) $($Arguments[1])" }
  if ($response) { return ($response | Out-String | ConvertFrom-Json) }
}
$identity = Invoke-AwsJson -Arguments @('sts', 'get-caller-identity')
if ($identity.Account -ne $ExpectedAccount) { throw 'AWS account does not match ExpectedAccount' }
$repo = Split-Path $PSScriptRoot -Parent
$outputs = (Get-Content (Join-Path $repo 'cdk.out/outputs.json') -Raw | ConvertFrom-Json).EventPipeline
if (!$outputs.BucketName -or !$outputs.TableName -or !$outputs.QueueUrl) { throw 'Missing CDK deployment outputs' }
$run = [Guid]::NewGuid().ToString('N')
$key = "uploads/smoke-$run.json"
function Get-Job {
  param([string]$Key, [string]$Version)
  $tuple = ConvertTo-Json -InputObject @($outputs.BucketName, $Key, $Version) -Compress
  $hash = [System.Security.Cryptography.SHA256]::Create()
  try { $id = [Convert]::ToHexString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($tuple))).ToLowerInvariant() } finally { $hash.Dispose() }
  $inputPath = Join-Path $repo 'cdk.out/smoke-get.json'
  @{ TableName = $outputs.TableName; Key = @{ id = @{ S = $id } }; ConsistentRead = $true } | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 $inputPath
  for ($attempt = 0; $attempt -lt 24; $attempt++) {
    $result = Invoke-AwsJson -Arguments @('dynamodb', 'get-item', '--cli-input-json', "file://$inputPath")
    if ($result.Item) { return $result.Item }
    Start-Sleep -Seconds 5
  }
  throw "Timed out waiting for result $id"
}
$validPath = Join-Path $repo 'fixtures/valid.json'
$first = Invoke-AwsJson -Arguments @('s3api', 'put-object', '--bucket', $outputs.BucketName, '--key', $key, '--body', $validPath)
$completed = Get-Job -Key $key -Version $first.VersionId
if ($completed.status.S -ne 'completed' -or $completed.sum.N -ne '25' -or $completed.count.N -ne '3') { throw 'Valid job result is incorrect' }
$body = @{ Records = @(@{ eventSource = 'aws:s3'; eventName = 'ObjectCreated:Put'; s3 = @{ bucket = @{ name = $outputs.BucketName }; object = @{ key = $key; versionId = $first.VersionId } } }) } | ConvertTo-Json -Depth 10 -Compress
$sendPath = Join-Path $repo 'cdk.out/smoke-send.json'
@{ QueueUrl = $outputs.QueueUrl; MessageBody = $body } | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 $sendPath
1..3 | ForEach-Object { $null = Invoke-AwsJson -Arguments @('sqs', 'send-message', '--cli-input-json', "file://$sendPath") }
$second = Invoke-AwsJson -Arguments @('s3api', 'put-object', '--bucket', $outputs.BucketName, '--key', $key, '--body', $validPath)
if ($second.VersionId -eq $first.VersionId) { throw 'Overwrite did not create a new version' }
$overwritten = Get-Job -Key $key -Version $second.VersionId
if ($overwritten.status.S -ne 'completed') { throw 'Overwritten version did not complete' }
$rejectKey = "uploads/smoke-$run-rejected.json"
$rejected = Invoke-AwsJson -Arguments @('s3api', 'put-object', '--bucket', $outputs.BucketName, '--key', $rejectKey, '--body', (Join-Path $repo 'fixtures/rejected.json'))
if ((Get-Job -Key $rejectKey -Version $rejected.VersionId).status.S -ne 'rejected') { throw 'Invalid input was not rejected' }
$emptyPath = Join-Path $repo 'cdk.out/smoke-empty.json'
[IO.File]::WriteAllBytes($emptyPath, [byte[]]@())
$emptyKey = "uploads/smoke-$run-empty.json"
$empty = Invoke-AwsJson -Arguments @('s3api', 'put-object', '--bucket', $outputs.BucketName, '--key', $emptyKey, '--body', $emptyPath)
if ((Get-Job -Key $emptyKey -Version $empty.VersionId).status.S -ne 'rejected') { throw 'Empty input was not rejected' }
$stack = Invoke-AwsJson -Arguments @('cloudformation', 'describe-stack-resources', '--stack-name', 'EventPipeline')
$logGroup = ($stack.StackResources | Where-Object { $_.LogicalResourceId -like 'WorkerLogs*' }).PhysicalResourceId
if (!$logGroup) { throw 'Worker log group not found' }
$logPath = Join-Path $repo 'cdk.out/smoke-logs.json'
@{ logGroupName = $logGroup; filterPattern = ('{ $.event = "duplicate" && $.id = "' + $completed.id.S + '" }') } | ConvertTo-Json | Set-Content -Encoding utf8 $logPath
$duplicates = $null
for ($attempt = 0; $attempt -lt 24; $attempt++) {
  $duplicates = Invoke-AwsJson -Arguments @('logs', 'filter-log-events', '--cli-input-json', "file://$logPath")
  if (@($duplicates.events).Count -ge 3) { break }
  Start-Sleep -Seconds 5
}
if (@($duplicates.events).Count -lt 3) { throw 'Three duplicate deliveries were not observed in worker logs' }
$scanPath = Join-Path $repo 'cdk.out/smoke-scan.json'
@{ TableName = $outputs.TableName; ConsistentRead = $true; FilterExpression = '#key = :key'; ExpressionAttributeNames = @{ '#key' = 'key' }; ExpressionAttributeValues = @{ ':key' = @{ S = $key } } } | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 $scanPath
$scan = Invoke-AwsJson -Arguments @('dynamodb', 'scan', '--cli-input-json', "file://$scanPath")
if (@($scan.Items).Count -ne 2) { throw 'Expected exactly two results for two versions after duplicate delivery' }
Write-Output "PASS: valid sum/count, three duplicate messages, overwrite, rejected schema, empty file. Run: $run"
Write-Output 'Smoke objects and four result records remain for inspection; retained storage can incur charges.'

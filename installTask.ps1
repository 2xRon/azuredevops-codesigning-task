param(
    [Parameter(Mandatory)] [string] $organizationUrl,
    [Parameter(Mandatory)] [string] $artifactPath
)

$ErrorActionPreference = 'Stop'
$tfx = Join-Path $PSScriptRoot 'node_modules\tfx-cli\_build\tfx-cli.js'
if (-not (Test-Path -LiteralPath $tfx -PathType Leaf)) {
    throw 'Restore the repository dependencies with npm ci before uploading the task.'
}
if (-not $env:AZURE_DEVOPS_EXT_PAT) {
    throw 'Set AZURE_DEVOPS_EXT_PAT to a secret Azure DevOps token before uploading the task.'
}

node $tfx build tasks upload --service-url $organizationUrl --token $env:AZURE_DEVOPS_EXT_PAT --task-path $artifactPath
if ($LASTEXITCODE -ne 0) {
    throw "Task upload failed with exit code $LASTEXITCODE."
}

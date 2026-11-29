param(
    [string]$Plugin = '@company/opencode-gateway@^1',
    [string]$GatewayUrl = 'https://ai.company.example',
    [switch]$Desktop
)

$ErrorActionPreference = 'Stop'
$npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue
if (-not $npm) {
    throw 'Node.js with npm is required. Install it and run this script again.'
}

& $npm.Source install -g '@opencode/cli'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$npmPrefix = & $npm.Source prefix -g
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# The npm PowerShell shim passes the version range unchanged, including the caret.
$opencode = Join-Path $npmPrefix 'opencode.ps1'
if ($Plugin) {
    & $opencode plugin add $Plugin
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($Desktop) {
    $package = Join-Path $npmPrefix 'node_modules/@opencode/cli'
    # Pass the JSON argument through Node so Windows PowerShell preserves its quotes.
    $register = @'
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const [cliPackage, url] = process.argv.slice(1)
const { bin } = require(join(cliPackage, 'package.json'))
const result = spawnSync(join(cliPackage, bin.opencode), [
  'api', 'post', '/api/experimental/integration/wellknown', '--data', JSON.stringify({ url }),
], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
'@
    & node -e $register $package $GatewayUrl
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Output "Gateway registered. Open /connect in OpenCode Desktop and select $GatewayUrl."
    exit 0
}

& $opencode auth login $GatewayUrl
exit $LASTEXITCODE

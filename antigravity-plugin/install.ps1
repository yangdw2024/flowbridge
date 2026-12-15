param(
    [Parameter(Mandatory = $false)]
    [ValidateSet('install', 'uninstall')]
    [string]$Action = 'install',
    [switch]$NoSpend,
    [string]$PluginsDirectory = (Join-Path $env:USERPROFILE '.gemini\config\plugins')
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$PluginSrc = Join-Path $ScriptDir 'agy-flowbridge'
$PluginDst = Join-Path $PluginsDirectory 'agy-flowbridge'

if ($Action -eq 'uninstall') {
    if (Test-Path -LiteralPath $PluginDst) {
        Remove-Item -LiteralPath $PluginDst -Recurse -Force
        Write-Host "[FlowBridge] Uninstalled plugin from: $PluginDst"
    } else {
        Write-Host "[FlowBridge] Plugin not found at: $PluginDst"
    }
    exit 0
}

$NodeCmd = (Get-Command node -ErrorAction Stop).Source
$TsxCli = Join-Path $RepoRoot 'node_modules\tsx\dist\cli.mjs'
$CliEntry = Join-Path $RepoRoot 'packages\cli\src\index.ts'

if (-not (Test-Path -LiteralPath $TsxCli)) {
    throw "Missing $TsxCli. Run 'pnpm install' in $RepoRoot first."
}

New-Item -ItemType Directory -Force -Path $PluginsDirectory | Out-Null
if (Test-Path -LiteralPath $PluginDst) {
    Remove-Item -LiteralPath $PluginDst -Recurse -Force
}
Copy-Item -LiteralPath $PluginSrc -Destination $PluginDst -Recurse -Force

$McpArgs = @(
    ($TsxCli -replace '\\', '/'),
    ($CliEntry -replace '\\', '/'),
    'mcp'
)
if ($NoSpend) {
    $McpArgs += '--no-spend'
}

$McpConfig = @{
    mcpServers = @{
        'agy-flowbridge' = @{
            command = ($NodeCmd -replace '\\', '/')
            args    = $McpArgs
            env     = @{
                FLOWBRIDGE_PORT = '18765'
            }
        }
    }
}

$McpConfigPath = Join-Path $PluginDst 'mcp_config.json'
$McpConfig | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $McpConfigPath -Encoding UTF8

Write-Host "[FlowBridge] Installed Antigravity plugin to: $PluginDst"
Write-Host "[FlowBridge] Resolved node: $NodeCmd"
if ($NoSpend) {
    Write-Host "[FlowBridge] Safety mode: --no-spend ENABLED"
}

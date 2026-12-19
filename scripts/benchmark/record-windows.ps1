param(
  [Parameter(Mandatory)] [string] $Checkout,
  [Parameter(Mandatory)] [string] $OutputDirectory,
  [string] $Ref = "v0.14.6",
  [ValidateRange(1, 10)] [int] $Trials = 2
)

$ErrorActionPreference = "Stop"
$source = (Resolve-Path -LiteralPath $Checkout).ProviderPath
$output = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $output) { throw "Use a new output directory for each benchmark run." }

Push-Location -LiteralPath $source
try {
  $expected = git rev-parse --verify "${Ref}^{commit}"
  if ($LASTEXITCODE -ne 0) { throw "Benchmark ref cannot be resolved." }
  $head = git rev-parse HEAD
  if ($LASTEXITCODE -ne 0 -or $head -ne $expected) { throw "Checkout does not match $Ref." }
  git symbolic-ref --quiet HEAD | Out-Null
  if ($LASTEXITCODE -ne 1) { throw "Run benchmarks in a detached worktree." }
  $changes = git status --porcelain
  if ($LASTEXITCODE -ne 0 -or $changes) { throw "Run benchmarks in a clean checkout." }
  if (-not (Test-Path -LiteralPath "node_modules")) { throw "Run npm ci in the benchmark checkout first." }

  New-Item -ItemType Directory -Path $output | Out-Null
  $manifest = [ordered]@{
    ref = $Ref
    commit = $head
    startedAtUtc = [DateTime]::UtcNow.ToString("o")
    platform = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber
    cpu = Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors
    memoryBytes = [uint64](Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    gpu = @(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name)
    node = (node --version)
    npm = (npm --version)
    mode = "deterministic fixtures"
    model = @{ id = $null; version = $null; note = "Fixture responses only; no model provider called." }
    trials = $Trials
    runs = @()
  }
  $jobs = @(
    @{ name = "initiative"; command = "npm"; arguments = @("run", "eval:initiative") },
    @{ name = "optimizer"; command = "npm"; arguments = @("run", "test:optimizer") },
    @{ name = "streaming"; command = "npm"; arguments = @("run", "test:e2e", "--", "--reporter=json") }
  )

  $indexer = Join-Path $PSScriptRoot "indexing.cjs"
  $tsx = Join-Path $source "node_modules/tsx/dist/cjs/index.cjs"
  for ($trial = 1; $trial -le $Trials; $trial++) {
    $indexJob = @{ name = "indexing"; command = "node"; arguments = @("--conditions=react-server", "--require", $tsx, $indexer) }
    foreach ($job in @($indexJob) + $jobs) {
      $filename = "trial-$trial-$($job.name).txt"
      $capture = Join-Path $output $filename
      $started = [DateTime]::UtcNow.ToString("o")
      $timer = [Diagnostics.Stopwatch]::StartNew()
      $arguments = $job.arguments
      & $job.command @arguments *> $capture
      $code = $LASTEXITCODE
      $timer.Stop()
      $manifest.runs += [ordered]@{
        trial = $trial
        workload = $job.name
        startedAtUtc = $started
        elapsedMs = $timer.ElapsedMilliseconds
        exitCode = $code
        rawOutput = $filename
      }
      $manifest | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $output "manifest.json") -Encoding utf8
      Write-Output "$trial $($job.name) ${code} $($timer.ElapsedMilliseconds)ms"
    }
  }
  $finalHead = git rev-parse HEAD
  if ($LASTEXITCODE -ne 0 -or $finalHead -ne $head) { throw "Benchmark commit changed during capture." }
  $changes = git status --porcelain
  if ($LASTEXITCODE -ne 0 -or $changes) { throw "Benchmark checkout changed during capture." }
  if ($manifest.runs | Where-Object exitCode -ne 0) { throw "One or more benchmark workloads failed. See the raw outputs." }
} finally {
  Pop-Location
}

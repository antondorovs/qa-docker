$ErrorActionPreference = 'Stop'

$projectDirectory = Split-Path -Parent $PSScriptRoot
$powerShell = (Get-Process -Id $PID).Path
$testDirectory = Join-Path ([IO.Path]::GetTempPath()) ('runner checks ' + [Guid]::NewGuid())
$originalEnvironment = @{}

foreach ($name in @('PATH', 'UP_EXIT', 'DOWN_EXIT', 'CALL_LOG')) {
    $originalEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

New-Item -ItemType Directory -Path $testDirectory | Out-Null

try {
    @'
@echo off
echo(%CD%^|%*>>"%CALL_LOG%"
if "%1 %2"=="compose up" exit /b %UP_EXIT%
if "%1 %2"=="compose down" exit /b %DOWN_EXIT%
if "%1 %2 %3 %4"=="compose -f compose.yaml config" exit /b %UP_EXIT%
if "%1 %2 %3 %4 %5 %6"=="compose -f compose.yaml -f compose.debug.yaml config" exit /b %DOWN_EXIT%
exit /b 99
'@ | Set-Content -LiteralPath (Join-Path $testDirectory 'docker.cmd') -Encoding Ascii

    $env:PATH = $testDirectory + [IO.Path]::PathSeparator + $env:PATH
    $env:CALL_LOG = Join-Path $testDirectory 'calls'

    foreach ($case in @(
        @{ Up = 0; Down = 0; Expected = 0 },
        @{ Up = 7; Down = 0; Expected = 7 },
        @{ Up = 0; Down = 9; Expected = 9 },
        @{ Up = 7; Down = 9; Expected = 7 },
        @{ Up = 0; Down = 0; Expected = 0; NativeErrors = $true },
        @{ Up = 7; Down = 0; Expected = 7; NativeErrors = $true },
        @{ Up = 0; Down = 9; Expected = 9; NativeErrors = $true },
        @{ Up = 7; Down = 9; Expected = 7; NativeErrors = $true },
        @{ Up = 0; Down = 0; Expected = 0; Validate = $true },
        @{ Up = 7; Down = 0; Expected = 7; Validate = $true },
        @{ Up = 0; Down = 9; Expected = 9; Validate = $true },
        @{ Up = 7; Down = 9; Expected = 7; Validate = $true },
        @{ Up = 7; Down = 9; Expected = 7; NativeErrors = $true; Validate = $true },
        @{ Up = 7; Down = 0; Expected = 7; NativeErrors = $true; Validate = $true },
        @{ Up = 0; Down = 0; Expected = 0; NativeErrors = $true; Validate = $true },
        @{ Up = 0; Down = 9; Expected = 9; NativeErrors = $true; Validate = $true }
    )) {
        $env:UP_EXIT = [string]$case.Up
        $env:DOWN_EXIT = [string]$case.Down
        Set-Content -LiteralPath $env:CALL_LOG -Value '' -NoNewline

        Push-Location -LiteralPath $testDirectory
        try {
            $scriptName = if ($case.Validate) { 'validate-compose.ps1' } else { 'run-tests.ps1' }
            $runner = Join-Path $PSScriptRoot $scriptName
            $command = @(
                '$ErrorActionPreference = ''Stop''',
                '$ProgressPreference = ''SilentlyContinue''',
                ('$PSNativeCommandUseErrorActionPreference = ${0}' -f ([bool]$case.NativeErrors).ToString().ToLowerInvariant()),
                ("& '{0}'" -f $runner.Replace("'", "''")),
                'exit $LASTEXITCODE'
            ) -join "`n"
            $encodedCommand = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
            & $powerShell -NoProfile -ExecutionPolicy Bypass -OutputFormat Text -EncodedCommand $encodedCommand
            $actualExit = $LASTEXITCODE
        }
        finally {
            Pop-Location
        }

        if ($actualExit -ne $case.Expected) {
            throw "$scriptName up=$($case.Up) down=$($case.Down) nativeErrors=$([bool]$case.NativeErrors): expected exit $($case.Expected), got $actualExit"
        }

        $expectedCalls = if ($case.Validate) {
            @(
                "$projectDirectory|compose -f compose.yaml config --quiet"
                if ($case.Up -eq 0) {
                    "$projectDirectory|compose -f compose.yaml -f compose.debug.yaml config --quiet"
                }
            )
        } else {
            @(
                "$projectDirectory|compose up --build --abort-on-container-exit --exit-code-from tests",
                "$projectDirectory|compose down --remove-orphans"
            )
        }
        $actualCalls = @(Get-Content -LiteralPath $env:CALL_LOG)
        if (($actualCalls -join "`n") -cne ($expectedCalls -join "`n")) {
            throw "Unexpected Docker commands or working directory: $($actualCalls -join '; ')"
        }
    }

    foreach ($preference in @('Continue', 'Stop')) {
        $runner = Join-Path $PSScriptRoot 'run-tests.ps1'
        $command = @(
            '$env:PATH = ''''',
            ('$ErrorActionPreference = ''{0}''' -f $preference),
            '$global:LASTEXITCODE = 0',
            ("& '{0}'" -f $runner.Replace("'", "''")),
            'exit $LASTEXITCODE'
        ) -join "`n"
        $encodedCommand = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
        $previousPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            & $powerShell -NoProfile -ExecutionPolicy Bypass -OutputFormat Text -EncodedCommand $encodedCommand 2>&1 | Out-Null
            $actualExit = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $previousPreference
        }
        if ($actualExit -ne 1) {
            throw "Missing Docker with error preference ${preference}: expected exit 1, got $actualExit"
        }
    }

    Write-Output 'PowerShell runner and validator checks passed.'
}
finally {
    foreach ($name in $originalEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name], 'Process')
    }
    foreach ($name in @('docker.cmd', 'calls')) {
        $path = Join-Path $testDirectory $name
        if (Test-Path -LiteralPath $path) {
            Remove-Item -LiteralPath $path
        }
    }
    Remove-Item -LiteralPath $testDirectory
}

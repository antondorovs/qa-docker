$testExitCode = 0

# Handle Docker exit codes explicitly, including when the caller enables native errors.
$PSNativeCommandUseErrorActionPreference = $false

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Error 'Docker command is unavailable. Install Docker and add it to PATH.' -ErrorAction Continue
    exit 1
}

Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)

try {
    docker compose up --build --abort-on-container-exit --exit-code-from tests
    $testExitCode = $LASTEXITCODE
}
finally {
    try {
        docker compose down --remove-orphans

        if ($testExitCode -eq 0 -and $LASTEXITCODE -ne 0) {
            $testExitCode = $LASTEXITCODE
        }
    }
    finally {
        Pop-Location
    }
}

exit $testExitCode

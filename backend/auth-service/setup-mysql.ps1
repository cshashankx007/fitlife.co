$ErrorActionPreference = "Stop"

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$envPath = Join-Path $projectRoot ".env"
if (-not (Test-Path $envPath)) {
  throw "The project .env file is missing. Create it from .env.example first."
}

$securePassword = Read-Host "Enter the local MySQL administrator password" -AsSecureString
if ($securePassword.Length -eq 0) {
  $securePassword.Dispose()
  throw "The MySQL administrator password cannot be empty."
}

$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $adminPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  $securePassword.Dispose()
}

$env:FITLIFE_MYSQL_ADMIN_PASSWORD = $adminPassword
try {
  & node (Join-Path $PSScriptRoot "setup-mysql.js")
  $setupExitCode = $LASTEXITCODE
} finally {
  Remove-Item Env:\FITLIFE_MYSQL_ADMIN_PASSWORD -ErrorAction SilentlyContinue
  $adminPassword = $null
}

if ($setupExitCode -ne 0) {
  throw "MySQL setup failed. Check the reported error code and verify the local administrator password."
}

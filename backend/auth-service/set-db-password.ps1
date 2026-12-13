$ErrorActionPreference = "Stop"

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$envPath = Join-Path $projectRoot ".env"
$examplePath = Join-Path $projectRoot ".env.example"

if (-not (Test-Path $envPath)) {
  if (-not (Test-Path $examplePath)) {
    throw "Neither .env nor .env.example was found in the project root."
  }
  Copy-Item -Path $examplePath -Destination $envPath
}

$securePassword = Read-Host "Enter the MySQL password for FITLIFE user fitlife_app" -AsSecureString
if ($securePassword.Length -lt 16) {
  $securePassword.Dispose()
  throw "Use a password with at least 16 characters."
}

$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  $securePassword.Dispose()
}

if ($password -match "[\r\n']") {
  $password = $null
  throw "The password cannot contain a newline or single quote. Choose another strong password."
}

$escapedPassword = $password.Replace("\", "\\").Replace('"', '\"')
$replacement = 'DB_PASSWORD="' + $escapedPassword + '"'
$lines = [System.IO.File]::ReadAllLines($envPath)
$updatedLines = New-Object System.Collections.Generic.List[string]
$foundPassword = $false

foreach ($line in $lines) {
  if ($line.StartsWith("DB_PASSWORD=")) {
    $updatedLines.Add($replacement)
    $foundPassword = $true
  } else {
    $updatedLines.Add($line)
  }
}

if (-not $foundPassword) {
  $updatedLines.Add($replacement)
}

[System.IO.File]::WriteAllLines(
  $envPath,
  $updatedLines.ToArray(),
  [System.Text.UTF8Encoding]::new($false)
)
$password = $null
$escapedPassword = $null

Write-Output "Saved the MySQL app-user password to the local .env file. The value was not displayed."

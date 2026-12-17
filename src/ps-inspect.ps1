$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {}

try {
  $code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:POTATO_CHECK_B64))
  $tokens = $null
  $parseErrors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($code, [ref]$tokens, [ref]$parseErrors)
  $errors = @()
  foreach ($e in $parseErrors) { $errors += $e.Message }
  $commands = @()
  if ($errors.Count -eq 0) {
    $found = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true)
    foreach ($c in $found) {
      $name = $c.GetCommandName()
      if (-not $name) { continue }
      $argList = @()
      for ($i = 1; $i -lt $c.CommandElements.Count; $i++) {
        $el = $c.CommandElements[$i]
        $value = $null
        $isConst = $false
        try {
          $value = $el.SafeGetValue()
          if ($null -ne $value) { $isConst = $true }
        } catch {}
        if ($isConst -and $value -is [string]) { $argList += [string]$value }
        else { $argList += $el.Extent.Text }
      }
      $commands += @{ name = [string]$name; args = $argList; text = $c.Extent.Text }
    }
  }
  @{ valid = ($errors.Count -eq 0); errors = $errors; commands = $commands } | ConvertTo-Json -Depth 6 -Compress
} catch {
  @{ valid = $false; errors = @($_.Exception.Message); commands = @() } | ConvertTo-Json -Depth 6 -Compress
  exit 1
}

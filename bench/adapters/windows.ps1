# Starts the Windows adapter's native helper (windows.cs) on the named pipe given as the
# first argument. PowerShell is here only to compile the C# with no SDK installed, and to
# take screenshots, which System.Drawing makes short.
param([Parameter(Mandatory)] [string] $Pipe)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'windows.cs')
Add-Type -AssemblyName System.Drawing

$fallback = [Func[string, string]] {
    param($request)
    $op, $rest = $request -split ' ', 2
    if ($op -ne 'shot') { throw "unknown request $op" }
    # shot X Y W H FILE: the screen's pixels there, which are the window's while it is on top.
    $x, $y, $w, $h, $file = $rest -split ' ', 5
    $bmp = [System.Drawing.Bitmap]::new([int]$w, [int]$h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen([int]$x, [int]$y, 0, 0, $bmp.Size)
    $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    'true'
}
[BenchHelper]::Serve($Pipe, $fallback)

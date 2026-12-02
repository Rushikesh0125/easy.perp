# Captures the core journey with headless Edge. Needs the local server on :8737
# (python -m http.server 8737 --directory prototype). Usage: .\capture.ps1 [-Only name]
param([string]$Only = "")
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$out = Join-Path $PSScriptRoot "screenshots"
New-Item -ItemType Directory -Force $out | Out-Null
$shots = @(
  @("desktop-01-draw-invite", "", 1440, 900),
  @("desktop-02-drawn-preview", "drawn", 1440, 900),
  @("desktop-03-confirm", "order", 1440, 900),
  @("desktop-04-filling", "filling", 1440, 900),
  @("desktop-05-position", "pos", 1440, 900),
  @("desktop-06-receipt", "receipt", 1440, 900),
  @("desktop-07-practice-result", "pracdone", 1440, 900),
  @("desktop-08-onboarding-funds", "onb2", 1440, 900),
  @("desktop-09-light-drawn", "light,drawn", 1440, 900),
  @("desktop-10-quickpick", "quick", 1440, 900),
  @("mobile390-01-draw-invite", "phone,", 500, 900),
  @("mobile390-02-drawn-peek", "phone,drawn", 500, 900),
  @("mobile390-03-sheet-open", "phone,drawn,sheet", 500, 900),
  @("mobile390-04-position", "phone,pos", 500, 900),
  @("mobile390-05-receipt", "phone,receipt", 500, 900),
  @("mobile390-06-practice", "phone,pracdone", 500, 900),
  @("mobile390-07-light-drawn", "phone,light,drawn", 500, 900),
  @("mobile360-01-drawn", "phone360,drawn", 500, 830),
  @("mobile360-02-updown", "phone360,updown", 500, 830)
)
foreach ($s in $shots) {
  if ($Only -and $s[0] -ne $Only) { continue }
  $file = Join-Path $out ($s[0] + ".png")
  $url = "http://127.0.0.1:8737/_dev.html#shot=" + $(if ($s[1]) { $s[1] } else { "none" })
  Start-Process $edge -ArgumentList "--headless=new","--disable-gpu","--hide-scrollbars","--virtual-time-budget=5000","--window-size=$($s[2]),$($s[3])","--screenshot=$file",$url -Wait
}
Get-ChildItem $out | Select-Object Name, Length

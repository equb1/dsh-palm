# Generate xiaoji juggling / sweeping sprite sheets from the base working pose.
# The base art is a single 512x512 PNG. We keep the character and add the
# action props in the same palette / line weight, then lay two frames side by
# side so PetCanvas can animate them.
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot)
)

Add-Type -AssemblyName System.Drawing

$petDir = Join-Path $Root 'app\assets\pets\xiaoji'
$basePath = Join-Path $petDir 'working.png'

$navy = [System.Drawing.Color]::FromArgb(255, 30, 52, 66)
$blue = [System.Drawing.Color]::FromArgb(255, 37, 86, 153)
$blueLight = [System.Drawing.Color]::FromArgb(255, 49, 104, 194)
$cream = [System.Drawing.Color]::FromArgb(255, 241, 236, 216)
$amber = [System.Drawing.Color]::FromArgb(255, 201, 154, 85)
$dust = [System.Drawing.Color]::FromArgb(190, 201, 216, 232)
$trail = [System.Drawing.Color]::FromArgb(200, 127, 166, 224)

function New-RoundedPath {
  param([float]$X, [float]$Y, [float]$W, [float]$H, [float]$R)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $R * 2
  $path.AddArc($X, $Y, $d, $d, 180, 90)
  $path.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
  $path.AddArc($X + $W - $d, $Y + $H - $d, $d, $d, 0, 90)
  $path.AddArc($X, $Y + $H - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-TopRoundedPath {
  param([float]$X, [float]$Y, [float]$W, [float]$H, [float]$R)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $R * 2
  $path.AddArc($X, $Y, $d, $d, 180, 90)
  $path.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
  $path.AddLine($X + $W, $Y + $H, $X, $Y + $H)
  $path.CloseFigure()
  return $path
}

function Draw-TaskCard {
  param(
    [System.Drawing.Graphics]$G,
    [float]$Cx,
    [float]$Cy,
    [float]$Angle,
    [float]$W = 88,
    [float]$H = 74
  )
  $state = $G.Save()
  $G.TranslateTransform($Cx, $Cy)
  $G.RotateTransform($Angle)
  $x = -$W / 2
  $y = -$H / 2
  $outline = New-Object System.Drawing.Pen($navy, 6)
  $outline.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

  $body = New-RoundedPath $x $y $W $H 9
  $G.FillPath((New-Object System.Drawing.SolidBrush($cream)), $body)
  $header = New-TopRoundedPath $x $y $W 20 9
  $G.FillPath((New-Object System.Drawing.SolidBrush($blue)), $header)
  $G.DrawPath($outline, $body)

  $dotBrush = New-Object System.Drawing.SolidBrush($navy)
  foreach ($dx in 10, 18, 26) {
    $G.FillEllipse($dotBrush, $x + $dx, $y + 7, 4, 4)
  }

  $linePen = New-Object System.Drawing.Pen($navy, 3.4)
  $linePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $linePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $G.DrawLine($linePen, $x + 30, $y + 32, $x + $W - 12, $y + 32)
  $G.DrawLine($linePen, $x + 30, $y + 43, $x + $W - 20, $y + 43)
  $G.DrawLine($linePen, $x + 12, $y + 55, $x + $W - 24, $y + 55)

  $thumb = New-RoundedPath ($x + 11) ($y + 29) 15 15 3
  $G.DrawPath((New-Object System.Drawing.Pen($navy, 3)), $thumb)

  $G.Restore($state)
  $body.Dispose(); $header.Dispose(); $outline.Dispose(); $dotBrush.Dispose(); $linePen.Dispose(); $thumb.Dispose()
}

function Draw-Star {
  param([System.Drawing.Graphics]$G, [float]$X, [float]$Y, [float]$R, [System.Drawing.Color]$Color)
  $pen = New-Object System.Drawing.Pen($Color, 4)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $G.DrawLine($pen, $X - $R, $Y, $X + $R, $Y)
  $G.DrawLine($pen, $X, $Y - $R, $X, $Y + $R)
  $pen.Dispose()
}

function Draw-JugglingFrame {
  param([System.Drawing.Bitmap]$Base, [int]$Frame)
  $sheet = New-Object System.Drawing.Bitmap(512, 512, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($sheet)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($Base, 0, 0, 512, 512)

  $trailPen = New-Object System.Drawing.Pen($trail, 4)
  $trailPen.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
  $trailPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawArc($trailPen, 140, 18, 250, 150, 185, 170)
  $g.DrawArc($trailPen, 155, 38, 220, 120, 195, 150)
  $trailPen.Dispose()

  if ($Frame -eq 0) {
    Draw-TaskCard $g 186 92 -14
    Draw-TaskCard $g 264 62 5
    Draw-TaskCard $g 342 100 17
    Draw-Star $g 148 128 8 ([System.Drawing.Color]::FromArgb(230, 224, 176, 74))
    Draw-Star $g 382 128 8 ([System.Drawing.Color]::FromArgb(230, 224, 176, 74))
    Draw-Star $g 258 24 7 ([System.Drawing.Color]::FromArgb(230, 224, 176, 74))
  } else {
    Draw-TaskCard $g 194 120 9
    Draw-TaskCard $g 266 84 -7
    Draw-TaskCard $g 334 66 -17
    Draw-Star $g 156 80 8 ([System.Drawing.Color]::FromArgb(230, 224, 176, 74))
    Draw-Star $g 372 100 8 ([System.Drawing.Color]::FromArgb(230, 224, 176, 74))
    Draw-Star $g 250 40 7 ([System.Drawing.Color]::FromArgb(230, 224, 176, 74))
  }
  $g.Dispose()
  return $sheet
}

function Draw-Broom {
  param([System.Drawing.Graphics]$G, [float]$Angle, [float]$Dx, [float]$Dy)
  $state = $G.Save()
  $G.TranslateTransform(410 + $Dx, 400 + $Dy)
  $G.RotateTransform($Angle)
  $G.TranslateTransform(-410, -400)

  $handleOutline = New-Object System.Drawing.Pen($navy, 21)
  $handleOutline.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $handleOutline.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $handle = New-Object System.Drawing.Pen($amber, 11)
  $handle.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $handle.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $G.DrawLine($handleOutline, 476, 244, 404, 404)
  $G.DrawLine($handle, 476, 244, 404, 404)

  $head = New-Object System.Drawing.Drawing2D.GraphicsPath
  $head.AddPolygon([System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(378, 396),
    [System.Drawing.PointF]::new(430, 390),
    [System.Drawing.PointF]::new(460, 456),
    [System.Drawing.PointF]::new(386, 480)
  ))
  $headBrush = New-Object System.Drawing.SolidBrush($blue)
  $G.FillPath($headBrush, $head)
  $headPen = New-Object System.Drawing.Pen($navy, 7)
  $headPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $G.DrawPath($headPen, $head)

  $bandOutline = New-Object System.Drawing.Pen($navy, 13)
  $bandOutline.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $bandOutline.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $band = New-Object System.Drawing.Pen($cream, 7)
  $band.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $band.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $G.DrawLine($bandOutline, 379, 402, 431, 396)
  $G.DrawLine($band, 379, 402, 431, 396)

  $bristle = New-Object System.Drawing.Pen($navy, 3)
  foreach ($i in 0..4) {
    $t = $i / 4
    $x1 = 384 + (46 * $t)
    $y1 = 412 + (2 * $t)
    $x2 = 392 + (58 * $t)
    $y2 = 474 + (2 * $t)
    $G.DrawLine($bristle, $x1, $y1, $x2, $y2)
  }

  $G.Restore($state)
  $handleOutline.Dispose(); $handle.Dispose(); $head.Dispose(); $headBrush.Dispose(); $headPen.Dispose()
  $bandOutline.Dispose(); $band.Dispose(); $bristle.Dispose()
}

function Draw-SweepingFrame {
  param([System.Drawing.Bitmap]$Base, [int]$Frame)
  $sheet = New-Object System.Drawing.Bitmap(512, 512, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($sheet)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($Base, 0, 0, 512, 512)

  $dustBrush = New-Object System.Drawing.SolidBrush($dust)
  if ($Frame -eq 0) {
    Draw-Broom $g 0 0 0
    $g.FillEllipse($dustBrush, 286, 438, 34, 26)
    $g.FillEllipse($dustBrush, 316, 458, 24, 20)
    $g.FillEllipse($dustBrush, 258, 466, 22, 18)
    $g.FillEllipse($dustBrush, 330, 432, 16, 14)
  } else {
    Draw-Broom $g 4 -6 -4
    $g.FillEllipse($dustBrush, 296, 430, 38, 28)
    $g.FillEllipse($dustBrush, 330, 452, 26, 22)
    $g.FillEllipse($dustBrush, 266, 458, 24, 20)
    $g.FillEllipse($dustBrush, 342, 424, 16, 14)
  }
  $dustBrush.Dispose()

  $motion = New-Object System.Drawing.Pen($trail, 3)
  $motion.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dot
  $motion.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $motion.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  if ($Frame -eq 0) {
    $g.DrawArc($motion, 238, 414, 90, 60, 210, 100)
    Draw-Star $g 242 430 6 ([System.Drawing.Color]::FromArgb(220, 224, 176, 74))
  } else {
    $g.DrawArc($motion, 248, 404, 96, 64, 205, 105)
    Draw-Star $g 252 420 6 ([System.Drawing.Color]::FromArgb(220, 224, 176, 74))
  }
  $motion.Dispose()
  $g.Dispose()
  return $sheet
}

$base = [System.Drawing.Bitmap]::FromFile($basePath)
try {
  $j0 = Draw-JugglingFrame $base 0
  $j1 = Draw-JugglingFrame $base 1
  $juggling = New-Object System.Drawing.Bitmap(1024, 512, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $jg = [System.Drawing.Graphics]::FromImage($juggling)
  $jg.DrawImage($j0, 0, 0)
  $jg.DrawImage($j1, 512, 0)
  $jg.Dispose()
  $juggling.Save((Join-Path $petDir 'juggling.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $juggling.Dispose(); $j0.Dispose(); $j1.Dispose()

  $s0 = Draw-SweepingFrame $base 0
  $s1 = Draw-SweepingFrame $base 1
  $sweeping = New-Object System.Drawing.Bitmap(1024, 512, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $sg = [System.Drawing.Graphics]::FromImage($sweeping)
  $sg.DrawImage($s0, 0, 0)
  $sg.DrawImage($s1, 512, 0)
  $sg.Dispose()
  $sweeping.Save((Join-Path $petDir 'sweeping.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $sweeping.Dispose(); $s0.Dispose(); $s1.Dispose()
} finally {
  $base.Dispose()
}

Write-Host 'xiaoji action sheets written'

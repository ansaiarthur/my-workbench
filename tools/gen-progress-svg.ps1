# 生成开发进度图 SVG（纯手写，无依赖）
$ErrorActionPreference = 'Stop'

$commits = @(
  @{ h='8a2d098'; date='12/04 22:52'; msg='初始化项目';            lines=2789; tag='起点';      stage=0 },
  @{ h='fc11ce0'; date='12/04 23:12'; msg='探针移入 tools/';        lines=2789; tag='';         stage=0 },
  @{ h='ef3f057'; date='12/04 23:22'; msg='推送踩坑文档';           lines=2789; tag='';         stage=0 },
  @{ h='fb3c391'; date='12/04 23:51'; msg='复习①存储v2+调度';      lines=3474; tag='stage1-done';   stage=1 },
  @{ h='deec7df'; date='12/05 09:15'; msg='复习②卡片生成+按书';    lines=4123; tag='stage2-done';   stage=2 },
  @{ h='ddf5620'; date='12/05 13:39'; msg='陪读A会话+策略表';       lines=4880; tag='stage3a-done';  stage=3 },
  @{ h='b3ce709'; date='12/05 16:47'; msg='陪读B原文定位+高亮';     lines=5305; tag='stage3b-done';  stage=3 },
  @{ h='2f7b3bb'; date='12/05 18:05'; msg='陪读开关';               lines=5331; tag='';         stage=4 },
  @{ h='6d612d4'; date='12/05 19:28'; msg='一键启动脚本';           lines=5331; tag='';         stage=4 },
  @{ h='f09187e'; date='12/05 19:31'; msg='修复bookId缺失';         lines=5346; tag='v0.3-trial';     stage=4 },
  @{ h='1e7c74a'; date='12/05 20:28'; msg='不考具体数字';           lines=5437; tag='';         stage=4 },
  @{ h='4eefaf9'; date='12/05 21:22'; msg='卡片管理';               lines=6220; tag='v0.4-card';     stage=5 },
  @{ h='f93e601'; date='12/05 21:45'; msg='书架封面网格';           lines=6305; tag='v0.5-shelf';     stage=6 }
)

# 画布（加高底部，给斜排标签与标签徽章留足空间）
$W = 1600; $H = 940
$padL = 130; $padR = 90; $padT = 120
$plotH = 560
$axisY = $padT + $plotH

$minY = 2500; $maxY = 6600
$plotW = $W - $padL - $padR
$scaleY = { param($v) $padT + $plotH - (($v - $minY) / ($maxY - $minY)) * $plotH }
$n = $commits.Count
$scaleX = { param($i) $padL + ($i / ($n - 1)) * $plotW }

$stageColors = @{
  0 = '#9A958C'; 1 = '#5F8F71'; 2 = '#4A6F8A'; 3 = '#8B6FA8'
  4 = '#B98A4B'; 5 = '#B4655E'; 6 = '#3F7A6E'
}

$sb = New-Object System.Text.StringBuilder
function Add([string]$s) { [void]$sb.AppendLine($s) }

Add '<?xml version="1.0" encoding="UTF-8"?>'
Add "<svg xmlns='http://www.w3.org/2000/svg' width='$W' height='$H' viewBox='0 0 $W $H' font-family='-apple-system,BlinkMacSystemFont,Segoe UI,Microsoft YaHei,sans-serif'>"
Add '<defs>'
Add '  <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">'
Add '    <stop offset="0%" stop-color="#4A6F8A" stop-opacity="0.28"/>'
Add '    <stop offset="100%" stop-color="#4A6F8A" stop-opacity="0.02"/>'
Add '  </linearGradient>'
Add '</defs>'
Add "<rect width='$W' height='$H' fill='#FAF9F7'/>"

# 标题
Add "<text x='$padL' y='52' font-size='26' font-weight='700' fill='#33312E'>my-workbench 开发进度图</text>"
Add "<text x='$padL' y='80' font-size='14' fill='#6B675F'>14 个提交 · 2026-12-04 22:52 → 2026-12-05 21:45 · 业务代码 2789 → 6305 行</text>"
Add "<text x='$($W - $padR)' y='52' font-size='13' fill='#9A958C' text-anchor='end'>数据来源：git log</text>"

# 网格与 Y 轴
$yTicks = @(3000, 4000, 5000, 6000)
foreach ($t in $yTicks) {
  $y = & $scaleY $t
  Add "<line x1='$padL' y1='$([math]::Round($y,1))' x2='$($padL + $plotW)' y2='$([math]::Round($y,1))' stroke='#E8E5DF' stroke-width='1' stroke-dasharray='3,3'/>"
  Add "<text x='$($padL - 14)' y='$([math]::Round($y + 4,1))' font-size='12' fill='#9A958C' text-anchor='end'>$t</text>"
}
Add "<text x='$($padL - 14)' y='$($padT - 22)' font-size='12' fill='#6B675F' text-anchor='end'>业务代码行数</text>"

# 面积填充 + 折线
$pts = @()
for ($i = 0; $i -lt $n; $i++) {
  $x = & $scaleX $i
  $y = & $scaleY $commits[$i].lines
  $pts += ,@($x, $y)
}
$area = "M $([math]::Round($pts[0][0],1)) $([math]::Round($padT + $plotH,1)) "
foreach ($p in $pts) { $area += "L $([math]::Round($p[0],1)) $([math]::Round($p[1],1)) " }
$area += "L $([math]::Round($pts[-1][0],1)) $([math]::Round($padT + $plotH,1)) Z"
Add "<path d='$area' fill='url(#areaGrad)'/>"

$poly = ($pts | ForEach-Object { "$([math]::Round($_[0],1)),$([math]::Round($_[1],1))" }) -join ' '
Add "<polyline points='$poly' fill='none' stroke='#4A6F8A' stroke-width='2.5' stroke-linejoin='round'/>"

# 数据点与标注
for ($i = 0; $i -lt $n; $i++) {
  $c = $commits[$i]
  $x = & $scaleX $i
  $y = & $scaleY $c.lines
  $col = $stageColors[$c.stage]
  $xr = [math]::Round($x, 1); $yr = [math]::Round($y, 1)
  Add "<circle cx='$xr' cy='$yr' r='5.5' fill='$col' stroke='#FAF9F7' stroke-width='2'/>"
  # 行数标注（交替上下，避免重叠）
  $ly = if ($i % 2 -eq 0) { $yr - 14 } else { $yr + 20 }
  Add "<text x='$xr' y='$([math]::Round($ly,1))' font-size='11' fill='#6B675F' text-anchor='middle' font-weight='600'>$($c.lines)</text>"
}

# X 轴时间线
$axisY = $padT + $plotH
Add "<line x1='$padL' y1='$axisY' x2='$($padL + $plotW)' y2='$axisY' stroke='#DAD6CE' stroke-width='1.5'/>"
for ($i = 0; $i -lt $n; $i++) {
  $x = [math]::Round((& $scaleX $i), 1)
  Add "<line x1='$x' y1='$axisY' x2='$x' y2='$($axisY + 6)' stroke='#DAD6CE' stroke-width='1.5'/>"
}

# 底部：提交标签（斜排避免重叠）
# 最后一个点的标签往左偏，避免被右边界截断
for ($i = 0; $i -lt $n; $i++) {
  $c = $commits[$i]
  $x = [math]::Round((& $scaleX $i), 1)
  $col = $stageColors[$c.stage]
  # 末尾 2 个标签左移，其余右移
  $tx = if ($i -ge $n - 2) { $x - 150 } else { $x + 6 }
  $ty = $axisY + 26
  Add "<g transform='translate($tx,$ty) rotate(-40)'>"
  Add "  <text x='0' y='0' font-size='11' fill='#33312E'>$($c.msg)</text>"
  Add "  <text x='0' y='13' font-size='10' fill='#9A958C'>$($c.h) · $($c.date)</text>"
  Add "</g>"
}

# 标签徽章单独一行（在斜排标签下方），水平排布避免与斜标签打架
$tagY = $axisY + 150
$tagItems = @()
for ($i = 0; $i -lt $n; $i++) { if ($commits[$i].tag) { $tagItems += ,@($i, $commits[$i]) } }
$tagX = $padL
foreach ($it in $tagItems) {
  $i = $it[0]; $c = $it[1]
  $col = $stageColors[$c.stage]
  $tw = [math]::Round(8 + $c.tag.Length * 6.6, 1)
  Add "<rect x='$tagX' y='$tagY' width='$tw' height='19' rx='9.5' fill='$col' opacity='0.15'/>"
  Add "<text x='$([math]::Round($tagX + $tw/2,1))' y='$($tagY + 13)' font-size='10.5' fill='$col' text-anchor='middle' font-weight='600'>$($c.tag)</text>"
  $tagX += $tw + 14
}

# 图例（放到最底部，独立一行）
$legendY = $H - 34
$legendX = $padL
$legend = @(
  @{ c=$stageColors[0]; t='工程整理' },
  @{ c=$stageColors[1]; t='复习①' },
  @{ c=$stageColors[2]; t='复习②' },
  @{ c=$stageColors[3]; t='陪读A/B' },
  @{ c=$stageColors[4]; t='试用修复' },
  @{ c=$stageColors[5]; t='卡片管理' },
  @{ c=$stageColors[6]; t='书架改造' }
)
Add "<text x='$($padL - 14)' y='$legendY' font-size='11' fill='#9A958C' text-anchor='end'>图例</text>"
foreach ($l in $legend) {
  Add "<circle cx='$legendX' cy='$($legendY - 4)' r='5' fill='$($l.c)'/>"
  Add "<text x='$($legendX + 11)' y='$legendY' font-size='11.5' fill='#6B675F'>$($l.t)</text>"
  $legendX += 20 + $l.t.Length * 12.5
}

Add '</svg>'

$out = Join-Path (Get-Location) 'docs\progress-chart.svg'
[System.IO.File]::WriteAllText($out, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Output ("已生成: " + $out)
Write-Output ("大小: " + [math]::Round((Get-Item $out).Length / 1KB, 1) + " KB")

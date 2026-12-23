# The progress window shown while the Hub is replaced with a new version. It never takes the focus. It reads the step from
# the status file the installer writes, and closes itself when the update is done or the installer is gone.
param([string]$Status, [int]$Installer = 0)
Add-Type -AssemblyName PresentationFramework
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  Title="Updating Claude Hub" Width="420" Height="132" WindowStartupLocation="CenterScreen" WindowStyle="None" ResizeMode="NoResize"
  AllowsTransparency="True" Background="Transparent" Topmost="True" ShowActivated="False">
  <Border CornerRadius="12" Background="#0f2026" BorderBrush="#2c4a52" BorderThickness="1" Padding="22,18">
    <StackPanel>
      <TextBlock Text="Updating Claude Hub" Foreground="#f1efe9" FontSize="16" FontWeight="SemiBold" FontFamily="Segoe UI"/>
      <TextBlock x:Name="step" Text="Getting ready" Foreground="#9fc2c4" FontSize="12.5" Margin="0,6,0,12" FontFamily="Segoe UI" TextTrimming="CharacterEllipsis"/>
      <Grid>
        <ProgressBar x:Name="bar" Height="8" Minimum="0" Maximum="100" Foreground="#3fd0c9" Background="#1b343b" BorderThickness="0"/>
      </Grid>
      <TextBlock x:Name="pct" Text="0%" Foreground="#6f8f94" FontSize="11" HorizontalAlignment="Right" Margin="0,6,0,0" FontFamily="Segoe UI"/>
    </StackPanel>
  </Border>
</Window>
'@
$w = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
$step = $w.FindName('step'); $bar = $w.FindName('bar'); $pct = $w.FindName('pct')
$script:endAt = $null; $born = Get-Date
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(200)
$timer.Add_Tick({
  try {
    $j = Get-Content -Raw -LiteralPath $Status -ErrorAction Stop | ConvertFrom-Json
    $step.Text = [string]$j.text; $bar.Value = [double]$j.pct; $pct.Text = ('{0}%' -f [int]$j.pct)
    if ($j.done -and -not $script:endAt) { $script:endAt = (Get-Date).AddSeconds($(if ($j.failed) { 12 } else { 2 })) }
  } catch {}
  if ($Installer -and -not $script:endAt -and -not (Get-Process -Id $Installer -ErrorAction SilentlyContinue)) { $script:endAt = (Get-Date).AddSeconds(2) }
  if (($script:endAt -and (Get-Date) -gt $script:endAt) -or ((Get-Date) - $born).TotalMinutes -gt 5) { $timer.Stop(); $w.Close() }
})
$timer.Start()
$w.Add_MouseLeftButtonDown({ $w.DragMove() })
[void]$w.ShowDialog()

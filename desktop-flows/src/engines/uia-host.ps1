# desktop-flows UIA engine: a long-running Windows UI Automation host.
# Reads one JSON request per stdin line, writes one JSON reply per stdout line:
#   {"id":1,"op":"select","step":{...}}  ->  {"id":1,"ok":true,"data":{...},"ms":12}
# Same calls Screen Off has used since 1.8 (SelectionItemPattern etc.), kept in memory between steps.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace DesktopFlows -Name Win32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);'

$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]
$POLL_MS = 150
# agent-desktop role names -> UIA control types, so one flow works with both engines.
$ROLES = @{
    button = $CT::Button; radiobutton = $CT::RadioButton; option = $CT::ListItem; listitem = $CT::ListItem
    tab = $CT::TabItem; tabitem = $CT::TabItem; checkbox = $CT::CheckBox; textfield = $CT::Edit; edit = $CT::Edit
    statictext = $CT::Text; text = $CT::Text; menuitem = $CT::MenuItem; combobox = $CT::ComboBox; window = $CT::Window
}

function Get-Prop($obj, [string]$name) {
    if ($null -eq $obj) { return $null }
    $p = $obj.PSObject.Properties[$name]
    if ($p) { return $p.Value }
    return $null
}

function Find-Window($step) {
    $title = Get-Prop $step 'window'
    $app = Get-Prop $step 'app'
    $children = $AE::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
    if ($title) {
        foreach ($w in $children) { if ($w.Current.Name -eq $title) { return $w } }
    }
    if ($app) {
        $procName = [IO.Path]::GetFileNameWithoutExtension([string]$app)
        $ids = @(Get-Process -Name $procName -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
        if ($ids.Count) {
            foreach ($w in $children) {
                if ($ids -contains $w.Current.ProcessId) { return $w }
                # A Store (UWP) app's top window belongs to ApplicationFrameHost; its content window to the app.
                $inner = $w.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
                foreach ($c in $inner) { if ($ids -contains $c.Current.ProcessId) { return $w } }
            }
        }
    }
    return $null
}

function Wait-Window($step) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        $w = Find-Window $step
        if ($w) { return $w }
        Start-Sleep -Milliseconds $POLL_MS
    } while ($watch.ElapsedMilliseconds -lt [int]$step.timeout)
    throw ('window not found: ' + ((@((Get-Prop $step 'window'), (Get-Prop $step 'app')) | Where-Object { $_ }) -join ' / '))
}

function New-Condition($target) {
    $parts = @()
    $nativeId = Get-Prop $target 'native_id'
    $name = Get-Prop $target 'name'
    $role = Get-Prop $target 'role'
    $exact = (Get-Prop $target 'exact') -ne $false
    if ($nativeId) { $parts += New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, [string]$nativeId) }
    if ($name -and $exact) { $parts += New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, [string]$name) }
    if ($role) {
        $type = $ROLES[[string]$role]
        if (-not $type) { throw "unknown role '$role' for the uia engine" }
        $parts += New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $type)
    }
    if ($parts.Count -eq 0) { return [System.Windows.Automation.Condition]::TrueCondition }
    if ($parts.Count -eq 1) { return $parts[0] }
    return New-Object System.Windows.Automation.AndCondition(, [System.Windows.Automation.Condition[]]$parts)
}

function Find-Element($window, $target) {
    $condition = New-Condition $target
    $name = Get-Prop $target 'name'
    $text = Get-Prop $target 'text'
    $exact = (Get-Prop $target 'exact') -ne $false
    if (($name -and -not $exact) -or $text) {
        $needle = if ($text) { [string]$text } else { [string]$name }
        foreach ($e in $window.FindAll($TS::Descendants, $condition)) {
            if ($e.Current.Name -and $e.Current.Name.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $e }
        }
        return $null
    }
    return $window.FindFirst($TS::Descendants, $condition)
}

function Wait-Element($step, [switch]$NoThrow) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $window = $null
    do {
        if (-not $window) { $window = Find-Window $step }
        if ($window) {
            $e = Find-Element $window $step.target
            if ($e) { return $e }
        }
        Start-Sleep -Milliseconds $POLL_MS
    } while ($watch.ElapsedMilliseconds -lt [int]$step.timeout)
    if ($NoThrow) { return $null }
    if (-not $window) { throw 'window not found' }
    throw ('element not found: ' + ($step.target | ConvertTo-Json -Compress))
}

function Describe($e) {
    $info = @{ name = $e.Current.Name; native_id = $e.Current.AutomationId; role = $e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' }
    $sel = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) { $info.selected = $sel.Current.IsSelected }
    return $info
}

function Invoke-Op($req) {
    $step = $req.step
    switch ([string]$req.op) {
        'ping' { return @{ pong = $true; pid = $PID } }
        'launch' {
            if ((Get-Prop $step 'if_missing') -and (Find-Window $step)) { return @{ launched = $false; already_open = $true } }
            $aumid = Get-Prop $step 'aumid'
            if ($aumid) { Start-Process -FilePath explorer.exe -ArgumentList ('shell:AppsFolder\' + $aumid) -WindowStyle Hidden }
            else {
                $argList = Get-Prop $step 'args'
                if ($argList) { Start-Process -FilePath ([string]$step.path) -ArgumentList $argList } else { Start-Process -FilePath ([string]$step.path) }
            }
            return @{ launched = $true }
        }
        'wait' {
            if ($step.until -eq 'window') { $w = Wait-Window $step; return @{ window = $w.Current.Name; pid = $w.Current.ProcessId } }
            $e = Wait-Element $step
            return @{ detail = (Describe $e) }
        }
        'window' {
            $w = Wait-Window $step
            $h = [IntPtr]$w.Current.NativeWindowHandle
            switch ([string]$step.op) {
                'park' { [void][DesktopFlows.Win32]::SetWindowPos($h, [IntPtr]::Zero, -32000, -32000, 0, 0, 0x15); return @{ parked = $true } }
                'restore' {
                    $wp = $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
                    $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal)
                    $x = Get-Prop $step 'x'; $y = Get-Prop $step 'y'
                    if ($null -ne $x -and $null -ne $y) { [void][DesktopFlows.Win32]::SetWindowPos($h, [IntPtr]::Zero, [int]$x, [int]$y, 0, 0, 0x15) }
                    return @{ restored = $true }
                }
                'minimize' {
                    $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized)
                    return @{ minimized = $true }
                }
                'close' {
                    $title = $w.Current.Name
                    $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close()
                    $watch = [Diagnostics.Stopwatch]::StartNew()
                    while ($watch.ElapsedMilliseconds -lt 5000) {
                        Start-Sleep -Milliseconds $POLL_MS
                        $still = $AE::RootElement.FindFirst($TS::Children, (New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, $title)))
                        if (-not $still) { return @{ closed = $true; ms = $watch.ElapsedMilliseconds } }
                    }
                    throw 'window still present 5 s after close'
                }
            }
            throw "unknown window op '$($step.op)'"
        }
        'select' {
            $e = Wait-Element $step
            $p = $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
            $p.Select()
            $watch = [Diagnostics.Stopwatch]::StartNew()
            while (-not $p.Current.IsSelected -and $watch.ElapsedMilliseconds -lt 1500) { Start-Sleep -Milliseconds 50 }
            if (-not $p.Current.IsSelected) { throw ('selected but not reported as selected: ' + $e.Current.Name) }
            return @{ detail = (Describe $e) }
        }
        'click' {
            $e = Wait-Element $step
            $p = $null
            if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return @{ detail = @{ via = 'Invoke'; name = $e.Current.Name } } }
            if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); return @{ detail = @{ via = 'SelectionItem'; name = $e.Current.Name } } }
            if ($e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); return @{ detail = @{ via = 'Toggle'; name = $e.Current.Name } } }
            throw ('no click pattern on ' + $e.Current.Name)
        }
        'fill' {
            $e = Wait-Element $step
            $p = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $p.SetValue([string]$step.value)
            if ($p.Current.Value -ne [string]$step.value) { throw ('value reads back as ' + $p.Current.Value) }
            return @{ detail = @{ name = $e.Current.Name } }
        }
        'extract' {
            $e = Wait-Element $step
            $kind = if ($step.extract_type) { [string]$step.extract_type } else { 'name' }
            $value = switch ($kind) {
                'value' { $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value }
                'selected' { $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected }
                default { $e.Current.Name }
            }
            return @{ value = $value; detail = (Describe $e) }
        }
        'assert' {
            if ($step.property -eq 'exists') { $e = Wait-Element $step -NoThrow; return @{ value = [bool]$e } }
            $e = Wait-Element $step
            $value = switch ([string]$step.property) {
                'enabled' { $e.Current.IsEnabled }
                'name' { $e.Current.Name }
                'value' { $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value }
                default { $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected }
            }
            return @{ value = $value; detail = (Describe $e) }
        }
    }
    throw "unknown op '$($req.op)'"
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if (-not $line.Trim()) { continue }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $id = $null
    try {
        $req = $line | ConvertFrom-Json
        $id = $req.id
        $data = Invoke-Op $req
        $reply = @{ id = $id; ok = $true; data = $data; ms = $watch.ElapsedMilliseconds }
    } catch {
        $reply = @{ id = $id; ok = $false; error = $_.Exception.Message; ms = $watch.ElapsedMilliseconds }
    }
    [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
}

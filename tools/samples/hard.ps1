<#
function Not-Me {
#>
function Get-ShopItem {
    [CmdletBinding()]
    param(
        [string]$Name = "a}b",
        [int]$Count = 1
    )
    $text = @"
}
function Fake {
$Name it's
"@
    # a lonely } here
    if ($Count -gt 1) { return $text }
    $path = 'C:\shop\'
    return "$($Name.Trim('}')) ``{"
}
function global:Set-ShopItem($Name)
{
    $script:Item = $Name
}
filter Keep-Even { if ($_ % 2 -eq 0) { $_ } }
class ShopTicket {
    [int]$Id
    [string] Print([int]$Times) {
        return "$($this.Id)" * $Times
    }
}
$Handler = {
    param($x)
    $x + 1
}
enum ShopMood { Calm; Busy }

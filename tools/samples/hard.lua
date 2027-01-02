local Shop = {}
--[[ function notMe()
end ]]
function Shop:open(speed)
  local help = [[
end
function fake()
]]
  if speed > 1 then return help end
  for i = 1, 3 do
    while true do break end
  end
  repeat speed = speed - 1 until speed < 0
  return "end"
end

local function pick(list) return list[1] end
Shop.close = function(self)
  each(self.items, function(item)
    item:hide()
  end)
end
local handlers = {
  click = function(x)
    return x
  end,
  key = function(k) return k end,
}
Events.OnTick.Add(function()
  tickAll()
end)
local later
later = function()
if true then
return 1
end
end

class_name Shop extends Node2D
signal sold(id: int)
enum Mood {
	CALM,
	BUSY,
}
const TEXT = """
func fake():
	pass
"""
@export var speed: float = 2.0:
	set(value):
		speed = clampf(value, 0.0, 5.0)
	get:
		return speed
@rpc("any_peer", "call_local")
func sell_item(id: int,
		price: float = 1.0
) -> bool:
	var note := """
sold:
func x():
"""
#	old line at the edge
	$"Box/Label".text = note
	return true

static func make(at: Vector2) -> Shop:
	var s := Shop.new()
	s.tree_exited.connect(func():
		print("gone")
	)
	return s
class Ticket:
	var id := 0
	func stamp() -> void:
		id += 1

func quick(): return 1

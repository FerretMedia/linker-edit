import time, os
from gi.repository import Gimp, Gio, Gegl
t0 = time.time()
out = os.environ["SPIKE_OUT"]

img = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, Gio.File.new_for_path(out + "/template.xcf"))
layers = {l.get_name(): l for l in img.get_layers()}
print("LAYERS", [(n, type(l).__name__, l.get_offsets()[1:], l.get_width(), l.get_height()) for n, l in layers.items()])

title = layers["{title}"]
print("IS_TEXT", isinstance(title, Gimp.TextLayer), title.get_text() if isinstance(title, Gimp.TextLayer) else None)
title.set_text("I TRIED GIMP MCP")

slot = layers["{photo}"]
_, x, y = slot.get_offsets()
w, h = slot.get_width(), slot.get_height()
pic = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(out + "/face.png"))
img.insert_layer(pic, None, img.get_item_position(slot))
scale = max(w / pic.get_width(), h / pic.get_height())
pic.scale(int(pic.get_width() * scale), int(pic.get_height() * scale), False)
pic.set_offsets(x + (w - pic.get_width()) // 2, y + (h - pic.get_height()) // 2)
pic.set_name("{photo}")
img.remove_layer(slot)

Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(out + "/filled.xcf"), None)
flat = img.duplicate()
flat.flatten()
Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, flat, Gio.File.new_for_path(out + "/filled.png"), None)
print("FILLED", [(l.get_name(), type(l).__name__) for l in img.get_layers()], round(time.time() - t0, 2))

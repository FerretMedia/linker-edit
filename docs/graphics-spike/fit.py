import os
from gi.repository import Gimp, Gio, Gegl
out = os.environ["SPIKE_OUT"]

img = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, Gio.File.new_for_path(out + "/template.xcf"))
layers = {l.get_name(): l for l in img.get_layers()}

# photo: cover the slot, then crop the layer to the slot's bounds
slot = layers["{photo}"]
_, x, y = slot.get_offsets()
w, h = slot.get_width(), slot.get_height()
pic = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(out + "/face.png"))
img.insert_layer(pic, None, img.get_item_position(slot))
s = max(w / pic.get_width(), h / pic.get_height())
pic.scale(round(pic.get_width() * s), round(pic.get_height() * s), False)
pic.set_offsets(x + (w - pic.get_width()) // 2, y + (h - pic.get_height()) // 2)
_, px, py = pic.get_offsets()
pic.resize(w, h, px - x, py - y)
img.remove_layer(slot)
pic.set_name("{photo}")
print("PHOTO", pic.get_offsets()[1:], pic.get_width(), pic.get_height())

# title: keep the box width the template author left (photo starts at x=740), shrink font to fit one line
title = layers["{title}"]
title.set_color(Gegl.Color.new("#ffffff"))
box_w = x - 40 - title.get_offsets()[1]
text = "I TRIED A GIMP MCP FOR A WEEK"
size, unit = title.get_font_size()
font = title.get_font()
while size > 12:
    ok, tw, th, asc, desc = Gimp.text_get_extents_by_name(text, size, font.get_name()) if hasattr(Gimp, "text_get_extents_by_name") else (None,)*5
    if ok is None:
        title.set_text(text); title.set_font_size(size, unit); tw = title.get_width()
    if tw <= box_w:
        break
    size -= 4
title.set_text(text)
title.set_font_size(size, unit)
print("TITLE", size, title.get_width(), "box", box_w, "names", [l.get_name() for l in img.get_layers()])

flat = img.duplicate(); flat.flatten()
Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, flat, Gio.File.new_for_path(out + "/fit.png"), None)

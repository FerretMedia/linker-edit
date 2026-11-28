import time, os
from gi.repository import Gimp, Gio, Gegl
t0 = time.time()
out = os.environ["SPIKE_OUT"]

img = Gimp.Image.new(1280, 720, Gimp.ImageBaseType.RGB)
bg = Gimp.Layer.new(img, "background", 1280, 720, Gimp.ImageType.RGB_IMAGE, 100, Gimp.LayerMode.NORMAL)
img.insert_layer(bg, None, 0)
c = Gegl.Color.new("#1a3d7c")
Gimp.context_set_foreground(c)
bg.edit_fill(Gimp.FillType.FOREGROUND)

photo = Gimp.Layer.new(img, "{photo}", 500, 500, Gimp.ImageType.RGBA_IMAGE, 100, Gimp.LayerMode.NORMAL)
img.insert_layer(photo, None, 0)
photo.set_offsets(740, 110)
Gimp.context_set_foreground(Gegl.Color.new("#e0a030"))
photo.edit_fill(Gimp.FillType.FOREGROUND)

font = Gimp.Font.get_by_name("Sans-serif Bold") or Gimp.fonts_get_list("")[0]
txt = Gimp.TextLayer.new(img, "OLD TITLE", font, 96, Gimp.Unit.pixel())
txt.set_name("{title}")
txt.set_color(Gegl.Color.new("#ffffff"))
img.insert_layer(txt, None, 0)
txt.set_offsets(60, 260)

Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(out + "/template.xcf"), None)
Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(out + "/template.png"), None)
face = Gimp.Image.new(800, 600, Gimp.ImageBaseType.RGB)
fl = Gimp.Layer.new(face, "face", 800, 600, Gimp.ImageType.RGB_IMAGE, 100, Gimp.LayerMode.NORMAL)
face.insert_layer(fl, None, 0)
Gimp.context_set_foreground(Gegl.Color.new("#20c060"))
fl.edit_fill(Gimp.FillType.FOREGROUND)
Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, face, Gio.File.new_for_path(out + "/face.png"), None)
print("MADE", [l.get_name() for l in img.get_layers()], round(time.time() - t0, 2))

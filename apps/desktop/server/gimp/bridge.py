# Linker-Edit's GIMP bridge: the agents' graphic tools, run inside gimp-console by python-fu-eval.
# worker.ts starts it with a token and talks to it on 127.0.0.1, one JSON object per line:
# {"id", "token", "op", "args"} -> {"id", "ok"} or {"id", "error"}. Every op that changes an image saves
# its XCF before it answers. When the server's connection closes, the bridge ends its own process, since
# Python's SystemExit doesn't end gimp-console.
import hmac
import html
import json
import os
import re
import socket
import traceback

from gi.repository import Babl, Gegl, Gimp, Gio

TOKEN = os.environ["LINKER_EDIT_GIMP_TOKEN"].encode()
MIN_SIZE = 8
EFFECT_OPS = {
    "drop_shadow": "gegl:dropshadow",
    "outline": "gegl:dropshadow",
    "blur": "gegl:gaussian-blur",
    "brightness_contrast": "gegl:brightness-contrast",
    "saturation": "gegl:saturation",
}
EXPORT_PROCS = {"png": "file-png-export", "jpg": "file-jpeg-export", "webp": "file-webp-export"}
QUALITIES = {"jpg": [0.92, 0.85, 0.78, 0.7, 0.6, 0.5, 0.4], "webp": [90.0, 82.0, 75.0, 65.0, 55.0, 45.0], "png": [None]}


class Refusal(Exception):
    """Something the agent asked for that can't be done, said so it can fix its call."""


images = {}


def gfile(path):
    return Gio.File.new_for_path(path)


def forget(xcf):
    img = images.pop(xcf, None)
    if img is not None:
        img.delete()


def load(xcf):
    forget(xcf)
    if not os.path.exists(xcf):
        raise Refusal("%s doesn't exist." % xcf)
    images[xcf] = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, gfile(xcf))
    return images[xcf]


def image(xcf):
    return images.get(xcf) or load(xcf)


def save(xcf):
    Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, images[xcf], gfile(xcf), None)


def walk(layers):
    for layer in layers:
        yield layer
        if layer.is_group():
            yield from walk(layer.get_children())


def find_layer(img, name):
    for layer in walk(img.get_layers()):
        if layer.get_name() == name:
            return layer
    names = ", ".join('"%s"' % layer.get_name() for layer in walk(img.get_layers()))
    raise Refusal('There is no layer named "%s". The layers are %s.' % (name, names))


def text_layer(img, name):
    layer = find_layer(img, name)
    if not layer.is_text_layer():
        raise Refusal('"%s" isn\'t a text layer.' % name)
    return layer


def hex_color(c):
    r, g, b, a = c.get_bytes(Babl.format("R'G'B'A u8")).get_data()
    return "#%02x%02x%02x" % (r, g, b) + ("" if a == 255 else "%02x" % a)


def font(name):
    found = Gimp.Font.get_by_name(name)
    if found is None:
        raise Refusal('There is no font "%s" on this computer. list_fonts lists them.' % name)
    return found


def font_px(layer, img):
    size, unit = layer.get_font_size()
    if unit == Gimp.Unit.pixel():
        return size
    xres, _ = img.get_resolution()
    return size * xres / unit.get_factor()


def plain_text(layer):
    text = layer.get_text()
    if text:
        return text
    return html.unescape(re.sub(r"<[^>]+>", "", layer.get_markup() or ""))


def fixed_box(layer):
    """Whether a text layer wraps inside a box the user drew (GIMP has no getter): a dynamic one grows with a new line."""
    markup, text = layer.get_markup(), layer.get_text()
    size = (layer.get_width(), layer.get_height())
    layer.set_text((text or plain_text(layer)) + "\nW")
    fixed = (layer.get_width(), layer.get_height()) == size
    if markup:
        layer.set_markup(markup)
    else:
        layer.set_text(text or "")
    return fixed


def bounds(layer):
    _, x, y = layer.get_offsets()
    return x, y, layer.get_width(), layer.get_height()


def describe(layer, img, known):
    installed, wanted = known
    x, y, w, h = bounds(layer)
    kind = "group" if layer.is_group() else "text" if layer.is_text_layer() else "image"
    d = {"name": layer.get_name(), "kind": kind, "x": x, "y": y, "width": w, "height": h}
    if not layer.get_visible():
        d["visible"] = False
    if layer.get_opacity() < 100:
        d["opacity"] = round(layer.get_opacity(), 1)
    effects = [f.get_name() for f in layer.get_filters()]
    if effects:
        d["effects"] = effects
    if kind == "text":
        font_name = layer.get_font().get_name()
        d.update(text=plain_text(layer), font=font_name, size=round(font_px(layer, img), 1), color=hex_color(layer.get_color()))
        d["box"] = "fixed" if fixed_box(layer) else "dynamic"
        if layer.get_markup():
            d["styled"] = True
        if font_name not in installed:
            d.update(font=wanted.get(layer.get_id()) or font_name or "unknown", font_missing=True)
    if kind == "group":
        d["layers"] = [describe(child, img, known) for child in layer.get_children()]
    return d


FONT_NAME = re.compile(rb'\(font "GimpFont"\s*\(fonthash "[^"]*"\)\s*\(fullname "((?:[^"\\]|\\.)*)"\)')


def fonts(img, xcf):
    """The fonts GIMP has, and for each text layer whose font it lacks, the font the XCF asks for.

    GIMP loads a missing font without its name, which the file still holds, once per text layer in layer order."""
    installed = {f.get_name() for f in Gimp.fonts_get_list("")}
    texts = [layer for layer in walk(img.get_layers()) if layer.is_text_layer()]
    wanted = {}
    if os.path.exists(xcf) and any(layer.get_font().get_name() not in installed for layer in texts):
        with open(xcf, "rb") as f:
            names = [re.sub(r"\\(.)", r"\1", name.decode("utf-8", "replace")) for name in FONT_NAME.findall(f.read())]
        if len(names) == len(texts):
            wanted = {layer.get_id(): name for layer, name in zip(texts, names)}
    return installed, wanted


def tree(img, xcf):
    known = fonts(img, xcf)
    layers = [describe(layer, img, known) for layer in img.get_layers()]
    missing = sorted({d["font"] for d in walk_described(layers) if d.get("font_missing")})
    result = {"width": img.get_width(), "height": img.get_height(), "layers": layers}
    if missing:
        result["missing_fonts"] = missing
    return result


def walk_described(layers):
    for d in layers:
        yield d
        yield from walk_described(d.get("layers", []))


def insert(img, layer, below=None):
    """Puts a new layer at the top, or right under another layer."""
    if below is None:
        img.insert_layer(layer, None, 0)
    else:
        other = find_layer(img, below)
        img.insert_layer(layer, other.get_parent(), img.get_item_position(other) + 1)


def reorder(img, layer, position, below):
    parent = layer.get_parent()
    if below is not None:
        other = find_layer(img, below)
        target_parent = other.get_parent()
        index = img.get_item_position(other) + 1
        same = (parent and parent.get_id()) == (target_parent and target_parent.get_id())
        if same and img.get_item_position(layer) < index:
            index -= 1
        img.reorder_item(layer, target_parent, index)
    elif position == "top":
        img.raise_item_to_top(layer)
    elif position == "bottom":
        img.lower_item_to_bottom(layer)
    elif position == "up":
        img.raise_item(layer)
    elif position == "down":
        img.lower_item(layer)


def scale_layer(layer, width, height):
    """Text layers get a box of that size and stay editable; other layers scale their pixels."""
    w, h = layer.get_width(), layer.get_height()
    if width is None:
        width = round(w * height / h)
    if height is None:
        height = round(h * width / w)
    if layer.is_text_layer():
        layer.resize(width, height)
    else:
        Gimp.context_set_interpolation(Gimp.InterpolationType.NOHALO)
        layer.scale(width, height, False)


def measure(text, size, f):
    _, width, height, _, _ = Gimp.text_get_extents_font(text, size, f)
    return width, height


def wrapped(layer, text, start, box_w, box_h):
    """The largest size at which text wraps inside the box, as GIMP wraps a fixed box at spaces, and its lines."""
    f = layer.get_font()
    letter, line_gap = layer.get_letter_spacing(), layer.get_line_spacing()
    paragraphs = [p.split() for p in text.split("\n")]
    # Text widths grow with the size, so each word is measured once and scaled.
    widths = {word: measure(word, start, f)[0] + letter * (len(word) - 1) for p in paragraphs for word in p}
    space = measure("a a", start, f)[0] - measure("aa", start, f)[0] + letter
    line_h = measure("Ag", start, f)[1]

    def lines_at(size):
        k = size / start
        lines = []
        for words in paragraphs:
            line, width = [], 0.0
            for word in words:
                w = widths[word] * k
                if w > box_w:
                    return None
                if line and width + space * k + w > box_w:
                    lines.append(" ".join(line))
                    line, width = [], 0.0
                width = w if not line else width + space * k + w
                line.append(word)
            lines.append(" ".join(line))
        return lines

    def fits(size):
        lines = lines_at(size)
        return lines is not None and len(lines) * line_h * size / start + (len(lines) - 1) * line_gap <= box_h

    size = largest(fits, start)
    # The scaled widths are close, not exact: check the lines as GIMP measures them.
    while size > MIN_SIZE:
        lines = lines_at(size)
        if lines is not None and all(measure(line, size, f)[0] <= box_w for line in lines):
            if measure("\n".join(lines), size, f)[1] + (len(lines) - 1) * line_gap <= box_h:
                break
        size -= 1
    return size, lines_at(size)


def largest(fits, start):
    """The largest whole size from MIN_SIZE to start that fits, or MIN_SIZE when none does."""
    start = int(start)
    if fits(start):
        return start
    lo, hi = MIN_SIZE, start - 1
    best = MIN_SIZE
    while lo <= hi:
        mid = (lo + hi) // 2
        if fits(mid):
            best, lo = mid, mid + 1
        else:
            hi = mid - 1
    return best


def shrink(layer, img, box_w, box_h):
    """Steps the font size down until the text fits the box: wrapped inside a fixed box, or as it is in a dynamic one."""
    start = font_px(layer, img)
    if fixed_box(layer):
        if (layer.get_width(), layer.get_height()) != (box_w, box_h):
            layer.resize(box_w, box_h)
        size, lines = wrapped(layer, plain_text(layer), start, box_w, box_h)
        layer.set_font_size(size, Gimp.Unit.pixel())
        return {"size": size, "lines": lines or []}

    def fits(size):
        layer.set_font_size(size, Gimp.Unit.pixel())
        return layer.get_width() <= box_w and layer.get_height() <= box_h

    size = largest(fits, start)
    layer.set_font_size(size, Gimp.Unit.pixel())
    return {"size": size}


def paint_into(slot, picture):
    """Pastes picture's pixels into slot, so the slot keeps its name, place, mask and effects."""
    x, y, w, h = bounds(slot)
    px, py, _, _ = bounds(picture)
    if not slot.has_alpha():
        slot.add_alpha()
    slot.edit_clear()
    # GEGL's operations don't load in python-fu-eval, so the pixels go through GIMP's own clipboard.
    Gimp.edit_copy([picture])
    pasted = Gimp.edit_paste(slot, False)[0]
    pasted.set_offsets(px, py)
    Gimp.floating_sel_anchor(pasted)
    # Anchoring grows the slot to the picture: crop it back to the slot.
    _, nx, ny = slot.get_offsets()
    slot.resize(w, h, nx - x, ny - y)


def flat_copy(img, flatten):
    copy = img.duplicate()
    if flatten:
        copy.flatten()
    else:
        copy.merge_visible_layers(Gimp.MergeType.CLIP_TO_IMAGE)
    return copy


def export_file(img, path, fmt, quality):
    proc = Gimp.get_pdb().lookup_procedure(EXPORT_PROCS[fmt])
    config = proc.create_config()
    config.set_property("run-mode", Gimp.RunMode.NONINTERACTIVE)
    config.set_property("image", img)
    config.set_property("file", gfile(path))
    if fmt == "png":
        config.set_property("compression", 9)
    else:
        config.set_property("quality", quality)
    if proc.run(config).index(0) != Gimp.PDBStatusType.SUCCESS:
        raise Refusal("GIMP couldn't write %s." % path)


# The ops, one per tool. Each takes the tool's arguments; "xcf" is the absolute path of the working file.


def op_open(a):
    load(a["xcf"])
    return None


def op_graphic_new(a):
    img = Gimp.Image.new(a["width"], a["height"], Gimp.ImageBaseType.RGB)
    background = Gimp.Layer.new(img, "Background", a["width"], a["height"], Gimp.ImageType.RGBA_IMAGE, 100, Gimp.LayerMode.NORMAL)
    img.insert_layer(background, None, 0)
    if a["background"] == "transparent":
        background.fill(Gimp.FillType.TRANSPARENT)
    else:
        Gimp.context_set_foreground(Gegl.Color.new(a["background"]))
        background.edit_fill(Gimp.FillType.FOREGROUND)
    forget(a["xcf"])
    images[a["xcf"]] = img
    return tree(img, a["xcf"])


def op_graphic_layers(a):
    return tree(image(a["xcf"]), a["xcf"])


def op_set_text(a):
    img = image(a["xcf"])
    layer = text_layer(img, a["layer"])
    _, _, w, h = bounds(layer)
    box = a.get("box") or {"width": w, "height": h}
    if "font" in a:
        layer.set_font(font(a["font"]))
    if "text" in a:
        layer.set_text(a["text"])
    if "size" in a:
        layer.set_font_size(a["size"], Gimp.Unit.pixel())
    if "color" in a:
        layer.set_color(Gegl.Color.new(a["color"]))
    fitted = shrink(layer, img, box["width"], box["height"]) if a.get("fit") == "shrink" else None
    result = describe(layer, img, fonts(img, a["xcf"]))
    if fitted:
        result.update(fit_box=box, **fitted)
        if fitted["size"] == MIN_SIZE:
            result["note"] = "It doesn't fit even at %d px: shorten the text or give it a bigger box." % MIN_SIZE
    return result


def op_place_image(a):
    img = image(a["xcf"])
    slot = find_layer(img, a["layer"])
    if slot.is_text_layer() or slot.is_group():
        raise Refusal('"%s" is a %s layer; pictures go into image layers.' % (a["layer"], "text" if slot.is_text_layer() else "group"))
    x, y, w, h = bounds(slot)
    picture = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, img, gfile(a["image"]))
    img.insert_layer(picture, slot.get_parent(), img.get_item_position(slot))
    pw, ph = picture.get_width(), picture.get_height()
    cover = a.get("mode", "cover") == "cover"
    k = max(w / pw, h / ph) if cover else min(w / pw, h / ph)
    Gimp.context_set_interpolation(Gimp.InterpolationType.NOHALO)
    picture.scale(max(1, round(pw * k)), max(1, round(ph * k)), False)
    nw, nh = picture.get_width(), picture.get_height()
    focus = a.get("focus") or {"x": 0.5, "y": 0.5}
    # Cover: the focus point as near the slot's middle as the picture allows. Contain: centered.
    dx = min(0, max(w - nw, round(w / 2 - focus["x"] * nw))) if cover else (w - nw) // 2
    dy = min(0, max(h - nh, round(h / 2 - focus["y"] * nh))) if cover else (h - nh) // 2
    picture.set_offsets(x + dx, y + dy)
    paint_into(slot, picture)
    img.remove_layer(picture)
    return {"layer": a["layer"], "x": x, "y": y, "width": w, "height": h, "picture": {"x": x + dx, "y": y + dy, "width": nw, "height": nh}}


def op_set_layer(a):
    img = image(a["xcf"])
    layer = find_layer(img, a["layer"])
    if "width" in a or "height" in a:
        scale_layer(layer, a.get("width"), a.get("height"))
    if "x" in a or "y" in a:
        x, y, _, _ = bounds(layer)
        layer.set_offsets(a.get("x", x), a.get("y", y))
    if "visible" in a:
        layer.set_visible(a["visible"])
    if "opacity" in a:
        layer.set_opacity(a["opacity"])
    if "position" in a or "below" in a:
        reorder(img, layer, a.get("position"), a.get("below"))
    if "rename" in a:
        layer.set_name(a["rename"])
    return describe(layer, img, fonts(img, a["xcf"]))


def op_add_layer(a):
    img = image(a["xcf"])
    kind = a["kind"]
    name = a.get("layer") or kind
    x, y = a.get("x", 0), a.get("y", 0)
    if kind == "text":
        layer = Gimp.TextLayer.new(img, a.get("text", ""), font(a.get("font", "Sans-serif Bold")), a.get("size", 64), Gimp.Unit.pixel())
        layer.set_name(name)
        insert(img, layer, a.get("below"))
        # A text layer's color only sticks once it is in the image.
        layer.set_color(Gegl.Color.new(a.get("color", "#ffffff")))
        if "width" in a and "height" in a:
            layer.resize(a["width"], a["height"])
    elif kind == "image":
        layer = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, img, gfile(a["image"]))
        layer.set_name(name)
        insert(img, layer, a.get("below"))
        if "width" in a or "height" in a:
            pw, ph = layer.get_width(), layer.get_height()
            k = min(a.get("width", pw * 1e9) / pw, a.get("height", ph * 1e9) / ph)
            Gimp.context_set_interpolation(Gimp.InterpolationType.NOHALO)
            layer.scale(max(1, round(pw * k)), max(1, round(ph * k)), False)
    else:
        w, h = a["width"], a["height"]
        layer = Gimp.Layer.new(img, name, w, h, Gimp.ImageType.RGBA_IMAGE, 100, Gimp.LayerMode.NORMAL)
        insert(img, layer, a.get("below"))
        layer.fill(Gimp.FillType.TRANSPARENT)
    layer.set_offsets(x, y)
    if kind in ("rectangle", "ellipse"):
        w, h = a["width"], a["height"]
        if kind == "ellipse":
            img.select_ellipse(Gimp.ChannelOps.REPLACE, x, y, w, h)
        elif a.get("radius"):
            img.select_round_rectangle(Gimp.ChannelOps.REPLACE, x, y, w, h, a["radius"], a["radius"])
        else:
            img.select_rectangle(Gimp.ChannelOps.REPLACE, x, y, w, h)
        Gimp.context_set_foreground(Gegl.Color.new(a.get("color", "#000000")))
        layer.edit_fill(Gimp.FillType.FOREGROUND)
        Gimp.Selection.none(img)
    return describe(layer, img, fonts(img, a["xcf"]))


def op_delete_layer(a):
    img = image(a["xcf"])
    layer = find_layer(img, a["layer"])
    if len(list(walk(img.get_layers()))) == 1:
        raise Refusal("It's the only layer, so it stays.")
    img.remove_layer(layer)
    return {"deleted": a["layer"]}


def op_layer_effect(a):
    img = image(a["xcf"])
    layer = find_layer(img, a["layer"])
    effect = a["effect"]
    # One of each kind: a new one replaces the old.
    for old in layer.get_filters():
        if old.get_name() == effect:
            old.delete()
    if a.get("remove"):
        return describe(layer, img, fonts(img, a["xcf"]))
    f = Gimp.DrawableFilter.new(layer, EFFECT_OPS[effect], effect)
    config = f.get_config()
    if effect == "drop_shadow":
        config.set_property("x", float(a.get("x", 8)))
        config.set_property("y", float(a.get("y", 8)))
        config.set_property("radius", float(a.get("size", 12)))
        config.set_property("color", Gegl.Color.new(a.get("color", "#000000")))
        config.set_property("opacity", a.get("opacity", 60) / 100)
    elif effect == "outline":
        # A shadow that grows instead of moving and blurring is an outline.
        config.set_property("x", 0.0)
        config.set_property("y", 0.0)
        config.set_property("radius", 0.0)
        config.set_property("grow-radius", float(a.get("size", 6)))
        config.set_property("color", Gegl.Color.new(a.get("color", "#000000")))
        config.set_property("opacity", a.get("opacity", 100) / 100)
    elif effect == "blur":
        config.set_property("std-dev-x", float(a.get("size", 6)))
        config.set_property("std-dev-y", float(a.get("size", 6)))
    elif effect == "brightness_contrast":
        config.set_property("brightness", a.get("brightness", 0) / 100)
        config.set_property("contrast", 1 + a.get("contrast", 0) / 100)
    elif effect == "saturation":
        config.set_property("scale", 1 + a.get("saturation", 0) / 100)
    f.update()
    layer.append_filter(f)
    return describe(layer, img, fonts(img, a["xcf"]))


def op_render(a):
    copy = flat_copy(image(a["xcf"]), flatten=False)
    try:
        Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, copy, gfile(a["out"]), None)
        result = {"file": a["out"], "width": copy.get_width(), "height": copy.get_height()}
        if "small" in a:
            k = min(168 / copy.get_width(), 94 / copy.get_height())
            Gimp.context_set_interpolation(Gimp.InterpolationType.NOHALO)
            copy.scale(max(1, round(copy.get_width() * k)), max(1, round(copy.get_height() * k)))
            Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, copy, gfile(a["small"]), None)
            result["small"] = {"file": a["small"], "width": copy.get_width(), "height": copy.get_height()}
        return result
    finally:
        copy.delete()


def op_export(a):
    fmt = a["format"]
    copy = flat_copy(image(a["xcf"]), flatten=fmt == "jpg")
    try:
        for quality in QUALITIES[fmt]:
            export_file(copy, a["out"], fmt, quality)
            size = os.path.getsize(a["out"])
            if "max_bytes" not in a or size <= a["max_bytes"]:
                result = {"file": a["out"], "bytes": size, "width": copy.get_width(), "height": copy.get_height()}
                if quality is not None:
                    result["quality"] = quality
                return result
        os.remove(a["out"])
        hint = " Try jpg or webp." if fmt == "png" else ""
        raise Refusal("At the lowest quality it is still %d bytes, over max_bytes.%s" % (size, hint))
    finally:
        copy.delete()


def op_preview(a):
    """A template's look for lists, at most size pixels wide and high, and its layers.

    Read from disk into an image of its own and closed again, so it never stands in for a working file."""
    img = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, gfile(a["file"]))
    try:
        result = tree(img, a["file"])
        img.merge_visible_layers(Gimp.MergeType.CLIP_TO_IMAGE)
        k = min(1.0, a["size"] / img.get_width(), a["size"] / img.get_height())
        if k < 1:
            Gimp.context_set_interpolation(Gimp.InterpolationType.NOHALO)
            img.scale(max(1, round(img.get_width() * k)), max(1, round(img.get_height() * k)))
        Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, gfile(a["out"]), None)
        return result
    finally:
        img.delete()


def op_list_fonts(a):
    query = a.get("query", "").lower()
    return sorted(f.get_name() for f in Gimp.fonts_get_list("") if query in f.get_name().lower())


# The op table: what it runs, and whether it changes the image (and so saves it).
OPS = {
    "open": (op_open, False),
    "graphic_new": (op_graphic_new, True),
    "graphic_layers": (op_graphic_layers, False),
    "set_text": (op_set_text, True),
    "place_image": (op_place_image, True),
    "set_layer": (op_set_layer, True),
    "add_layer": (op_add_layer, True),
    "delete_layer": (op_delete_layer, True),
    "layer_effect": (op_layer_effect, True),
    "render": (op_render, False),
    "export": (op_export, False),
    "preview": (op_preview, False),
    "list_fonts": (op_list_fonts, False),
}


def run(op, args):
    if op not in OPS:
        return {"error": "There is no op %s." % op}
    fn, changes = OPS[op]
    try:
        result = fn(args)
        if changes:
            save(args["xcf"])
        return {"ok": result}
    except Exception as e:
        # A half-done change must not reach the file: the next op loads the saved one again.
        if changes:
            forget(args.get("xcf"))
        if isinstance(e, Refusal):
            return {"error": str(e)}
        return {"error": "".join(traceback.format_exception_only(e)).strip()}


def session(conn):
    """Serves one connection. True when it was the server's own, which closing means the server is gone."""
    trusted = False
    with conn, conn.makefile("rwb") as f:
        for line in f:
            try:
                req = json.loads(line)
                rid = req.get("id")
            except (ValueError, AttributeError):
                return trusted
            if not hmac.compare_digest(str(req.get("token", "")).encode(), TOKEN):
                f.write((json.dumps({"id": rid, "error": "Wrong token."}) + "\n").encode())
                f.flush()
                return trusted
            trusted = True
            reply = {"id": rid, **run(req.get("op"), req.get("args") or {})}
            f.write((json.dumps(reply) + "\n").encode())
            f.flush()
    return trusted


def serve():
    server = socket.socket()
    server.bind(("127.0.0.1", int(os.environ.get("LINKER_EDIT_GIMP_PORT") or 0)))
    server.listen(1)
    print("LINKER_EDIT_GIMP_READY %d" % server.getsockname()[1], flush=True)
    while True:
        conn, _ = server.accept()
        if session(conn):
            os._exit(0)


serve()

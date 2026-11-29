import json, socket, time, os
from gi.repository import Gimp, Gio, Gegl

out = os.environ["SPIKE_OUT"]
open_images = {}

def op_open(path):
    img = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, Gio.File.new_for_path(path))
    open_images[path] = img
    return [l.get_name() for l in img.get_layers()]

def op_set_text(path, layer, text):
    img = open_images[path]
    l = next(l for l in img.get_layers() if l.get_name() == layer)
    l.set_text(text)
    return l.get_width()

def op_render(path, dest):
    flat = open_images[path].duplicate()
    flat.flatten()
    Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, flat, Gio.File.new_for_path(dest), None)
    flat.delete()
    return dest

OPS = {"open": op_open, "set_text": op_set_text, "render": op_render}

srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 9931))
srv.listen(1)
print("READY", flush=True)
while True:
    conn, _ = srv.accept()
    f = conn.makefile("rw")
    for line in f:
        req = json.loads(line)
        if req["op"] == "quit":
            f.write("{}\n"); f.flush(); conn.close(); srv.close()
            raise SystemExit
        t0 = time.time()
        try:
            res = {"ok": OPS[req["op"]](*req["args"])}
        except Exception as e:
            res = {"error": repr(e)}
        res["ms"] = round((time.time() - t0) * 1000)
        f.write(json.dumps(res) + "\n"); f.flush()
    conn.close()

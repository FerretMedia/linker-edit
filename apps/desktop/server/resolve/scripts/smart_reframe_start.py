# reframe: Resolve's Smart Reframe on one clip of an AI timeline, which moves the picture to follow its subject.
# ok is None when this Resolve has no Smart Reframe. Node polls smart_reframe_status.py. ARGS: timeline, item_id
p = need_project()
t = find_timeline(ARGS.get("timeline"))
require_ai(t)
item = items_by_id(t, [ARGS.get("item_id")])[0]
result = {"ok": call(item, "SmartReframe"), "status": plain(call(p, "GetSmartReframeStatus")) or {}}

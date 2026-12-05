# remove_clips: clips off a timeline, which becomes current. Their media stays in the media pool. ARGS: timeline, item_ids, ripple
t = find_timeline(ARGS.get("timeline"))
items = items_by_id(t, ARGS.get("item_ids"))
require_unlocked(t, items)
if not t.DeleteClips(items, bool(ARGS.get("ripple"))):
    raise Refused("Resolve refused to remove those clips.")
result = {"timeline": call(t, "GetName"), "removed": len(items)}

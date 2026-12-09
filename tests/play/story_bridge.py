#!/usr/bin/env python3
"""tests/play/story_bridge.py - the story oracle's Python side for the JS
play harness (tests/play/*.js). One JSON request on stdin, one JSON answer
on stdout. Nothing is written to disk; saves travel as base64.

Requests ({"op": ..., ...}):
  decode   {save}                        -> {fields}: tools/story state.decode
                                            of the save (the saved story
                                            fields, visit bits, evidence,
                                            flags)
  (a request may carry the pathway object as "pathway" instead of "id")
  seed     {id, template}                -> {save, unsaved}: the pathway's
                                            start save, written over the
                                            template (the port's own two
                                            blocks at the load requester)
                                            by tests/emu/pathways.seed_save
  compare  {id, save, unsaved, transcript, game_lines}
                                         -> {bad, text, strict}: the port's
                                            end save against the oracle's
                                            expected final state and effects
                                            (pathways.Run.compare), the
                                            unsaved effects against the
                                            port's globals, the segment's
                                            menus and lines against the
                                            transcript (Run.check_segment)
  encode   {template, fields, flags}      -> {save}: a new game's story state
                                            with these fields and event flags
                                            set, over the template
  diff     {a, b}                        -> {diffs, minutes}: two saves
                                            decoded and compared field by
                                            field (every tools/story FIELD,
                                            the visit bits and evidence)

tests/emu/pathways.py is imported read-only (it imports the emulator
module only for constants; nothing is started).
"""
import base64
import json
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests", "emu"))

from tools.story import state as ost       # noqa: E402
import pathways                             # noqa: E402

_data = None


def pathway(pid):
    global _data
    if _data is None:
        _data = pathways.load()
    for p in _data["pathways"]:
        if p["id"] == pid:
            return p
    raise KeyError(pid)


def b64(s):
    return base64.b64decode(s)


def fields(st):
    out = {k: getattr(st, k) for k in ost.FIELDS}
    out["visitFlag"] = st.visitFlag
    out["uVisitFlag"] = st.uVisitFlag
    out["evidence"] = st.evidence
    out["flags"] = sorted(st.flags())
    return out


def op_decode(req):
    return {"fields": fields(ost.decode(b64(req["save"])))}


def op_seed(req):
    p = req.get("pathway") or pathway(req["id"])
    img, unsaved = pathways.seed_save(p, b64(req["template"]))
    return {"save": base64.b64encode(img).decode(), "unsaved": unsaved}


def op_compare(req):
    p = req.get("pathway") or pathway(req["id"])
    run = pathways.Run(p, out=None, log=lambda m: None, mods={})
    run.transcript = req.get("transcript") or []
    run.e = types.SimpleNamespace(game_lines=req.get("game_lines") or [])
    after = ost.decode(b64(req["save"]))
    bad = run.compare(after)
    # pathways.Run.compare_unsaved, with the values read from the port's
    # globals after the save instead of peeked from the emulator
    got = req.get("unsaved") or {}
    for k, (_, b) in p["expected"]["effects"].get("unsaved", {}).items():
        if k not in pathways.PEEKABLE or isinstance(b, (list, dict)):
            continue
        if k not in got:
            continue
        if got[k] != b:
            bad.append("%s %s, expected %s (memory)" % (k, got[k], b))
    text = run.check_segment()
    # strict: every shown line's whole text in the port's printed text
    printed = " ".join(pathways.norm(x) for x in req.get("printed") or [])
    strict = []
    for ev in p["expected"].get("segment", []):
        if ev["kind"] == "line" and ev.get("shown") and ev.get("text"):
            full = pathways.norm(pathways._printable(ev["text"]))
            if len(full) >= 8 and full not in printed:
                strict.append("line not printed whole: %r" % ev["text"][:40])
    return {"bad": bad, "text": text, "strict": strict}


def op_encode(req):
    """A new game's StoryState with req["fields"] set, written over the
    template (a synthesized save, as tests/emu test_harness made them)."""
    st = ost.StoryState()
    for k, v in (req.get("fields") or {}).items():
        if not hasattr(st, k):
            raise KeyError("no story field %s" % k)
        setattr(st, k, v)
    for f in req.get("flags") or []:
        st.Events[f] = 1
    return {"save": base64.b64encode(ost.encode(st, b64(req["template"]))).decode()}


def op_diff(req):
    a, b = ost.decode(b64(req["a"])), ost.decode(b64(req["b"]))
    diffs = []
    for k in ost.FIELDS:
        va, vb = getattr(a, k), getattr(b, k)
        if va == vb:
            continue
        if k == "Events":
            sa, sb = a.flags(), b.flags()
            diffs.append("Events: port +%s -%s" % (sorted(sa - sb),
                                                    sorted(sb - sa)))
        elif isinstance(va, list):
            fa, fb = _flat(va), _flat(vb)
            idx = [i for i in range(len(fa)) if fa[i] != fb[i]]
            diffs.append("%s[%s]: port %s, original %s" % (
                k, ",".join(map(str, idx[:8])), [fa[i] for i in idx[:8]],
                [fb[i] for i in idx[:8]]))
        else:
            diffs.append("%s: port %s, original %s" % (k, va, vb))
    for k in ("visitFlag", "uVisitFlag", "evidence"):
        ta, tb = getattr(a, k), getattr(b, k)
        for d in range(len(ta)):
            for l in range(len(ta[d])):
                if ta[d][l] != tb[d][l]:
                    diffs.append("%s[%d][%d]: port %s, original %s"
                                 % (k, d, l, ta[d][l], tb[d][l]))
    ma = a.DHour * 60 + a.game_minutes
    mb = b.DHour * 60 + b.game_minutes
    return {"diffs": diffs, "minutes": ma - mb}


def _flat(v):
    out = []
    for x in v:
        out.extend(_flat(x) if isinstance(x, list) else [x])
    return out


OPS = {"decode": op_decode, "seed": op_seed, "compare": op_compare,
       "diff": op_diff, "encode": op_encode}


def main():
    req = json.load(sys.stdin)
    try:
        res = OPS[req["op"]](req)
    except Exception as x:          # reported to the caller, not raised
        import traceback
        res = {"error": "%s: %s" % (type(x).__name__, x),
               "traceback": traceback.format_exc()}
    json.dump(res, sys.stdout)


if __name__ == "__main__":
    main()

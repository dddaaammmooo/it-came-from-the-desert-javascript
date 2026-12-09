#!/usr/bin/env python3
"""Expected results for the move agent's node tests (picload, listmask,
movefile), computed with tools/formats/{newdos,lzw,smash,move}.py from the
original disks at test time. Nothing of the game data is stored here.

    move_expect.py list                 archives under original/files (JSON)
    move_expect.py archive PATH         every Smash / MovE member of PATH:
                                        unpacked bytes and what the tools
                                        decode from them (JSON on stdout)
"""
import base64, json, os, sys

# the read-only ~/icftd tree: its Python codecs and unpacked disk files are the oracle
ROOT = os.environ.get("ICFTD_ORACLE") or os.path.expanduser("~/icftd")
sys.path.insert(0, os.path.join(ROOT, "tools", "formats"))
import lzw, newdos, smash, move   # noqa: E402

FILES = os.path.join(ROOT, "original", "files")
b64 = lambda b: base64.b64encode(bytes(b)).decode()


def archives():
    out = []
    for disk in sorted(os.listdir(FILES)):
        d = os.path.join(FILES, disk)
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            p = os.path.join(d, name)
            if os.path.isfile(p) and newdos.is_archive(newdos.read(p)):
                out.append(p)
    return out


def picture(data, pic):
    bpr, h = pic.bpr, pic.h
    n = pic.stored_planes()
    if pic.unpacked() and pic.body_size > 1:
        seq, _, _ = smash.unpack_sequence(data, pic.body_offset, bpr * h * n)
    else:
        seq = bytes(bpr * h * n)
    stored = [bytearray(bpr * h) for _ in range(n)]
    for b, (pl, off) in zip(seq, smash.traversal(bpr, h, n, pic.whole_planes)):
        stored[pl][off] = b
    fw = pic.full_width
    mask = bytearray(bpr * h)
    for y in range(h):
        for x in range(min(pic.w, fw)):
            if pic.mask_of(pic.pixels[y * fw + x]):
                mask[y * bpr + (x >> 3)] |= 0x80 >> (x & 7)
    return dict(w=pic.w, h=pic.h, grabx=pic.grabx, graby=pic.graby,
                depth=pic.depth, masking=pic.masking, tc=pic.transparent,
                map=pic.srcdstmap, flags=pic.flags,
                colors=b64(pic.colors) if pic.colors is not None else None,
                stored=[b64(s) for s in stored], mask=b64(mask),
                pixels=b64(pic.pixels))


def movefile(data):
    m = move.parse(data)
    return dict(
        brushes=[[n.decode("latin-1"), f] for n, f in m.brushes],
        strips=[dict(name=s.name.decode("latin-1"), flags=s.flags,
                     first=s.first, dot=s.dot, window=list(s.window),
                     lines=[list(l) for l in s.lines]) for s in m.strips],
        start=m.start)


def archive(path):
    out = []
    for name, raw in newdos.parse(newdos.read(path)):
        data = lzw.unpack(raw) if lzw.is_packed(raw) else raw
        if smash.is_smash(data):
            try:
                pics = smash.read_pictures(data)
            except ValueError:
                continue
            out.append(dict(name=name, kind="smash", data=b64(data),
                            pictures=[picture(data, p) for p in pics]))
        elif data[:4] == b"MovE":
            out.append(dict(name=name, kind="move", data=b64(data),
                            move=movefile(data)))
    return out


if __name__ == "__main__":
    if sys.argv[1] == "list":
        json.dump(archives(), sys.stdout)
    else:
        json.dump(archive(sys.argv[2]), sys.stdout)

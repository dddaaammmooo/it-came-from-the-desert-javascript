// src/listmask.js - port of src/c/listmask.c (CODE $1E452-$1E756).
//
// RemoveName / InsertName: unlink from / insert in name order (stricmp)
// into a singly linked list of named nodes (BrushList, StripList).
// Masker: builds a brush's cookie-cut mask; the original's three blits over
// the planes become the same minterms applied to each indexed pixel.
//
// @sync: RemoveName, InsertName.
//
// Port notes:
// - Nodes are Brush/Strip objects: the C's NameNode {next, name} is their
//   first two fields, so here the fields are .Next and .Name. `list`
//   (struct NameNode **) is a ref {v}; callers copy back.
// - Masker returns the mask as a Uint8Array(w * h), 1 = opaque (E.gfx.blit's
//   mask), instead of a chip-RAM plane; the caller keeps it in bitmap.mask
//   where the original kept Planes[7].
import { C, G, defineUnit, s8, u32, u8 } from "../runtime/core.js";

defineUnit('listmask', () => {

  G.RightEdgeMask = [
    0xFFFF, 0x8000, 0xC000, 0xE000, 0xF000, 0xF800, 0xFC00, 0xFE00,
    0xFF00, 0xFF80, 0xFFC0, 0xFFE0, 0xFFF0, 0xFFF8, 0xFFFC, 0xFFFE];
  G.MaskMinterms = [
    0xF0, 0x0F, 0xF0, 0x0F, 0xF0, 0x0F, 0xF0, 0x0F,
    0xFC, 0xCF, 0xF3, 0x3F, 0xFC, 0xCF, 0xF3, 0x3F,
    0xFE, 0xEF, 0xFB, 0xBF, 0xFD, 0xDF, 0xF7, 0x7F];

  // $1E452
  /* @sync */
  function RemoveName(list, node){
    let prev;
    if (!list.v)
      return;
    prev = list.v;
    if (list.v === node) {
      list.v = prev.Next;
      return;
    }
    while (prev.Next) {
      if (prev.Next === node) {
        prev.Next = prev.Next.Next;
        return;
      }
      prev = prev.Next;
    }
  }

  // $1E49C
  /* @sync */
  function InsertName(list, node){
    let prev;
    if (!list.v || C.stricmp(node.Name, list.v.Name) < 0) {
      node.Next = list.v;
      list.v = node;
    } else {
      prev = list.v;
      while (prev.Next && C.stricmp(node.Name, prev.Next.Name) >= 0)
        prev = prev.Next;
      node.Next = prev.Next;
      prev.Next = node;
    }
  }

  // $1E504
  // The original made a chip-RAM plane and ran three blits over the
  // picture's planes: (1) D = MaskMinterms[min(Depth-1, 2)][t & 7] of planes
  // 0, 1, 2 (A, B, C; a NULL or -1 plane is the constant 0 or $FFFF in
  // BLTxDAT); (2) when Depth > 3, D = MaskMinterms[Depth-3][(t >> 2) & 6] of
  // that result, plane 3 and plane 4; (3) the word holding pixel `width` of
  // every row ANDed with RightEdgeMask[width & 15], clearing the padding.
  // Here the same minterms are applied to the bits of each indexed pixel
  // (pixel bit i = plane i), giving a Uint8Array(w * h) of 0/1.
  // bm: an indexed brush bitmap (w = BytesPerRow * 8, h = Rows, Depth).
  async function Masker(bm, transparent, width){
    let depth, m1, m2 = -1;
    transparent = u32(transparent); width = u32(width);
    const W = bm.BytesPerRow << 3, H = bm.Rows, pix = bm.pix;
    const mask = new Uint8Array(W * H);
    // the minterm function of three bits (bit (a<<2 | b<<1 | c) of lf)
    const mt = (lf, a, b, c) => (lf >> ((a << 2) | (b << 1) | c)) & 1;
    depth = u8(bm.Depth - 1);              // blit 1: planes 0-2
    if (depth > 2)
      depth = 2;
    m1 = G.MaskMinterms[(depth << 3) + (transparent & 7)];
    if (s8(depth = u8(bm.Depth - 3)) > 0)  // blit 2: planes 3-4
      m2 = G.MaskMinterms[(depth << 3) + ((transparent >>> 2) & 6)];
    for (let p = 0; p < W * H; p++) {
      const v = pix[p];
      let d = mt(m1, v & 1, (v >> 1) & 1, (v >> 2) & 1);
      if (m2 >= 0)
        d = mt(m2, d, (v >> 3) & 1, (v >> 4) & 1);
      mask[p] = d;
    }
    // blit 3: the right edge (a word past the row would be the next row's
    // first; that happens only with RightEdgeMask[0] = $FFFF, a no-op)
    if (width > W)
      width = W;
    const keep = G.RightEdgeMask[width & 15];
    const x0 = (width >>> 4) << 4;
    for (let y = 0; y < H; y++)
      for (let i = 0; i < 16; i++)
        if (!(keep & (0x8000 >> i)) && x0 + i < W)
          mask[y * W + x0 + i] = 0;
    return mask;
  }

  return { RemoveName, InsertName, Masker };
});

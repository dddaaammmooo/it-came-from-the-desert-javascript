// src/lz.js - port of src/c/lz.c (CODE $204A6-$20810): LZW unpacking of
// "LZ" files, the loader under picload.c, loadsmas.c and movefile.c:
//
//   fh = arc_open(name, ...); OpenLZWBuff(fh); arc_close(fh);
//   ReadLZWBuff(dest, n) ... (or read through G.LZWBuff directly)
//   CloseLZWBuff();
//
// Packed layout: "LZ", the last byte of the data, the unpacked size (4
// bytes BE), then an MSB-first stream of 9..12-bit codes; with n-bit codes
// (1<<n)-1 ends the data and (1<<n)-2 widens the codes (dictionary restarts
// at 256). A file without the tag is used as it is. Format:
// docs/formats/lzw.md; reference decoder tools/formats/lzw.py.
//
// Globals in G (vars.js): LZWBuff (the shared read pointer, a Mem), LZWData
// (DATA, = 0 here), nbits, extra_bits, max_value, max_free, flush_code,
// next_code, prefix_code (Mem, 5021 words), oldcode, incode,
// append_character (Mem, 5021 bytes), decode_stack (Int8Array(4000)),
// input_bit_count, input_bit_buffer, LZWFileSize, LZWDataSize, inbuff,
// LZWInBuf, finchar, lz_running; arc_length (archive.c).
//
// NATIVE PORT (ENGINE.md): fh is an E.assets stream (arc_open); Read/Seek
// are E.assets.read/seek. AllocMem'd buffers are zeroed byte buffers
// (cbuf, a C pointer {buf, off}); FreeMem only drops the reference.
//
// @sync: every function (no waiting). Deviations: the #asm bodies
// (ReadLZWBuff, input_code, the decode loop with its MOVEM save/restore)
// are JS on the same globals; the MOVEM pair has no JS equivalent and is
// dropped. ReadLZWBuff(dest, 0) would copy 4 GB in the original; here it
// throws. Reading &last_byte / &LZWDataSize goes through scratch buffers.
import { E, G, cbuf, defineUnit, os, padd, ref, s16, s32, s8, u16 } from "../runtime/core.js";

defineUnit('lz', () => {
  // a C pointer {buf, off} from a pointer or a typed array (its first byte)
  const asMem = p => p.buf ? p : {buf: new Uint8Array(p.buffer), off: p.byteOffset};
  const alloc = n => cbuf(n);         // AllocMem(n, MEMF_PUBLIC[|MEMF_CLEAR]): a zeroed byte buffer
  const MEMF_PUBLIC = 1;
  const MEMF_PUBLIC_CLEAR = 0x10001;    // MEMF_PUBLIC | MEMF_CLEAR
  const OFFSET_BEGINNING = -1, OFFSET_CURRENT = 0, OFFSET_END = 1;
  const TABLE_SIZE = 5021;              // dictionary entries (Nelson's hash size)
  const INIT_BITS = 9;                  // code width at the start of the data
  const MAX_BITS = 12;                  // widest code
  const FIRST_CODE = 256;               // first string code; 0-255 are bytes
  const LZ_TAG_SIZE = 2;                // "LZ"
  const LZ_HEADER_SIZE = 7;             // tag, last byte, 4-byte unpacked size

  G.LZWData = 0;                        // the unpacked (or plain) data, 0 if none

  /* $204A6
   * AllocLZWTables(): the two dictionary tables, allocated once by main(). */
  function AllocLZWTables(){
    G.prefix_code = alloc(TABLE_SIZE * 2);
    G.append_character = alloc(TABLE_SIZE);
  }

  /* $204D6
   * FreeLZWTables(): frees them; main()'s exit path. */
  function FreeLZWTables(){
    G.prefix_code = 0;                  // FreeMem(prefix_code, TABLE_SIZE * 2)
    G.append_character = 0;             // FreeMem(append_character, TABLE_SIZE)
  }

  /* $204FA
   * ReadLZWBuff(dest, len): copy len bytes from LZWBuff to dest and advance
   * LZWBuff past them; a Read() from the buffer. No end check. (asm body) */
  function ReadLZWBuff(dest, len){
    const a0 = asMem(dest), a1 = asMem(G.LZWBuff);
    let d0 = Number(len);
    if (d0 === 0) throw new Error('ReadLZWBuff: len 0 (copies 4 GB in the original)');
    a0.buf.set(a1.buf.subarray(a1.off, a1.off + d0), a0.off);   // rlzw: byte copy loop
    G.LZWBuff = padd(a1, d0);           // advance past what was read
  }

  /* $20518
   * init_codesize(): 9-bit codes, end code $1FF, widen code $1FE, next 256. */
  function init_codesize(){
    G.nbits = INIT_BITS;
    G.extra_bits = INIT_BITS - 8;
    G.max_value = (1 << INIT_BITS) - 1;
    G.flush_code = G.max_value - 1;
    G.max_free = G.max_value - 2;
    G.next_code = FIRST_CODE;
  }

  /* $2054C
   * inc_codesize(): on a flush code: new dictionary and, below 12 bits,
   * one bit wider codes. */
  function inc_codesize(){
    G.next_code = FIRST_CODE;
    if (G.nbits < MAX_BITS) {
      G.nbits++;
      G.extra_bits = G.nbits - 8;
      G.max_value = (1 << G.nbits) - 1;
      G.flush_code = G.max_value - 1;
      G.max_free = G.max_value - 2;
    }
  }

  /* $20592
   * input_code(): the next nbits-bit code. Refills the 32-bit window a byte
   * at a time (each byte under the bits held) while 24 or fewer bits are
   * held, then takes the top nbits bits. (asm body) */
  function input_code(){
    let d0 = G.input_bit_count;         // bits held
    const a0 = asMem(G.inbuff);         // next packed byte
    let o = a0.off;
    while (d0 <= 24) {                  // start_ic_loop
      const d1 = a0.buf[o++] | 0;       // next byte (0 past the end)
      G.input_bit_buffer = (G.input_bit_buffer | (d1 << (24 - d0))) >>> 0;
      d0 += 8;
    }
    G.inbuff = {buf: a0.buf, off: o, size: a0.size};            // end_ic_loop
    const d2 = G.nbits;
    d0 -= d2;                           // input_bit_count -= nbits
    G.input_bit_count = d0;
    const code = G.input_bit_buffer >>> (32 - d2);              // the top nbits bits
    G.input_bit_buffer = (G.input_bit_buffer << d2) >>> 0;      // drop them
    return code;
  }

  /* $205DE
   * lz_nop(): empty; nothing calls it. */
  function lz_nop(){
  }

  /* $205E6
   * OpenLZWBuff(fh): read the file open on fh (arc_open) whole into memory
   * and point LZWData and LZWBuff at its contents, unpacked if it starts
   * with "LZ". The length is arc_length for an archive member, else the
   * file's size (Seek to the end, Seek back: the second returns the end).
   * The code stream leaves out the last byte, which the header holds. */
  function OpenLZWBuff(fh){
    const tag = cbuf(LZ_TAG_SIZE + 1);
    const last_byte = cbuf(1);

    /* How many bytes to read: the archive member's length or the file's */
    if (G.arc_length)
      G.LZWFileSize = G.arc_length;
    else {
      E.assets.seek(fh, 0, OFFSET_END);
      G.LZWFileSize = E.assets.seek(fh, 0, OFFSET_BEGINNING);
    }
    G.inbuff = G.LZWInBuf = alloc(G.LZWFileSize);

    /* Peek at the first two bytes for the "LZ" tag */
    E.assets.read(fh, tag, LZ_TAG_SIZE);
    tag.buf[LZ_TAG_SIZE] = 0;
    if (os.strcmp('LZ', tag)) {
      /* not packed: put the tag back and read the file as it is */
      G.LZWData = G.inbuff;
      G.LZWBuff = G.inbuff;
      G.LZWDataSize = G.LZWFileSize;
      E.assets.seek(fh, -LZ_TAG_SIZE, OFFSET_CURRENT);
      E.assets.read(fh, G.inbuff, G.LZWFileSize);
      return;
    } else {
      /* movem.l d0-d7/a0-a7,-(sp): nothing to save in JS */
      /* rest of the header, then the code stream into LZWInBuf */
      E.assets.read(fh, last_byte, 1);
      const t = ref(0);
      E.assets.read(fh, t, 4);
      G.LZWDataSize = s32(t.v);
      E.assets.read(fh, G.inbuff, G.LZWFileSize - LZ_HEADER_SIZE);
      /* output buffer; LZWBuff is the write pointer while unpacking */
      G.LZWBuff = G.LZWData = alloc(G.LZWDataSize);
      init_codesize();
      G.lz_running = 1;
      G.input_bit_count = 0;
      G.input_bit_buffer = 0;

      // ---- the #asm decode loop ----
      const ds = G.decode_stack;                    // a string's bytes, last first
      const app = asMem(G.append_character), pre = asMem(G.prefix_code);
      const out = asMem(G.LZWBuff);
      let w = out.off;                              // LZWBuff as an index
      let d0, a0;
      start_loop:
      for (;;) {
        // A new dictionary: the first code is always a single byte.
        if (!G.lz_running) break;
        d0 = input_code();
        G.oldcode = s16(d0);
        if (d0 === u16(G.max_value)) break;         // end of data
        G.finchar = s8(d0);                         // a byte is its own first byte
        out.buf[w++] = d0;                          // output the byte
        // Main loop: one code, one string of output, one new dictionary entry.
        for (;;) {                                  // start_mid_loop
          d0 = input_code();
          G.incode = s16(d0);
          if (d0 === u16(G.flush_code)) {           // end_mid_loop: widen codes,
            inc_codesize();                         // new dictionary
            continue start_loop;
          }
          if (d0 === u16(G.max_value)) break start_loop;   // end of data
          a0 = 0;                                   // a0 = &decode_stack[0]
          if (!(s16(d0) < G.next_code)) {
            // KwKwK: the previous string plus its first byte
            ds[a0] = G.finchar;
            a0++;
            d0 = G.oldcode;
          }
          // walk_ds: follow the prefix chain, pushing each string's last byte
          d0 = s16(d0);
          while (d0 > 255) {
            ds[a0++] = app.buf[app.off + d0];
            d0 = s16((pre.buf[pre.off + 2 * d0] << 8) | pre.buf[pre.off + 2 * d0 + 1]);
          }
          // end_ds: the string's first byte
          ds[a0] = d0;
          G.finchar = ds[a0];
          // output the stack top down (d0 = a0 bytes - 1, DBF count)
          for (let k = a0; k >= 0; k--) out.buf[w++] = ds[k];
          // end_wb; new entry: previous string plus this string's first byte
          const nc = G.next_code;
          app.buf[app.off + nc] = G.finchar;
          pre.buf[pre.off + 2 * nc] = G.oldcode >> 8;
          pre.buf[pre.off + 2 * nc + 1] = G.oldcode;
          G.next_code = s16(G.next_code + 1);
          G.oldcode = G.incode;
        }
      }
      G.LZWBuff = {buf: out.buf, off: w, size: out.size};
      // end_loop: movem.l (sp)+,d0-d7/a0-a7

      /* rewind the read pointer and add the byte the codes leave out */
      G.LZWBuff = G.LZWData;
      G.LZWBuff.buf[G.LZWBuff.off + G.LZWDataSize - 1] = last_byte.buf[0];
      /* the packed copy is no longer needed */
      G.LZWInBuf = G.inbuff = 0;        // FreeMem(LZWInBuf, LZWFileSize)
    }
  }

  /* $207F0
   * CloseLZWBuff(): free the data buffer and clear LZWData. */
  function CloseLZWBuff(){
    if (G.LZWData) {
      /* FreeMem(LZWData, LZWDataSize): the buffer is garbage now */
      G.LZWData = 0;
    }
  }

  return { AllocLZWTables, FreeLZWTables, ReadLZWBuff, init_codesize, inc_codesize,
           input_code, lz_nop, OpenLZWBuff, CloseLZWBuff };
});

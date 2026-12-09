// runtime/engine/topaz8.js - the ROM font topaz 8 as an E.gfx font
// (E.gfx.topaz8, E.gfx.font('topaz.font', 8), E.gl.InitRastPort's default).
// Owner: gfx.
//
// NOT the exact Kickstart 1.3 bitmap: the ROM is not available and the
// glyphs could not be reproduced from memory pixel for pixel. These are
// 8 x 8 glyphs in topaz's metrics (YSize 8, XSize 8, Baseline 6, fixed
// width, LoChar 32, HiChar 255, two-pixel stems, capitals on rows 0-6,
// descenders on row 7), from the public-domain font8x8_basic table (after
// the IBM PC ROM font, which topaz closely resembles). 32-126 have glyphs;
// 160 is a space; 127-159 and 161-255 draw an open box. Normal play never
// shows topaz: every text the game draws uses newnem.font.
import { E, G } from "../core.js";

(() => {
  // 95 glyphs (32..126), 8 rows each, hex bytes, bit 7 = leftmost pixel
  const G = [
    '0000000000000000', '183C3C1818001800', '6C6C000000000000', '6C6CFE6CFE6C6C00',
    '307CC0780CF83000', '00C6CC183066C600', '386C3876DCCC7600', '6060C00000000000',
    '1830606060301800', '6030181818306000', '00663CFF3C660000', '003030FC30300000',
    '0000000000303060', '000000FC00000000', '0000000000303000', '060C183060C08000',
    '7CC6CEDEF6E67C00', '307030303030FC00', '78CC0C3860CCFC00', '78CC0C380CCC7800',
    '1C3C6CCCFE0C1E00', 'FCC0F80C0CCC7800', '3860C0F8CCCC7800', 'FCCC0C1830303000',
    '78CCCC78CCCC7800', '78CCCC7C0C187000', '0030300000303000', '0030300000303060',
    '183060C060301800', '0000FC0000FC0000', '6030180C18306000', '78CC0C1830003000',
    '7CC6DEDEDEC07800', '3078CCCCFCCCCC00', 'FC66667C6666FC00', '3C66C0C0C0663C00',
    'F86C6666666CF800', 'FE6268786862FE00', 'FE6268786860F000', '3C66C0C0CE663E00',
    'CCCCCCFCCCCCCC00', '7830303030307800', '1E0C0C0CCCCC7800', 'E6666C786C66E600',
    'F06060606266FE00', 'C6EEFEFED6C6C600', 'C6E6F6DECEC6C600', '386CC6C6C66C3800',
    'FC66667C6060F000', '78CCCCCCDC781C00', 'FC66667C6C66E600', '78CCE0701CCC7800',
    'FCB4303030307800', 'CCCCCCCCCCCCFC00', 'CCCCCCCCCC783000', 'C6C6C6D6FEEEC600',
    'C6C66C38386CC600', 'CCCCCC7830307800', 'FEC68C183266FE00', '7860606060607800',
    'C06030180C060200', '7818181818187800', '10386CC600000000', '00000000000000FF',
    '3030180000000000', '0000780C7CCC7600', 'E060607C6666DC00', '000078CCC0CC7800',
    '1C0C0C7CCCCC7600', '000078CCFCC07800', '386C60F06060F000', '000076CCCC7C0CF8',
    'E0606C766666E600', '3000703030307800', '0C000C0C0CCCCC78', 'E060666C786CE600',
    '7030303030307800', '0000CCFEFED6C600', '0000F8CCCCCCCC00', '000078CCCCCC7800',
    '0000DC66667C60F0', '000076CCCC7C0C1E', '0000DC766660F000', '00007CC0780CF800',
    '10307C3030341800', '0000CCCCCCCC7600', '0000CCCCCC783000', '0000C6D6FEFE6C00',
    '0000C66C386CC600', '0000CCCCCC7C0CF8', '0000FC983064FC00', '1C3030E030301C00',
    '1818180018181800', 'E030301C3030E000', '76DC000000000000',
  ];
  const BOX = '00007E4242427E00';
  const LO = 32, HI = 255, N = HI - LO + 2;           // + the "not defined" glyph
  const data = new Uint8Array(N * 8), loc = new Uint32Array(N);
  for (let i = 0; i < N; i++){
    const c = LO + i;
    const hex = c <= 126 ? G[c - LO] : c === 160 ? '0000000000000000' : BOX;
    for (let r = 0; r < 8; r++) data[r * N + i] = parseInt(hex.substr(r * 2, 2), 16);
    loc[i] = ((i * 8) << 16) | 8;
  }
  const topaz8 = {
    tf_YSize: 8, tf_Style: 0, tf_Flags: 0x41 /*FPF_ROMFONT | FPF_DESIGNED*/, tf_XSize: 8,
    tf_Baseline: 6, tf_BoldSmear: 1, tf_Accessors: 1, tf_LoChar: LO, tf_HiChar: HI,
    tf_CharData: data, tf_Modulo: N, tf_CharLoc: loc, tf_CharSpace: 0, tf_CharKern: 0,
    name: 'topaz.font',
  };
  E.gfx.topaz8 = topaz8;
})();

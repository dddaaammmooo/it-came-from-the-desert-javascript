// tools/adf/media.js: the accepted disk images, from amiga-exposed/it-came-from-the-desert config/media.tsv (names,
// sizes and SHA-256 only). The extractor reads a disk image only when its SHA-256 is one of these.

export const MEDIA = Object.freeze([
  Object.freeze({ id: "disk1", volume: "Desert1", name: `It Came From The Desert (Disk 1 of 3).adf`, format: "adf", size: 901120, sha256: "14ecaee2c60c2f4666e43fb299b7f9ec1e9dfb65d938c4147e4e138f0fdb0cdf" }),
  Object.freeze({ id: "disk2", volume: "Desert2", name: `It Came From The Desert (Disk 2 of 3).adf`, format: "adf", size: 901120, sha256: "d66b4612e633cbf1b3766a6559756a04305daae8bbdf2278661fcef4c76e8a95" }),
  Object.freeze({ id: "disk3", volume: "Desert3", name: `It Came From The Desert (Disk 3 of 3).adf`, format: "adf", size: 901120, sha256: "5541e04883415c8b665cdad96e413d83d671e04be9f8d688b4e1ee52c5f54e65" }),
]);

// Gera os ícones PNG do PWA no build (sem dependência: PNG via zlib do Node).
// Ícone: fundo teal, faixa xadrez cereja/creme, balão de conversa creme com R.
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const TEAL = [15, 111, 106], CREME = [253, 246, 227], CEREJA = [193, 39, 45];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(tipo, dados) {
  const len = Buffer.alloc(4); len.writeUInt32BE(dados.length);
  const corpo = Buffer.concat([Buffer.from(tipo), dados]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(corpo));
  return Buffer.concat([len, corpo, crc]);
}
function png(tam, pixel) {
  const linhas = [];
  for (let y = 0; y < tam; y++) {
    const linha = Buffer.alloc(1 + tam * 3);
    for (let x = 0; x < tam; x++) {
      const [r, g, b] = pixel(x, y, tam);
      linha[1 + x * 3] = r; linha[2 + x * 3] = g; linha[3 + x * 3] = b;
    }
    linhas.push(linha);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(tam, 0); ihdr.writeUInt32BE(tam, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8 bits, RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(linhas))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// R desenhado em grade 5x7
const R = ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"];
function desenho(margem) {
  return (x, y, tam) => {
    const q = Math.max(8, Math.floor(tam / 16));
    if (y < q * 2) return (Math.floor(x / q) + Math.floor(y / q)) % 2 === 0 ? CEREJA : CREME;
    const m = tam * 0.16 + margem, topo = tam * 0.30 + margem * 0.5, base = tam * 0.72 - margem * 0.5;
    const rabo = x > tam * 0.34 && x < tam * 0.34 + (y - base) * 0.9 && y >= base && y < tam * 0.88 - margem * 0.5;
    if ((x >= m && x <= tam - m && y >= topo && y <= base) || rabo) {
      const gx = Math.floor((x - tam * 0.36) / (tam * 0.056));
      const gy = Math.floor((y - tam * 0.38) / (tam * 0.04));
      if (gx >= 0 && gx < 5 && gy >= 0 && gy < 7 && R[gy][gx] === "#") return CEREJA;
      return CREME;
    }
    return TEAL;
  };
}

fs.mkdirSync(publicDir, { recursive: true });
for (const [nome, tam, margem] of [
  ["icon-192.png", 192, 0],
  ["icon-512.png", 512, 0],
  ["icon-maskable-512.png", 512, 70],
  ["apple-touch-icon.png", 180, 0],
]) {
  fs.writeFileSync(path.join(publicDir, nome), png(tam, desenho(margem)));
  console.log("ícone gerado:", nome);
}

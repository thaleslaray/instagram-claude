// PNG de verdade para os testes (e para a captura da prévia): um degradê com um círculo, em RGB, sem biblioteca nenhuma.

import { crc32, deflateSync } from "node:zlib";

export type Cor = readonly [number, number, number];

function pedaco(tipo: string, dados: Buffer): Buffer {
  const cabeca = Buffer.alloc(8);
  cabeca.writeUInt32BE(dados.length, 0);
  cabeca.write(tipo, 4, "ascii");
  const resto = Buffer.concat([Buffer.from(tipo, "ascii"), dados]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(resto) >>> 0, 0);
  return Buffer.concat([cabeca, dados, crc]);
}

/** Um PNG `largura` × `altura`: degradê na diagonal de `de` até `para`, com um círculo claro no meio. */
export function png(largura: number, altura: number, de: Cor = [32, 120, 220], para: Cor = [240, 90, 160]): Buffer {
  const linhas: Buffer[] = [];
  const cx = largura / 2;
  const cy = altura / 2;
  const raio = Math.min(largura, altura) * 0.28;
  for (let y = 0; y < altura; y++) {
    const linha = Buffer.alloc(1 + largura * 3);
    for (let x = 0; x < largura; x++) {
      const t = (x / largura + y / altura) / 2;
      let rgb: Cor = [Math.round(de[0] + (para[0] - de[0]) * t), Math.round(de[1] + (para[1] - de[1]) * t), Math.round(de[2] + (para[2] - de[2]) * t)];
      if ((x - cx) ** 2 + (y - cy) ** 2 < raio ** 2) rgb = [255, 255, 255];
      linha[1 + x * 3] = rgb[0];
      linha[2 + x * 3] = rgb[1];
      linha[3 + x * 3] = rgb[2];
    }
    linhas.push(linha);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0);
  ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8; // 8 bits por canal
  ihdr[9] = 2; // RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pedaco("IHDR", ihdr), pedaco("IDAT", deflateSync(Buffer.concat(linhas))), pedaco("IEND", Buffer.alloc(0))]);
}

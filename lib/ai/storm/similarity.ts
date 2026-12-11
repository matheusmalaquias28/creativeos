import sharp from "sharp";

// dHash em dois eixos. Apenas um alerta para comparação visual pelo OpenBot.
// Nunca reprova uma arte só por ter estrutura parecida com a campanha.
export async function fingerprint(buffer: Buffer): Promise<string | null> {
  const pixels = await sharp(buffer).resize(9, 9, { fit: "fill" }).removeAlpha().greyscale().raw().toBuffer();
  const bits = Buffer.alloc(16);
  let edges = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = y * 9 + x;
      for (const [axis, offset] of [1, 9].entries()) {
        const delta = pixels[i] - pixels[i + offset];
        if (Math.abs(delta) > 8) edges++;
        if (delta > 0) bits[axis * 8 + y] |= 1 << x;
      }
    }
  }
  return edges < 16 ? null : bits.toString("hex");
}

export function closeMatch(a: string, b: string) {
  const left = Buffer.from(a, "hex"),
    right = Buffer.from(b, "hex");
  if (left.length !== 16 || right.length !== 16) return false;
  let differences = 0;
  for (let i = 0; i < 16; i++) {
    let n = left[i] ^ right[i];
    while (n) {
      differences++;
      n &= n - 1;
    }
  }
  return differences <= 12;
}

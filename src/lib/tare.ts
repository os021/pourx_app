/** Net weight after tare, rounded to the scale's 0.1 g resolution (BRW-1). */
export const net = (raw: number, offset: number): number =>
  Math.round((raw - offset) * 10) / 10 + 0; // `+ 0` turns -0 into 0

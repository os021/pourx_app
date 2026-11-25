/** Brew ratio (BRW-5). Progress is a plain number (1.04 = 104 %); only components format. */
const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;

export const targetWater = (dose: number | null, ratio: number | null): number | null =>
  positive(dose) && positive(ratio) ? Math.round(dose * ratio * 10) / 10 : null;

export const progress = (netG: number, target: number | null): number | null =>
  positive(target) ? Math.max(0, netG) / target : null;

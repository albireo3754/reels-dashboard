/** Python semantics the renderer's layout depends on: banker's rounding, %g and random.Random. */
export function pyRound(x: number): number {
  const floor = Math.floor(x);
  const rest = x - floor;
  if (rest < 0.5) return floor;
  if (rest > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}
export const floorDiv = (a: number, b: number) => Math.floor(a / b);
/** Python's "{:g}" for finite numbers. */
export function formatG(value: number): string {
  if (value === 0) return "0";
  const exponent = Math.floor(Math.log10(Math.abs(Number(value.toPrecision(6)))));
  if (exponent < -4 || exponent >= 6) {
    const [mantissa, power] = value.toExponential(5).split("e");
    const digits = power.replace(/^[+-]/, "").padStart(2, "0");
    return (mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa) + "e" + (power.startsWith("-") ? "-" : "+") + digits;
  }
  return String(Number(value.toPrecision(6)));
}
/** MT19937 with CPython's seeding and derived methods, so seeded textures keep their shape. */
export class PyRandom {
  private mt = new Uint32Array(624);
  private index = 624;
  constructor(seed: number) {
    this.init(19650218);
    const key = [seed >>> 0];
    let i = 1, j = 0;
    for (let k = Math.max(624, key.length); k; k--) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = ((this.mt[i] ^ Math.imul(prev, 1664525)) + key[j] + j) >>> 0;
      i++; j++;
      if (i >= 624) { this.mt[0] = this.mt[623]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (let k = 623; k; k--) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = ((this.mt[i] ^ Math.imul(prev, 1566083941)) - i) >>> 0;
      i++;
      if (i >= 624) { this.mt[0] = this.mt[623]; i = 1; }
    }
    this.mt[0] = 0x80000000;
  }
  private init(seed: number) {
    this.mt[0] = seed >>> 0;
    for (let i = 1; i < 624; i++) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30);
      this.mt[i] = (Math.imul(prev, 1812433253) + i) >>> 0;
    }
    this.index = 624;
  }
  private next(): number {
    if (this.index >= 624) {
      for (let k = 0; k < 624; k++) {
        const y = (this.mt[k] & 0x80000000) | (this.mt[(k + 1) % 624] & 0x7fffffff);
        this.mt[k] = (this.mt[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0;
      }
      this.index = 0;
    }
    let y = this.mt[this.index++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }
  random(): number {
    const a = this.next() >>> 5, b = this.next() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }
  private below(n: number): number {
    const bits = 32 - Math.clz32(n);
    let value: number;
    do value = this.next() >>> (32 - bits); while (value >= n);
    return value;
  }
  randrange(start: number, stop?: number): number {
    return stop === undefined ? this.below(start) : start + this.below(stop - start);
  }
  uniform(a: number, b: number): number {
    return a + (b - a) * this.random();
  }
}

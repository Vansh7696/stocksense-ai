/**
 * StockSense AI — Fixed-Point Scaled BigInt Financial Math (Scale = 10,000 -> 0.0001 INR)
 * Eliminates IEEE-754 floating-point drift across monetary balances, cost basis, and P&L math.
 */

export const DECIMAL_SCALE = 10000n;
const HALF_SCALE = 5000n;

/**
 * Parses a decimal string, Prisma Decimal, number, or bigint into a scaled BigInt (x 10^4)
 * using deterministic ROUND_HALF_UP rounding for extra fractional digits.
 *
 * @param {string|number|bigint|Object} value
 * @returns {bigint}
 */
export function parseScaled(value) {
  if (typeof value === 'bigint') {
    return value * DECIMAL_SCALE;
  }
  if (value === null || value === undefined || value === '') {
    throw new TypeError('Financial decimal value cannot be empty');
  }

  let raw;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError('Financial decimal value must be finite');
    }
    raw = value.toFixed(6);
  } else if (typeof value === 'object' && typeof value.toString === 'function') {
    raw = value.toString();
  } else {
    raw = String(value);
  }

  const trimmed = raw.trim();
  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    throw new TypeError(`Invalid financial decimal format: "${trimmed}"`);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = BigInt(match[2]);
  const fracRaw = match[3] || '';
  const padded = fracRaw.padEnd(5, '0');
  const firstFour = BigInt(padded.slice(0, 4));
  const fifthDigit = Number(padded[4]);

  let magnitude = intPart * DECIMAL_SCALE + firstFour;
  if (fifthDigit >= 5) {
    magnitude += 1n;
  }
  return sign * magnitude;
}

/**
 * Formats a scaled BigInt into a canonical decimal string with fixed fractional digits.
 *
 * @param {bigint} scaled
 * @param {number} [decimals=4]
 * @returns {string}
 */
export function formatScaled(scaled, decimals = 4) {
  if (typeof scaled !== 'bigint') {
    throw new TypeError('Expected scaled bigint');
  }
  const sign = scaled < 0n ? '-' : '';
  const abs = scaled < 0n ? -scaled : scaled;

  let roundedAbs = abs;
  if (decimals === 2) {
    const rem = abs % 100n;
    roundedAbs = abs / 100n + (rem >= 50n ? 1n : 0n);
    const whole = roundedAbs / 100n;
    const frac = (roundedAbs % 100n).toString().padStart(2, '0');
    return `${sign}${whole}.${frac}`;
  }

  const whole = roundedAbs / DECIMAL_SCALE;
  const frac = (roundedAbs % DECIMAL_SCALE).toString().padStart(4, '0');
  return `${sign}${whole}.${frac}`;
}

/**
 * Converts a scaled BigInt into a finite JS number rounded to 4 decimal places for JSON serialization.
 */
export function scaledToNumber(scaled, decimals = 4) {
  return Number(formatScaled(scaled, decimals));
}

export function addScaled(a, b) {
  return a + b;
}

export function subScaled(a, b) {
  return a - b;
}

export function sumScaled(items = []) {
  let total = 0n;
  for (const item of items) {
    total += item;
  }
  return total;
}

/**
 * Multiplies a scaled monetary value by a positive integer share quantity without precision loss.
 */
export function mulIntScaled(scaledPrice, intQuantity) {
  if (!Number.isInteger(intQuantity)) {
    throw new TypeError('Share quantity must be an exact integer');
  }
  return scaledPrice * BigInt(intQuantity);
}

/**
 * Divides a scaled value by a positive integer divisor using deterministic ROUND_HALF_UP.
 */
export function divByIntScaled(scaledNumerator, intDivisor) {
  if (!Number.isInteger(intDivisor) || intDivisor <= 0) {
    throw new RangeError('Divisor must be a positive integer');
  }
  const div = BigInt(intDivisor);
  const sign = scaledNumerator < 0n ? -1n : 1n;
  const abs = scaledNumerator < 0n ? -scaledNumerator : scaledNumerator;
  const quotient = abs / div;
  const remainder = abs % div;
  const rounded = remainder * 2n >= div ? quotient + 1n : quotient;
  return sign * rounded;
}

/**
 * Computes signed percentage ((numerator / denominator) * 100) with ROUND_HALF_UP to 2 decimals.
 */
export function computePct(numeratorScaled, denominatorScaled) {
  if (denominatorScaled <= 0n) return 0;
  const sign = numeratorScaled < 0n ? -1n : 1n;
  const absNum = numeratorScaled < 0n ? -numeratorScaled : numeratorScaled;
  // Scale to 100 * 100 = 10_000 (percent * 100) for exact 2-decimal percentage rounding
  const scaledPct = absNum * 10000n;
  const q = scaledPct / denominatorScaled;
  const r = scaledPct % denominatorScaled;
  const rounded = r * 2n >= denominatorScaled ? q + 1n : q;
  return Number((sign * rounded).toString()) / 100;
}

/**
 * Computes weighted average cost after adding shares at an execution/purchase price.
 */
export function computeWeightedAverageAddition({
  oldQty = 0,
  oldInvestedScaled = 0n,
  addQty,
  addUnitPriceScaled,
}) {
  if (!Number.isInteger(addQty) || addQty <= 0) {
    throw new RangeError('Added share quantity must be a positive integer');
  }
  if (addUnitPriceScaled <= 0n) {
    throw new RangeError('Unit purchase price must be greater than zero');
  }
  const addedInvestedScaled = mulIntScaled(addUnitPriceScaled, addQty);
  const newQty = oldQty + addQty;
  const newInvestedScaled = oldInvestedScaled + addedInvestedScaled;
  const newAvgPriceScaled = oldQty === 0
    ? addUnitPriceScaled
    : divByIntScaled(newInvestedScaled, newQty);

  return {
    newQty,
    addedInvestedScaled,
    newInvestedScaled,
    newAvgPriceScaled,
  };
}

// Use server-side, lab-scoped catalogue records as the source of truth for
// available tests and default prices. Authenticated collectors and associates
// with billing access may supply a per-patient override pricePaise for a test
// line; discounts/payment status are always computed server-side.
// A visit-specific fee can only be accepted after the caller checks the user's
// billing permission; otherwise use the lab's trusted default.
export function chooseCollectionFee(defaultFeePaise, requestedFeePaise) {
  const valid = value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000000;
  if (!valid(defaultFeePaise) || (requestedFeePaise !== undefined && !valid(requestedFeePaise))) throw new Error('Invalid collection fee');
  return requestedFeePaise === undefined ? defaultFeePaise : requestedFeePaise;
}

export function priceCollectorBooking({ items, catalogue, collectionFeePaise, amountPaidPaise, paymentMode }) {
  if (!Array.isArray(items) || !items.length || items.length > 100 || !Array.isArray(catalogue)) throw new Error('Select at least one valid test');
  if (!Number.isSafeInteger(amountPaidPaise) || amountPaidPaise < 0 || amountPaidPaise > 100000000000) throw new Error('Invalid payment amount');
  if (!Number.isSafeInteger(collectionFeePaise) || collectionFeePaise < 0 || collectionFeePaise > 100000000000) throw new Error('Invalid collection fee');
  if (!['cash', 'upi', 'card'].includes(paymentMode)) throw new Error('Invalid payment mode');
  const selected = new Set();
  const available = new Map();
  for (const test of catalogue) {
    if (!test || test.active !== true) continue;
    available.set(test.testKey, available.has(test.testKey) ? null : test);
  }
  const lines = [];
  let subtotalPaise = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => key !== 'testKey' && key !== 'pricePaise')
      || typeof item.testKey !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.testKey) || selected.has(item.testKey)) throw new Error('Invalid test selection');
    if (item.pricePaise !== undefined && (!Number.isSafeInteger(item.pricePaise) || item.pricePaise < 0 || item.pricePaise > 100000000000)) {
      throw new Error('Invalid test price');
    }
    selected.add(item.testKey);
    const test = available.get(item.testKey);
    if (!test || !Number.isSafeInteger(test.pricePaise) || test.pricePaise < 0
      || test.pricePaise > 100000000000 || typeof test.name !== 'string' || !test.name.trim()) throw new Error('A selected test is unavailable');
    const unitPricePaise = item.pricePaise === undefined ? test.pricePaise : item.pricePaise;
    subtotalPaise += unitPricePaise;
    if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise > 100000000000) throw new Error('Total is too large');
    lines.push({ testKey: item.testKey, name: test.name, ...(typeof test.code === 'string' ? {code:test.code} : {}), pricePaise: unitPricePaise });
  }
  const totalPaise = subtotalPaise + collectionFeePaise;
  if (!Number.isSafeInteger(totalPaise) || totalPaise > 100000000000) throw new Error('Total is too large');
  if (amountPaidPaise > totalPaise) throw new Error('Payment exceeds the bill total');
  const duePaise = totalPaise - amountPaidPaise;
  return { lines, subtotalPaise, collectionFeePaise, totalPaise, amountPaidPaise, duePaise, paymentMode,
    paymentStatus: duePaise === 0 ? 'paid' : amountPaidPaise > 0 ? 'partial' : 'due' };
}

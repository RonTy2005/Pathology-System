// Use only server-side, lab-scoped catalogue records. The browser may choose
// tests but may never supply their prices, discounts, or payment status.
export function priceCollectorBooking({ items, catalogue, amountPaidPaise, paymentMode }) {
  if (!Array.isArray(items) || !items.length || items.length > 100 || !Array.isArray(catalogue)) throw new Error('Select at least one valid test');
  if (!Number.isSafeInteger(amountPaidPaise) || amountPaidPaise < 0 || amountPaidPaise > 100000000000) throw new Error('Invalid payment amount');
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
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => key !== 'testKey')
      || typeof item.testKey !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.testKey) || selected.has(item.testKey)) throw new Error('Invalid test selection');
    selected.add(item.testKey);
    const test = available.get(item.testKey);
    if (!test || !Number.isSafeInteger(test.pricePaise) || test.pricePaise < 0
      || test.pricePaise > 100000000000 || typeof test.name !== 'string' || !test.name.trim()) throw new Error('A selected test is unavailable');
    subtotalPaise += test.pricePaise;
    if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise > 100000000000) throw new Error('Total is too large');
    lines.push({ testKey: item.testKey, name: test.name, pricePaise: test.pricePaise });
  }
  if (amountPaidPaise > subtotalPaise) throw new Error('Payment exceeds the bill total');
  const duePaise = subtotalPaise - amountPaidPaise;
  return { lines, subtotalPaise, totalPaise: subtotalPaise, amountPaidPaise, duePaise, paymentMode,
    paymentStatus: duePaise === 0 ? 'paid' : amountPaidPaise > 0 ? 'partial' : 'due' };
}

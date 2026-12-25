// Made-up data for the demo. The same numbers of documents as the app's own sample shop.
export const SAMPLE_DB = 'rr_demo_shop';
export const LIBRARY_DB = 'city_library';

const SEED = 20261224;
const FIRST_DAY = Date.UTC(2026, 0, 1);
const STATUSES = ['paid', 'packed', 'shipped', 'delivered', 'returned'];
const CITIES = ['Pune', 'Delhi', 'Chennai', 'Jaipur', 'Kochi'];
const COLOURS = ['red', 'green', 'blue', 'black'];

// A small random generator (mulberry32): the same seed always gives the same numbers.
function randomFrom(seed) {
  let state = seed;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * limit);
  };
}

const idFor = (kind, number) => ({ $oid: `${kind}${number.toString(16).padStart(23, '0')}` });
const pick = (random, list) => list[random(list.length)];
const day = (random) => new Date(FIRST_DAY + random(350 * 24 * 60) * 60_000).toISOString();
const money = (paise) => (paise / 100).toFixed(2);
const many = (count, make) => Array.from({ length: count }, (_, n) => make(n));

// A collection is { documents, indexes }.
export function makeShop() {
  const random = randomFrom(SEED);
  return new Map([
    ['customers', {
      indexes: [{ key: { handle: 1 }, name: 'handle_1', unique: true }],
      documents: many(2000, (n) => ({
        _id: idFor('2', n),
        handle: `customer-${n}`,
        city: pick(random, CITIES),
        joinedAt: day(random),
      })),
    }],
    ['orders', {
      indexes: [
        { key: { orderNumber: 1 }, name: 'orderNumber_1', unique: true },
        { key: { status: 1, placedAt: -1 }, name: 'status_1_placedAt_-1' },
      ],
      documents: many(50_000, (n) => ({
        _id: idFor('3', n),
        orderNumber: 100_000 + n,
        customerId: idFor('2', random(2000)),
        productId: idFor('1', random(200)),
        quantity: 1 + random(5),
        status: pick(random, STATUSES),
        placedAt: day(random),
        total: money(1000 + random(1_000_000)),
      })),
    }],
    ['products', {
      indexes: [{ key: { sku: 1 }, name: 'sku_1', unique: true }],
      documents: many(200, (n) => ({
        _id: idFor('1', n),
        sku: `SKU-${n}`,
        name: `${pick(random, COLOURS)} item ${n}`,
        price: money(1000 + random(200_000)),
        stock: random(500),
      })),
    }],
  ]);
}

// Something else to register, so that the form can be tried.
export function makeLibrary() {
  const random = randomFrom(SEED + 1);
  return new Map([
    ['books', {
      indexes: [{ key: { shelf: 1 }, name: 'shelf_1' }],
      documents: many(1200, (n) => ({
        _id: idFor('4', n),
        title: `Book ${n}`,
        shelf: 1 + random(40),
      })),
    }],
    ['loans', {
      indexes: [],
      documents: many(300, (n) => ({
        _id: idFor('5', n),
        bookId: idFor('4', random(1200)),
        lentAt: day(random),
      })),
    }],
  ]);
}

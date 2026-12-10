import { eq } from 'drizzle-orm';
import { stockTransferLines } from '../../src/db/schema';
import { findLedgerMismatches } from '../../src/modules/inventory/stock-ledger';
import { Harness } from '../helpers/harness';

describe('Stock transfers', () => {
  let h: Harness;
  let owner: string;
  let cashier: string;
  let MAIN: string;
  let SO: string;
  let BREAD: string;
  let CROISSANT: string;

  beforeAll(async () => {
    h = await Harness.start();
    owner = await h.ownerToken();
    cashier = await h.cashierToken();
    MAIN = h.seed.outlets.main;
    SO = h.seed.outlets.branch;
    BREAD = h.seed.products['BRD-WHITE']; // 20 at MAIN
    CROISSANT = h.seed.products['PST-CROISSANT']; // 24 at MAIN
  });
  afterAll(async () => {
    expect(await findLedgerMismatches(h.db)).toEqual([]);
    await h.stop();
  });

  const create = (lines: { itemId: string; quantity: number }[], token = owner, from = MAIN, to = SO) =>
    h.api('POST', '/transfers', { token, body: { fromOutletId: from, toOutletId: to, lines } });

  it('creates a draft; nothing moves until dispatch', async () => {
    const t = await create([{ itemId: BREAD, quantity: 5 }]);
    expect(t.status).toBe(201);
    expect(t.body.status).toBe('DRAFT');
    expect(t.body.transferNo).toMatch(/^T-MAIN-\d{4}-\d{6}$/);
    expect(await h.balance(MAIN, BREAD)).toBe(20);
  });

  it('full receipt: MAIN goes down on dispatch, branch goes up on receipt', async () => {
    const t = await create([{ itemId: BREAD, quantity: 5 }, { itemId: CROISSANT, quantity: 4 }]);
    const d = await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
    expect(d.body.status).toBe('DISPATCHED');
    expect(await h.balance(MAIN, BREAD)).toBe(15);
    expect(await h.balance(SO, BREAD)).toBe(0); // in transit
    const r = await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: {} });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('RECEIVED');
    expect(await h.balance(SO, BREAD)).toBe(5);
    expect(await h.balance(SO, CROISSANT)).toBe(4);
    expect(r.body.receipts).toHaveLength(1);
  });

  it('partial receipts across several deliveries, then complete', async () => {
    const t = await create([{ itemId: BREAD, quantity: 6 }]);
    await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
    const lineId = t.body.lines[0].id;
    const p1 = await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: { lines: [{ lineId, quantity: 4 }], note: 'First crate' } });
    expect(p1.body.status).toBe('PARTIALLY_RECEIVED');
    expect(p1.body.lines[0].outstanding).toBe(2);
    expect(await h.balance(SO, BREAD)).toBe(9);
    const over = await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: { lines: [{ lineId, quantity: 3 }] } });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('OVER_RECEIPT');
    const p2 = await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: { lines: [{ lineId, quantity: 2 }] } });
    expect(p2.body.status).toBe('RECEIVED');
    expect(p2.body.receipts).toHaveLength(2);
    expect(await h.balance(SO, BREAD)).toBe(11);
  });

  it('owner closes a transfer short; the shortage is written off and traceable', async () => {
    const t = await create([{ itemId: CROISSANT, quantity: 5 }]);
    await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
    await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: { lines: [{ lineId: t.body.lines[0].id, quantity: 3 }] } });
    expect((await h.api('POST', `/transfers/${t.body.id}/close-short`, { token: cashier, body: { reason: 'crushed' } })).status).toBe(403);
    const c = await h.api('POST', `/transfers/${t.body.id}/close-short`, { token: owner, body: { reason: '2 croissants crushed in transit' } });
    expect(c.body.status).toBe('CLOSED_SHORT');
    expect(c.body.lines[0]).toMatchObject({ quantitySent: 5, quantityReceived: 3, quantityWrittenOff: 2, outstanding: 0 });
    expect((await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: {} })).status).toBe(409);
  });

  it('cancels a draft; a dispatched transfer cannot be cancelled', async () => {
    const t = await create([{ itemId: BREAD, quantity: 1 }]);
    const c = await h.api('POST', `/transfers/${t.body.id}/cancel`, { token: owner, body: { reason: 'Not needed' } });
    expect(c.body.status).toBe('CANCELLED');
    expect((await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner })).status).toBe(409);
    const t2 = await create([{ itemId: BREAD, quantity: 1 }]);
    await h.api('POST', `/transfers/${t2.body.id}/dispatch`, { token: owner });
    expect((await h.api('POST', `/transfers/${t2.body.id}/cancel`, { token: owner, body: { reason: 'Too late' } })).status).toBe(409);
    await h.api('POST', `/transfers/${t2.body.id}/receive`, { token: cashier, body: {} });
  });

  it('cannot dispatch more than the sending outlet has', async () => {
    const before = await h.balance(MAIN, BREAD);
    const t = await create([{ itemId: BREAD, quantity: before + 1 }]);
    const d = await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
    expect(d.status).toBe(409);
    expect(d.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await h.balance(MAIN, BREAD)).toBe(before);
    expect((await h.api('GET', `/transfers/${t.body.id}`, { token: owner })).body.status).toBe('DRAFT');
  });

  it('cashier requests stock; owner dispatches the request; cashier cannot dispatch from MAIN', async () => {
    const req = await create([{ itemId: CROISSANT, quantity: 2 }], cashier);
    expect(req.status).toBe(201);
    expect(req.body.status).toBe('REQUESTED');
    expect((await h.api('POST', `/transfers/${req.body.id}/dispatch`, { token: cashier })).status).toBe(403);
    expect((await h.api('POST', `/transfers/${req.body.id}/dispatch`, { token: owner })).body.status).toBe('DISPATCHED');
    expect((await h.api('POST', `/transfers/${req.body.id}/receive`, { token: owner, body: {} })).status).toBe(200); // owner may receive too
  });

  it('cashier can request-cancel own request but not receive transfers to MAIN', async () => {
    const req = await create([{ itemId: CROISSANT, quantity: 1 }], cashier);
    expect((await h.api('POST', `/transfers/${req.body.id}/cancel`, { token: cashier, body: { reason: 'Mistake' } })).body.status).toBe('CANCELLED');
    // a return transfer SO -> MAIN created by the cashier is a DRAFT they can dispatch
    const ret = await create([{ itemId: BREAD, quantity: 1 }], cashier, SO, MAIN);
    expect(ret.body.status).toBe('DRAFT');
    await h.api('POST', `/transfers/${ret.body.id}/dispatch`, { token: cashier });
    expect((await h.api('POST', `/transfers/${ret.body.id}/receive`, { token: cashier, body: {} })).status).toBe(403);
    expect((await h.api('POST', `/transfers/${ret.body.id}/receive`, { token: owner, body: {} })).body.status).toBe('RECEIVED');
  });

  it('cashier lists only transfers touching the branch; validates input', async () => {
    const list = await h.api('GET', '/transfers', { token: cashier });
    expect(list.body.every((t: { fromOutletId: string; toOutletId: string }) => t.fromOutletId === SO || t.toOutletId === SO)).toBe(true);
    expect((await create([{ itemId: BREAD, quantity: 0 }])).status).toBe(400);
    expect((await create([{ itemId: BREAD, quantity: 1 }, { itemId: BREAD, quantity: 2 }])).status).toBe(400);
    expect((await h.api('POST', '/transfers', { token: owner, body: { fromOutletId: MAIN, toOutletId: MAIN, lines: [{ itemId: BREAD, quantity: 1 }] } })).status).toBe(400);
  });

  it('the database refuses to change quantities sent after the fact', async () => {
    const [line] = await h.db.select().from(stockTransferLines).limit(1);
    await expect(h.db.update(stockTransferLines).set({ quantitySent: line.quantitySent + 1 }).where(eq(stockTransferLines.id, line.id))).rejects.toThrow();
  });

  it('reconciliation: MAIN + branch + written-off equals what left MAIN', async () => {
    const r = await h.api('GET', '/inventory/reconciliation', { token: owner });
    expect(r.body.consistent).toBe(true);
  });
});

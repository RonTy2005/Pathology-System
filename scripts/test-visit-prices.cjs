const { test } = require("node:test");
const assert = require("node:assert/strict");
const connection = require("../src/db/connection");
const { run, get } = require("../src/db/helpers");
const { ROLES, PERMISSIONS } = require("../src/config/constants");
const { visitRouter, getBillBundle } = require("../src/routes/visitRoutes");
const { patientRouter } = require("../src/routes/patientRoutes");
const { buildBillHtml } = require("../src/utils/billFormatter");

test("individual bill prices persist across registration, editing, catalogue changes and reprinting", async () => {
  await connection.switchDatabasePath(":memory:");
  try {
    await require("../src/db/init").initializeDatabase();
    const user = { ...await get("SELECT id FROM users LIMIT 1"), role: ROLES.RECEPTIONIST, permissions: [PERMISSIONS.MANAGE_PATIENTS] };
    function request(router, body, id) {
      const method = id ? "patch" : "post";
      const route = router.stack.find(layer => layer.route?.path === (id ? "/:id" : "/") && layer.route.methods[method]).route;
      return new Promise((resolve, reject) => {
        const res = { status(code) { this.statusCode = code; return this; }, json(data) {
          if (this.statusCode >= 400) return reject(Object.assign(new Error(data.message), { statusCode: this.statusCode }));
          resolve(data);
        } };
        route.dispatch({ method: method.toUpperCase(), params: { id }, user, body }, res, reject);
      });
    }
    const first = await run("INSERT INTO tests(name, price, active) VALUES ('Visit price test Z', 100, 1)");
    const second = await run("INSERT INTO tests(name, price, active) VALUES ('Visit price test B', 50, 1)");
    const patient = { name: "Sample One", age: 31, gender: "Female" };
    const tests = [{ id: first.id, visitPrice: 125.35 }, { id: second.id }];
    const { visit } = await request(visitRouter, { patient, tests, discount: 10, amountPaid: 100.10 });
    const bill = await getBillBundle(visit.id);
    assert.deepEqual(bill.tests.map(t => [t.test_id, t.price]), [[first.id, 125.35], [second.id, 50]]);
    assert.match(buildBillHtml(bill), /Visit price test Z[\s\S]*Visit price test B/, 'Bill preserves registration order');
    assert.equal(bill.visit.subtotal, 175.35);
    assert.equal(bill.visit.total, 165.35);
    assert.equal(bill.visit.amount_due, 65.25);
    assert.ok(buildBillHtml(bill).includes("Rs. 125.35"));
    const log = await get("SELECT * FROM logs WHERE entity_id = ? AND action = 'visit_test_price_increased'", [String(visit.id)]);
    assert.equal(JSON.parse(log.meta).increases[0].cataloguePrice, 100);
    assert.equal((await get("SELECT price FROM tests WHERE id = ?", [first.id])).price, 100);
    assert.ok(!buildBillHtml(bill).includes("Collection fee</th>"));
    const next = await request(patientRouter, { ...patient, name: "Sample Two", tests: [{ id: first.id }], collectionFee: 30 });
    assert.equal((await getBillBundle(next.visit.id)).tests[0].price, 100);
    assert.equal((await getBillBundle(next.visit.id)).visit.total, 130);
    await assert.rejects(request(patientRouter, { visitId: visit.id, tests: [{ id: second.id, visitPrice: 75 }] }, next.patient.id), { statusCode: 404 });
    await request(patientRouter, { visitId: next.visit.id, tests: [{ id: second.id, visitPrice: 75 }] }, next.patient.id);
    assert.equal((await getBillBundle(next.visit.id)).visit.total, 205);
    const saved = await request(patientRouter, { ...patient, name: "Sample Three", tests: [
      { isCustom: true, customName: "New outside test", customPrice: 200, visitPrice: 240, isOutside: true },
    ] });
    assert.equal((await getBillBundle(saved.visit.id)).tests[0].price, 240);
    assert.equal((await getBillBundle(saved.visit.id)).visit.collection_fee, 0);
    assert.equal((await get("SELECT price FROM tests WHERE name = 'New outside test'")).price, 200);
    const withFee = await request(visitRouter, { patient, tests, collectionFee: 30.50, discount: 10, amountPaid: 100.10 });
    const receipt = await getBillBundle(withFee.visit.id);
    assert.equal(receipt.visit.subtotal, 175.35);
    assert.equal(receipt.visit.collection_fee, 30.50);
    assert.equal(receipt.visit.total, 195.85);
    assert.equal(receipt.visit.amount_due, 95.75);
    const printed = buildBillHtml(receipt);
    assert.equal(printed.split("Collection fee</th><td>Rs. 30.50").length, 2);
    assert.ok(printed.includes("Gross bill</th><td>Rs. 205.85"));
    for (const collectionFee of [-1, 0.001, "abc", true, Infinity]) {
      await assert.rejects(request(visitRouter, { patient, tests, collectionFee }), { statusCode: 400 });
      await assert.rejects(request(patientRouter, { ...patient, tests, collectionFee }), { statusCode: 400 });
    }
    for (const visitPrice of [null, 125.123, "125", false, -1, 1000001]) {
      await assert.rejects(request(visitRouter, { patient, tests: [{ id: first.id, visitPrice }] }), { statusCode: 400 });
    }
    assert.equal((await get("SELECT COUNT(*) AS n FROM visits")).n, 4);
    const reduced = await request(visitRouter, { patient, tests: [
      { id: first.id, visitPrice: 72.45 }, { id: second.id, visitPrice: 0 }
    ], collectionFee: 10, discount: 5, amountPaid: 25 });
    const reducedBill = await getBillBundle(reduced.visit.id);
    assert.deepEqual(reducedBill.tests.map(t => t.price), [72.45, 0]);
    assert.equal(reducedBill.visit.total, 77.45);
    assert.equal(reducedBill.visit.amount_due, 52.45);
    assert.ok(buildBillHtml(reducedBill).includes('class="amount">Rs. 0.00</td>'));
    assert.ok(buildBillHtml(reducedBill).includes('class="amount">Rs. 72.45</td>'));
    const priceEdit = { visitId: reduced.visit.id, priceChanges: [
      { visitTestId: reducedBill.tests[0].id, visitPrice: 0 },
      { visitTestId: reducedBill.tests[1].id, visitPrice: 36.75 }
    ] };
    const patch = body => request(patientRouter, body, reduced.visit.patient_id);
    await assert.rejects(patch(priceEdit), { statusCode: 403 });
    const feeEdit = collectionFee => patch({ visitId: reduced.visit.id, collectionFee });
    await assert.rejects(feeEdit(50), { statusCode: 403 });
    user.permissions.push(PERMISSIONS.MANAGE_BILLING);
    await assert.rejects(patch({ collectionFee: 50 }), { statusCode: 400 });
    await assert.rejects(feeEdit(-2), { statusCode: 400 });
    await assert.rejects(feeEdit(5.555), { statusCode: 400 });
    await assert.rejects(patch({ ...priceEdit, priceChanges: [
      priceEdit.priceChanges[0], { visitTestId: bill.tests[1].id, visitPrice: 99 }
    ] }), { statusCode: 400 });
    assert.equal((await getBillBundle(reduced.visit.id)).tests[0].price, 72.45);
    await patch(priceEdit);
    const updated = await getBillBundle(reduced.visit.id);
    assert.deepEqual(updated.tests.map(t => t.price), [0, 36.75]);
    assert.equal(updated.visit.total, 41.75);
    assert.equal(updated.visit.amount_due, 16.75);
    assert.ok(buildBillHtml(updated).includes('class="amount">Rs. 36.75</td>'));
    await feeEdit(0);
    assert.ok(!buildBillHtml(await getBillBundle(reduced.visit.id)).includes("Collection fee</th>"));
    await feeEdit(40.25);
    await feeEdit(40.25);
    const editedReceipt = await getBillBundle(reduced.visit.id);
    assert.equal(editedReceipt.visit.subtotal, 36.75);
    assert.equal(editedReceipt.visit.total, 72);
    assert.equal(editedReceipt.visit.amount_due, 47);
    assert.equal(buildBillHtml(editedReceipt).split("Collection fee</th><td>Rs. 40.25").length, 2);
    assert.equal((await getBillBundle(visit.id)).visit.collection_fee, 0);
    await patch({ visitId: reduced.visit.id, priceChanges: [{ visitTestId: reducedBill.tests[1].id, visitPrice: 20 }] });
    const cleared = (await feeEdit(0)).visit;
    assert.deepEqual([cleared.total, cleared.amount_paid, cleared.amount_due, cleared.payment_status], [15, 25, 0, 'paid']);
    await patch({ visitId: reduced.visit.id, priceChanges: [{ visitTestId: reducedBill.tests[1].id, visitPrice: 36.75 }] });
    assert.deepEqual((await getBillBundle(visit.id)).tests.map(t => t.price), [125.35, 50]);
    assert.equal((await get("SELECT price FROM tests WHERE id = ?", [second.id])).price, 50);
    await run("UPDATE tests SET price = 190 WHERE id = ?", [second.id]);
    assert.equal((await getBillBundle(visit.id)).tests[1].price, 50);
    assert.equal((await getBillBundle(reduced.visit.id)).tests[1].price, 36.75);
    const later = await request(patientRouter, { ...patient, tests: [{ id: second.id, visitPrice: 9.99 }] });
    assert.equal((await getBillBundle(later.visit.id)).tests[0].price, 9.99);
    const line = (await getBillBundle(later.visit.id)).tests[0];
    const swap = { visitId: later.visit.id, removeVisitTestIds: [line.id], tests: [{id: first.id, visitPrice: 24.50}] };
    await assert.rejects(request(patientRouter, { ...swap, removeVisitTestIds: [bill.tests[0].id] }, later.patient.id), { statusCode: 400 });
    assert.deepEqual((await getBillBundle(later.visit.id)).tests.map(t => t.price), [9.99]);
    await request(patientRouter, swap, later.patient.id);
    assert.deepEqual((await getBillBundle(later.visit.id)).tests.map(t => [t.test_id,t.price]), [[first.id,24.50]]);
    assert.deepEqual((await getBillBundle(visit.id)).tests.map(t => t.price), [125.35,50]);
  } finally {
    await connection.closeDatabase();
  }
});

'use strict';
// Late match: people left out of the finalized draw (1–2 wishes) are matched only with each other,
// and not a single existing assignment changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-late-'));
const { run, all, get, nowIso } = require('../src/db');
const settings = require('../src/settings');
const privacy = require('../src/privacy');

let code = 0;
/** Employee with an account; registered with `wishes` wishes (null = not registered). */
function person(location, wishes, { active = 1 } = {}) {
  code += 1;
  const id = Number(run('INSERT INTO employees (employee_code, full_name, email, location, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    `L${code}`, `Person ${code}`, `l${code}@example.com`, location, active, nowIso(), nowIso()).lastInsertRowid);
  run('INSERT INTO employee_auth (employee_id, password_hash, created_at) VALUES (?, ?, ?)', id, 'x', nowIso());
  if (wishes !== null) {
    run('INSERT INTO registrations (employee_id, agreed_rules, registered_at) VALUES (?, 1, ?)', id, nowIso());
    if (wishes > 0) privacy.saveOwnWishes(id, Array.from({ length: wishes }, (_, i) => ({ name: `gift ${i + 1}` })));
  }
  return id;
}
const many = (n, location, wishes) => Array.from({ length: n }, () => person(location, wishes));

let adminId;
/** giver id → receiver id for the active draw (through the logged override, the only way to read pairs). */
function pairsNow() {
  run('INSERT INTO overrides (admin_id, reason, created_at, expires_at) VALUES (?, ?, ?, ?)', adminId, 'test', nowIso(), new Date(Date.now() + 60_000).toISOString());
  return new Map(privacy.overrideAssignments(adminId).map((p) => [p.giver.id, p.receiver.id]));
}
const rowsNow = () => all('SELECT * FROM assignments ORDER BY id');
const locOf = (id) => get('SELECT location FROM employees WHERE id = ?', id).location;

let main; let lateNoida; let lateAmd; let noWish; let notRegistered; let inactive;

test.before(() => {
  adminId = Number(run("INSERT INTO admins (email, name, password_hash, role) VALUES ('a@example.com', 'Admin', 'x', 'super_admin')").lastInsertRowid);
  main = [...many(12, 'Noida', 3), ...many(9, 'Ahmedabad', 3)];
  lateNoida = [...many(3, 'Noida', 1), ...many(2, 'Noida', 2)];
  lateAmd = [...many(2, 'Ahmedabad', 2), ...many(1, 'Ahmedabad', 1)];
  noWish = person('Noida', 0);
  notRegistered = person('Noida', null);
  inactive = person('Noida', 2, { active: 0 });
});
test.after(() => { try { fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); } catch { /* windows may hold the db */ } });

test('before the draw there is nothing to match late', () => {
  assert.equal(privacy.lateDrawPreview(), null);
  assert.throws(() => privacy.runLateDraw(), /main draw first/);
});

test('left-out people are matched only with each other; existing pairs stay byte-for-byte the same', () => {
  settings.saveMany({ require_complete_wishes: true, draw_by_location: true, release_on_draw: true });
  assert.equal(privacy.runDraw(adminId).participants.length, 21);
  for (const id of main.slice(0, 15)) privacy.revealFor(id); // most people already opened their box
  settings.saveMany({ require_complete_wishes: false }); // what HR did
  const before = rowsNow();

  const preview = privacy.lateDrawPreview();
  assert.equal(preview.people.length, 8);
  assert.equal(preview.noWishes, 1);
  assert.deepEqual(preview.locations, [{ name: 'Noida', count: 5 }, { name: 'Ahmedabad', count: 3 }]);
  assert.deepEqual(preview.problems, []);
  assert.ok(preview.people.every((p) => p.wishCount === 1 || p.wishCount === 2));

  const result = privacy.runLateDraw();
  const late = [...lateNoida, ...lateAmd].sort((a, b) => a - b);
  assert.deepEqual(result.participants.map((p) => p.id).sort((a, b) => a - b), late, 'only the new people are returned (= notified)');
  assert.equal(result.released, true);

  assert.deepEqual(rowsNow().slice(0, before.length), before, 'no existing row changed, including opened boxes');
  const pairs = pairsNow();
  assert.equal(pairs.size, 29);
  assert.equal(new Set(pairs.values()).size, 29, 'everyone receives exactly once');
  const lateSet = new Set(late);
  for (const [g, r] of pairs) {
    assert.notEqual(g, r);
    assert.equal(lateSet.has(g), lateSet.has(r), 'incomplete lists only with incomplete lists');
    assert.equal(locOf(g), locOf(r), 'same office');
  }
  for (const id of [noWish, notRegistered, inactive]) assert.ok(!pairs.has(id));
  assert.equal(privacy.drawSummary().participantCount, 29);
  assert.equal(privacy.assignmentStatusFor(lateNoida[0]).state, 'ready', 'their box can be opened now');
  assert.ok(privacy.revealFor(lateNoida[0]).recipient.wishes.length < 3);
  assert.equal(privacy.assignmentStatusFor(noWish).state, 'not_included');

  const after = rowsNow();
  assert.throws(() => privacy.runLateDraw(), /At least 2 left-out people/, 'a second click does nothing');
  assert.deepEqual(rowsNow(), after);
});

test('a single person in a location blocks it; switching location matching off solves it', () => {
  const extra = [person('Jaipur', 0), person('Noida', 0), person('Noida', 0)];
  // wish lists are locked after the draw, so write the counts the way they would look had they been saved before it
  for (const id of extra) {
    run('INSERT INTO wishlists (employee_id, payload_enc, wish_count, submitted_at, updated_at) SELECT ?, payload_enc, 1, submitted_at, updated_at FROM wishlists WHERE employee_id = ?', id, lateNoida[0]);
  }
  const before = rowsNow();
  assert.match(privacy.lateDrawPreview().problems[0], /"Jaipur" has only 1 participant/);
  assert.throws(() => privacy.runLateDraw(), /Jaipur/);
  assert.deepEqual(rowsNow(), before, 'nothing was saved');

  settings.saveMany({ draw_by_location: false });
  assert.equal(privacy.runLateDraw().participants.length, 3);
  settings.saveMany({ draw_by_location: true });
  assert.deepEqual(rowsNow().slice(0, before.length), before);
  const pairs = pairsNow();
  for (const id of extra) assert.ok(extra.includes(pairs.get(id)));
});

test('"Change one assignment" still works when some pair already crosses offices, and keeps the groups apart', () => {
  const kind = (id) => (main.includes(id) ? 'main' : 'late');
  for (let i = 0; i < 40; i += 1) {
    const before = pairsNow();
    const pool = i % 2 ? main.slice(0, 12) : lateNoida;
    const giver = pool[i % pool.length];
    const receiver = pool[(i * 5 + 3) % pool.length];
    if (giver === receiver) continue;
    privacy.reassignAssignment(giver, receiver); // used to fail: "matched outside their location"
    const pairs = pairsNow();
    assert.equal(pairs.get(giver), receiver);
    assert.equal(new Set(pairs.values()).size, pairs.size);
    for (const [g, r] of pairs) {
      assert.notEqual(g, r);
      assert.equal(kind(g), kind(r), 'a third person never mixes complete and incomplete lists');
    }
    assert.ok([...pairs].filter(([g, r]) => before.get(g) !== r).length <= 3);
  }
});

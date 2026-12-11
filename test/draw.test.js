'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generatePairs, validatePairs, secureShuffle } = require('../src/draw');

const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('170 participants: valid one-to-one, no self-assignment (100 runs)', () => {
  const ids = range(170);
  for (let run = 0; run < 100; run += 1) {
    const pairs = generatePairs(ids, { mode: 'random', avoidMutual: true });
    assert.equal(validatePairs(ids, pairs), true);
    const map = new Map(pairs);
    for (const [g, r] of pairs) {
      assert.notEqual(g, r);
      assert.notEqual(map.get(r), g, 'mutual pair found while avoidMutual=true');
    }
  }
});

test('chain mode forms a single loop through everyone', () => {
  const ids = range(50);
  const pairs = generatePairs(ids, { mode: 'chain' });
  validatePairs(ids, pairs);
  const map = new Map(pairs);
  const seen = new Set();
  let cur = ids[0];
  do { seen.add(cur); cur = map.get(cur); } while (cur !== ids[0]);
  assert.equal(seen.size, ids.length);
});

test('small groups work (2, 3, 4 people)', () => {
  for (const n of [2, 3, 4]) {
    const ids = range(n);
    for (let i = 0; i < 50; i += 1) validatePairs(ids, generatePairs(ids, { avoidMutual: true }));
  }
});

test('rejects bad input', () => {
  assert.throws(() => generatePairs([1]));
  assert.throws(() => generatePairs([1, 1, 2]));
  assert.throws(() => validatePairs([1, 2, 3], [[1, 1], [2, 3], [3, 2]]), /themselves/);
  assert.throws(() => validatePairs([1, 2, 3], [[1, 2], [2, 2], [3, 1]]));
  assert.throws(() => validatePairs([1, 2, 3], [[1, 2], [3, 1]]));
});

test('every receiver is reachable for a given giver (randomness sanity check)', () => {
  const ids = range(6);
  const seen = new Set();
  for (let i = 0; i < 2000; i += 1) {
    const map = new Map(generatePairs(ids, { avoidMutual: false }));
    seen.add(map.get(1));
  }
  assert.deepEqual([...seen].sort(), [2, 3, 4, 5, 6]);
});

test('secureShuffle keeps all items', () => {
  const ids = range(100);
  assert.deepEqual([...secureShuffle(ids)].sort((a, b) => a - b), ids);
});

/* ---------- location-wise draw ---------- */
const { groupByLocation, generateGroupedPairs, locationKey } = require('../src/draw');

const staff = (spec) => {
  let id = 0;
  return Object.entries(spec).flatMap(([loc, n]) => Array.from({ length: n }, () => {
    id += 1;
    return { id, full_name: `P${id}`, location: loc };
  }));
};

test('location-wise: nobody is ever matched outside their location (100 runs per style)', () => {
  const people = staff({ Noida: 90, Ahmedabad: 60, Jaipur: 17, Pune: 3 });
  const { groups, problems } = groupByLocation(people);
  assert.deepEqual(problems, []);
  assert.deepEqual(groups.map((g) => [g.name, g.ids.length]), [['Noida', 90], ['Ahmedabad', 60], ['Jaipur', 17], ['Pune', 3]]);
  const ids = people.map((p) => p.id);
  const groupOf = new Map(people.map((p) => [p.id, locationKey(p.location)]));
  for (const mode of ['random', 'chain']) {
    for (let run = 0; run < 100; run += 1) {
      const pairs = generateGroupedPairs(groups.map((g) => g.ids), { mode, avoidMutual: true });
      assert.equal(validatePairs(ids, pairs, groupOf), true);
    }
  }
});

test('location-wise: spelling/case/spacing of the same place is one group', () => {
  const people = [
    { id: 1, full_name: 'A', location: 'Noida' }, { id: 2, full_name: 'B', location: ' NOIDA ' },
    { id: 3, full_name: 'C', location: 'noida' }, { id: 4, full_name: 'D', location: 'New  Delhi' }, { id: 5, full_name: 'E', location: 'new delhi' },
  ];
  const { groups, problems } = groupByLocation(people);
  assert.deepEqual(problems, []);
  assert.deepEqual(groups.map((g) => [g.name, g.ids]), [['Noida', [1, 2, 3]], ['New Delhi', [4, 5]]]);
});

test('location-wise: a 1-person location or a missing location is reported', () => {
  const people = [...staff({ Noida: 4, Jaipur: 1 }), { id: 99, full_name: 'No Place', location: '  ' }];
  const { problems } = groupByLocation(people);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /1 participant has no location set \(No Place\)/);
  assert.match(problems[1], /"Jaipur" has only 1 participant/);
});

test('validatePairs rejects a cross-location match', () => {
  const groupOf = new Map([[1, 'noida'], [2, 'noida'], [3, 'ahmedabad'], [4, 'ahmedabad']]);
  assert.equal(validatePairs([1, 2, 3, 4], [[1, 2], [2, 1], [3, 4], [4, 3]], groupOf), true);
  assert.throws(() => validatePairs([1, 2, 3, 4], [[1, 3], [3, 2], [2, 4], [4, 1]], groupOf), /outside their location/);
});

/* ---------- changing one assignment after the draw ---------- */
const crypto = require('node:crypto');
const { reassignPair } = require('../src/draw');

/** Givers whose recipient differs between two pair lists. */
const diff = (before, after) => {
  const a = new Map(before);
  return after.filter(([g, r]) => a.get(g) !== r).map(([g]) => g).sort((x, y) => x - y);
};

test('reassign: giver gets the wanted recipient, the result stays valid, at most 3 people change (500 random requests)', () => {
  const ids = range(170);
  for (let run = 0; run < 500; run += 1) {
    const pairs = generatePairs(ids, { avoidMutual: true });
    const giver = ids[crypto.randomInt(ids.length)];
    let receiver = giver;
    while (receiver === giver) receiver = ids[crypto.randomInt(ids.length)];
    const { pairs: next, changed } = reassignPair(pairs, giver, receiver);
    validatePairs(ids, next);
    assert.equal(new Map(next).get(giver), receiver);
    assert.deepEqual(diff(pairs, next), [...changed].sort((x, y) => x - y), 'only the reported givers changed');
    assert.ok(changed.length === 0 || changed.length === 2 || changed.length === 3);
  }
});

test('reassign: the normal case swaps recipients between just 2 people', () => {
  const pairs = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 1]]; // 1→2, 4→5
  const { pairs: next, changed } = reassignPair(pairs, 1, 5); // 1 should give to 5; 4 had 5
  assert.deepEqual(new Map(next), new Map([[1, 5], [2, 3], [3, 4], [4, 2], [5, 1]]));
  assert.deepEqual(changed, [1, 4]);
});

test('reassign: when a swap would make someone their own Santa, a third person steps in', () => {
  const pairs = [[1, 2], [2, 3], [3, 1]]; // 1 → 2 → 3: giving 3 to 1 would leave 2 with themselves
  const { pairs: next, changed } = reassignPair(pairs, 1, 3);
  validatePairs([1, 2, 3], next);
  assert.equal(new Map(next).get(1), 3);
  assert.equal(changed.length, 3);
});

test('reassign: the third person is preferably someone who has not opened their box yet', () => {
  const pairs = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 1]]; // 1 → 2 → 3: giving 3 to 1 needs a third person
  for (let run = 0; run < 50; run += 1) {
    const { changed } = reassignPair(pairs, 1, 3, { prefer: new Set([5]) });
    assert.deepEqual(changed, [1, 2, 5]);
  }
});

test('reassign: stays inside the location when the draw was location-wise', () => {
  const people = staff({ Noida: 12, Ahmedabad: 9 });
  const ids = people.map((p) => p.id);
  const groupOf = new Map(people.map((p) => [p.id, locationKey(p.location)]));
  const noida = people.filter((p) => p.location === 'Noida').map((p) => p.id);
  for (let run = 0; run < 200; run += 1) {
    const { groups } = groupByLocation(people);
    const pairs = generateGroupedPairs(groups.map((g) => g.ids), { avoidMutual: true });
    const [giver, receiver] = secureShuffle(noida).slice(0, 2);
    const { pairs: next } = reassignPair(pairs, giver, receiver, { groupOf });
    validatePairs(ids, next, groupOf);
    assert.equal(new Map(next).get(giver), receiver);
  }
});

test('reassign: refuses impossible requests; no change when already paired', () => {
  const pairs = [[1, 2], [2, 3], [3, 1]];
  assert.throws(() => reassignPair(pairs, 1, 1), /own Secret Santa/);
  assert.throws(() => reassignPair(pairs, 9, 1), /giver is not part/);
  assert.throws(() => reassignPair(pairs, 1, 9), /recipient is not part/);
  assert.deepEqual(reassignPair(pairs, 1, 2).changed, []);
  assert.throws(() => reassignPair([[1, 2], [2, 1]], 1, 1), /own Secret Santa/);
});

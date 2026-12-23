import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeAllotment } from '../src/allot.js'

const fac = n => Array.from({ length: n }, (_, i) => ({ id: 'f' + i, name: 'F' + String(i).padStart(2, '0'), sort: i }))

function counts(rows, track) {
  const c = {}
  for (const r of rows) if (r.track === track) c[r.faculty_id] = (c[r.faculty_id] || 0) + 1
  return c
}

test('every faculty gets floor or ceil in each track, everyone placed', () => {
  const F = fac(32)
  let seed = 7
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
  const students = Array.from({ length: 145 }, (_, i) => {
    const pick = () => 'f' + Math.floor(rnd() ** 2 * 32)  // skewed popularity
    let ch = [pick(), pick(), pick()]
    if (new Set(ch).size < 3) ch = ['f0', 'f1', 'f2']
    return { roll: 'R' + i, track: i < 38 ? 'CP' : 'MP', cpi: Math.round(rnd() * 500 + 500) / 100, choices: i % 20 === 0 ? [] : ch, choices_at: '2026-12-15' }
  })
  const { rows, summary } = computeAllotment({ students, faculty: F })
  assert.equal(rows.length, 145)
  for (const t of ['CP', 'MP']) {
    const n = students.filter(s => s.track === t).length
    const c = counts(rows, t)
    const vals = F.map(f => c[f.id] || 0)
    assert.ok(Math.max(...vals) - Math.min(...vals) <= 1, t + ' unbalanced ' + vals)
    assert.equal(vals.reduce((a, b) => a + b, 0), n)
    assert.equal(summary[t].base, Math.floor(n / 32))
  }
})

test('higher CPI gets first choice', () => {
  const F = fac(2)
  const students = [
    { roll: 'A', track: 'MP', cpi: 7, choices: ['f0', 'f1', null] },
    { roll: 'B', track: 'MP', cpi: 9, choices: ['f0', 'f1', null] },
  ]
  const { rows } = computeAllotment({ students, faculty: F })
  const by = Object.fromEntries(rows.map(r => [r.roll, r]))
  assert.equal(by.B.faculty_id, 'f0'); assert.equal(by.B.basis, 'Choice 1')
  assert.equal(by.A.faculty_id, 'f1'); assert.equal(by.A.basis, 'Choice 2')
})

test('official CPI overrides self-reported, tie by earlier submission', () => {
  const F = fac(2)
  const students = [
    { roll: 'A', track: 'MP', cpi: 9.5, cpi_official: 8, choices: ['f0', 'f1', null], choices_at: '2026-12-15' },
    { roll: 'B', track: 'MP', cpi: 8, choices: ['f0', 'f1', null], choices_at: '2026-12-14' },
  ]
  const by = Object.fromEntries(computeAllotment({ students, faculty: F }).rows.map(r => [r.roll, r]))
  assert.equal(by.B.faculty_id, 'f0')
})

test('fixed allotments kept and counted', () => {
  const F = fac(2)
  const students = [
    { roll: 'A', track: 'MP', cpi: 9, choices: ['f0', 'f1', null] },
    { roll: 'B', track: 'MP', cpi: 8, choices: ['f0', 'f1', null] },
  ]
  const by = Object.fromEntries(computeAllotment({ students, faculty: F, fixed: { B: 'f0' } }).rows.map(r => [r.roll, r]))
  assert.equal(by.B.faculty_id, 'f0'); assert.equal(by.B.basis, 'Set by coordinator')
  assert.equal(by.A.faculty_id, 'f1')
})

test('fewer students than faculty: at most one each', () => {
  const F = fac(5)
  const students = [1, 2, 3].map(i => ({ roll: 'S' + i, track: 'CP', cpi: 9 - i, choices: ['f0', 'f1', 'f2'] }))
  const c = counts(computeAllotment({ students, faculty: F }).rows, 'CP')
  assert.deepEqual(c, { f0: 1, f1: 1, f2: 1 })
})

import { computeGroupAllotment } from '../src/allot.js'

test('groups: in-house pairs count once, CP capped at target, free MP left out', () => {
  const F = fac(3)
  const fixed = {
    A: { faculty_id: 'f0', project: 'P1' }, B: { faculty_id: 'f0', project: 'P1' },  // one group
    C: { faculty_id: 'f0', project: 'P2' },                                             // second group
    D: { faculty_id: 'f1', project: 'P3' },
  }
  const mp = ['A', 'B', 'C', 'D'].map(r => ({ roll: r, track: 'MP', cpi: 8, choices: [] }))
  const cp = [1, 2, 3, 4].map(i => ({ roll: 'S' + i, track: 'CP', cpi: 10 - i, choices: ['f0', 'f1', 'f2'] }))
  const free = [{ roll: 'M1', track: 'MP', cpi: 9, choices: ['f2'] }, { roll: 'M2', track: 'MP', cpi: 9, choices: [] }]
  const { rows, groups, unplaced, summary } = computeGroupAllotment({ students: [...mp, ...cp, ...free], faculty: F, fixed })
  assert.equal(summary.target, 3)               // (3 fixed groups + 4 CP + 1 MP group) / 3, rounded up
  assert.deepEqual(groups, { f0: 3, f1: 3, f2: 1 })
  assert.deepEqual(unplaced, ['M1', 'M2'])
  assert.equal(summary.room, 2)
  const by = Object.fromEntries(rows.map(r => [r.roll, r]))
  assert.equal(by.S1.faculty_id, 'f0'); assert.equal(by.S2.faculty_id, 'f1'); assert.equal(by.S3.faculty_id, 'f1')
  assert.equal(by.S4.faculty_id, 'f2'); assert.equal(by.S4.basis, 'Choice 3')
  assert.equal(computeGroupAllotment({ students: [...mp, ...cp], faculty: F, fixed, target: 2 }).rows.find(r => r.roll === 'S1').faculty_id, 'f1')
})

// End-to-end test against a LOCAL `wrangler dev` (http://localhost:8787). Never run against production.
import assert from 'node:assert/strict'
const B = process.env.API || 'http://localhost:8787'
const ADMIN = process.env.ADMIN_PASSWORD || 'local-admin-pass'
if (!/localhost|127\.0\.0\.1/.test(B)) throw new Error('local only')

async function call(path, { method = 'GET', body, form, token } = {}) {
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  let payload
  if (form) payload = form
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
  const r = await fetch(B + path, { method, headers, body: payload })
  const ct = r.headers.get('content-type') || ''
  return { status: r.status, data: ct.includes('json') ? await r.json() : await r.arrayBuffer() }
}

const pub = (await call('/api/public')).data
const fac = pub.faculty.map(f => f.id)
assert.equal(fac.length, 32)

const adm = (await call('/api/login', { method: 'POST', body: { roll: 'admin', password: ADMIN } })).data.token
assert.ok(adm)
assert.equal((await call('/api/login', { method: 'POST', body: { roll: 'admin', password: 'x' } })).status, 401)
const data0 = (await call('/api/admin/data', { token: adm })).data
const rolls = data0.students.map(s => s.roll)
assert.equal(rolls.length, 145)

// first login -> setup
const r0 = await call('/api/login', { method: 'POST', body: { roll: rolls[0].toLowerCase(), password: '' } })
assert.equal(r0.data.setup, true)
assert.equal((await call('/api/setup', { method: 'POST', body: { roll: rolls[0], password: 'short' } })).status, 400)
const tokens = {}
let seed = 11
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
for (const roll of rolls) {
  const s = await call('/api/setup', { method: 'POST', body: { roll, password: 'pass-' + roll } })
  assert.equal(s.status, 200, JSON.stringify(s.data))
  tokens[roll] = s.data.token
}
assert.equal((await call('/api/setup', { method: 'POST', body: { roll: rolls[0], password: 'hijack-pass' } })).status, 409)
assert.equal((await call('/api/login', { method: 'POST', body: { roll: rolls[0], password: 'wrong-pass' } })).status, 401)
const relog = await call('/api/login', { method: 'POST', body: { roll: rolls[0], password: 'pass-' + rolls[0] } })
assert.ok(relog.data.token)

// student cannot use admin endpoints
assert.equal((await call('/api/admin/data', { token: tokens[rolls[0]] })).status, 403)
assert.equal((await call('/api/me', { token: adm })).status, 403)
assert.equal((await call('/api/me', { token: tokens[rolls[0]] + 'x' })).status, 401)

// CP uploads for 40 students
const pdf = new Blob(['%PDF-1.4\n% test\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'], { type: 'application/pdf' })
const cpRolls = rolls.slice(0, 40)
for (const roll of cpRolls) {
  const fd = new FormData()
  Object.entries({
    company: 'Acme ' + roll, location: 'Ahmedabad', ind_sup_name: 'Mr. X', ind_sup_email: 'x@acme.com', start_date: '2027-01-04',
    evidence_type: 'Offer letter', confirmed_on: '2026-12-01', project_area: 'Fixture design',
  }).forEach(([k, v]) => fd.append(k, v))
  fd.append('file', pdf, 'offer.pdf')
  const r = await call('/api/me/cp', { method: 'POST', form: fd, token: tokens[roll] })
  assert.equal(r.status, 200, JSON.stringify(r.data))
}
// non-PDF rejected
{
  const fd = new FormData()
  Object.entries({ company: 'A', location: 'B', ind_sup_name: 'C', ind_sup_email: 'c@d.com', start_date: '2027-01-04', evidence_type: 'Offer letter', confirmed_on: '2026-12-01', project_area: 'x' }).forEach(([k, v]) => fd.append(k, v))
  fd.append('file', new Blob(['hello']), 'x.pdf')
  assert.equal((await call('/api/me/cp', { method: 'POST', form: fd, token: tokens[rolls[50]] })).status, 400)
}
// own file download
const f = await call('/api/me/cp/file', { token: tokens[cpRolls[0]] })
assert.equal(f.status, 200)
assert.ok(new TextDecoder().decode(f.data).startsWith('%PDF'))
// short-lived link: opens without a bearer token, only for that file, and is not a session
{
  const l = await call('/api/me/cp/link', { token: tokens[cpRolls[0]] })
  assert.equal(l.status, 200)
  const r = await fetch(B + l.data.url)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/pdf')
  assert.match(r.headers.get('content-disposition'), /^inline; filename="/)
  assert.equal(r.headers.get('content-security-policy'), null)
  assert.ok(new TextDecoder().decode(await r.arrayBuffer()).startsWith('%PDF'))
  const t = new URL(B + l.data.url).searchParams.get('t')
  assert.equal((await call('/api/me', { token: t })).status, 401)
  assert.equal((await call('/api/admin/data', { token: t })).status, 401)
  assert.equal((await fetch(B + '/api/file?t=' + encodeURIComponent(tokens[cpRolls[0]]))).status, 403)
  assert.equal((await fetch(B + '/api/file?t=junk')).status, 403)
  const la = await call('/api/admin/cp/link?roll=' + cpRolls[1], { token: adm })
  assert.equal((await fetch(B + la.data.url)).status, 200)
  assert.equal((await call('/api/me/cp/link', { token: tokens[rolls[60]] })).status, 404)
}

// choices validation
const tk = tokens[rolls[60]]
assert.equal((await call('/api/me/choices', { method: 'POST', token: tk, body: { track: 'MP', cpi: 8, phone: '9876543210', choice1: fac[0], choice2: fac[0], choice3: fac[1] } })).status, 400)
assert.equal((await call('/api/me/choices', { method: 'POST', token: tk, body: { track: 'MP', cpi: 11, phone: '9876543210', choice1: fac[0], choice2: fac[2], choice3: fac[1] } })).status, 400)
assert.equal((await call('/api/me/choices', { method: 'POST', token: tk, body: { track: 'MP', cpi: 8, phone: '9876543210', choice1: 'nobody', choice2: fac[2], choice3: fac[1] } })).status, 400)

// everyone except 5 submits choices (skewed popularity)
const skip = new Set(rolls.slice(-5))
for (const roll of rolls) {
  if (skip.has(roll)) continue
  const pick = new Set()
  while (pick.size < 3) pick.add(fac[Math.floor(rnd() ** 2.5 * fac.length)])
  const [c1, c2, c3] = [...pick]
  const r = await call('/api/me/choices', { method: 'POST', token: tokens[roll], body: { track: cpRolls.includes(roll) ? 'CP' : 'MP', cpi: (5 + rnd() * 5).toFixed(2), phone: '98765 43210', choice1: c1, choice2: c2, choice3: c3 } })
  assert.equal(r.status, 200, roll + ' ' + JSON.stringify(r.data))
}

// admin: verify 36, return 2, leave 2 pending
for (const [i, roll] of cpRolls.entries()) {
  if (i >= 38) break
  const status = i < 36 ? 'verified' : 'returned'
  assert.equal((await call('/api/admin/cp/review', { method: 'POST', token: adm, body: { roll, status, remark: status === 'returned' ? 'Letter unsigned' : '', noc_issued: i < 10 } })).status, 200)
}
// returned student sees remark
const me36 = (await call('/api/me', { token: tokens[cpRolls[36]] })).data
assert.equal(me36.cp.status, 'returned'); assert.equal(me36.cp.remark, 'Letter unsigned'); assert.equal(me36.cp.file_key, undefined)
// verified student cannot edit CP
{
  const fd = new FormData(); fd.append('company', 'x')
  assert.equal((await call('/api/me/cp', { method: 'POST', form: fd, token: tokens[cpRolls[0]] })).status, 403)
}
// returned student re-submits: remark cleared, status back to submitted
{
  const fd = new FormData()
  Object.entries({ company: 'Acme fixed', location: 'Ahmedabad', ind_sup_name: 'Mr. X', ind_sup_email: 'x@acme.com', start_date: '2027-01-04', evidence_type: 'Offer letter', confirmed_on: '2026-12-01', project_area: 'Fixture design' }).forEach(([k, v]) => fd.append(k, v))
  fd.append('file', pdf, 'signed.pdf')
  assert.equal((await call('/api/me/cp', { method: 'POST', form: fd, token: tokens[cpRolls[36]] })).status, 200)
  const m = (await call('/api/me', { token: tokens[cpRolls[36]] })).data
  assert.equal(m.cp.status, 'submitted'); assert.equal(m.cp.remark, null)
  assert.equal((await call('/api/me/cp/file', { token: tokens[cpRolls[36]] })).status, 200)
  // put it back to returned so the counts below hold
  await call('/api/admin/cp/review', { method: 'POST', token: adm, body: { roll: cpRolls[36], status: 'returned', remark: 'again' } })
}
// empty CPI rejected
assert.equal((await call('/api/me/choices', { method: 'POST', token: tokens[rolls[61]], body: { track: 'MP', cpi: '', phone: '9876543210', choice1: fac[0], choice2: fac[1], choice3: fac[2] } })).status, 400)
// unmatched roll reported in CPI paste
{
  const r = (await call('/api/admin/cpi', { method: 'POST', token: adm, body: { rows: [{ roll: '23BME0145', cpi: 8 }] } })).data
  assert.deepEqual(r.unmatched, ['23BME0145'])
}
// official CPI for one student
assert.equal((await call('/api/admin/cpi', { method: 'POST', token: adm, body: { rows: [{ roll: rolls[100], cpi: 9.99 }] } })).status, 200)
// admin file
assert.equal((await call('/api/admin/cp/file?roll=' + cpRolls[3], { token: adm })).status, 200)

// allotment before publish not visible
assert.equal((await call('/api/allotment', { token: tokens[rolls[1]] })).status, 403)

// in-house MP projects: bad rows rejected; 100 MP students imported as 50 pairs (one group each)
const mpRolls = rolls.filter(r => !cpRolls.slice(0, 36).includes(r))
assert.equal(mpRolls.length, 109)
assert.equal((await call('/api/admin/allot/import', { method: 'POST', token: adm, body: { rows: [{ roll: '99XXX999', faculty_id: fac[0] }] } })).status, 400)
const ihRows = mpRolls.slice(0, 100).map((roll, i) => ({ roll, faculty_id: fac[Math.floor(i / 2) % 32], project: 'Project ' + Math.floor(i / 2) }))
assert.equal((await call('/api/admin/allot/import', { method: 'POST', token: adm, body: { rows: ihRows } })).status, 200)

// run: CP students fill every faculty member up to the same number of groups; free MP not placed
const run = await call('/api/admin/allot/run', { method: 'POST', token: adm, body: {} })
assert.equal(run.status, 200, JSON.stringify(run.data))
console.log('summary', JSON.stringify(run.data.summary), run.data.warnings)
assert.equal(run.data.summary.target, 3)          // (50 groups + 36 CP + ceil(9/2)) / 32, rounded up
assert.equal(run.data.unplaced.length, 9)
const groupsOf = al => {
  const g = Object.fromEntries(fac.map(x => [x, new Set()]))
  for (const a of al) g[a.faculty_id].add(a.project ? 'p:' + a.project : 'r:' + a.roll)
  return Object.fromEntries(fac.map(x => [x, g[x].size]))
}
const d1 = (await call('/api/admin/data', { token: adm })).data
assert.equal(d1.allotment.length, 136)
assert.equal(d1.allotment.filter(a => a.track === 'CP').length, 36)
assert.ok(Object.values(groupsOf(d1.allotment)).every(v => v <= 3), JSON.stringify(groupsOf(d1.allotment)))
for (const r of ihRows) {
  const x = d1.allotment.find(y => y.roll === r.roll)
  assert.deepEqual([x.faculty_id, x.fixed, x.basis, x.project], [r.faculty_id, 1, 'In-house project', r.project])
}
const basis = {}; d1.allotment.forEach(a => basis[a.basis] = (basis[a.basis] || 0) + 1); console.log('basis', basis)

// publish refused while MP students are unplaced
assert.equal((await call('/api/admin/allot/publish', { method: 'POST', token: adm, body: { published: true } })).status, 409)
// coordinator places them by hand (each as a group of one) with faculty who have room
let g1 = groupsOf(d1.allotment)
for (const roll of run.data.unplaced) {
  const f = fac.reduce((a, b) => (g1[b] < g1[a] ? b : a))
  assert.equal((await call('/api/admin/allot/set', { method: 'POST', token: adm, body: { roll, faculty_id: f } })).status, 200)
  g1[f]++
}
// two hand-placed students given the same title form one group
{
  const [u1, u2] = run.data.unplaced
  for (const roll of [u1, u2]) assert.equal((await call('/api/admin/allot/set', { method: 'POST', token: adm, body: { roll, faculty_id: fac[0], project: 'Shared title' } })).status, 200)
  const dd = (await call('/api/admin/data', { token: adm })).data
  const pair = dd.allotment.filter(y => y.project === 'Shared title')
  assert.equal(pair.length, 2); assert.ok(pair.every(y => y.faculty_id === fac[0] && y.fixed === 1))
  // same supervisor re-selected without a title keeps the title; in-house basis kept
  await call('/api/admin/allot/set', { method: 'POST', token: adm, body: { roll: ihRows[2].roll, faculty_id: ihRows[2].faculty_id } })
  const k = (await call('/api/admin/data', { token: adm })).data.allotment.find(y => y.roll === ihRows[2].roll)
  assert.deepEqual([k.project, k.basis], [ihRows[2].project, 'In-house project'])
}
// hand-set to another supervisor clears the project title; re-run keeps everything fixed
const ih = ihRows.slice(0, 2)
await call('/api/admin/allot/set', { method: 'POST', token: adm, body: { roll: ih[1].roll, faculty_id: fac[31] } })
await call('/api/admin/allot/run', { method: 'POST', token: adm, body: {} })
const d2 = (await call('/api/admin/data', { token: adm })).data
assert.equal(d2.allotment.length, 145)
assert.equal(d2.allotment.find(y => y.roll === ih[1].roll).project, null)
assert.equal(d2.allotment.find(y => y.roll === ih[1].roll).faculty_id, fac[31])
assert.equal(d2.allotment.find(y => y.roll === ih[0].roll).project, 'Project 0')

// publish refused when allotment is stale (a CP verified after the run)
await call('/api/admin/cp/review', { method: 'POST', token: adm, body: { roll: cpRolls[38], status: 'verified' } })
assert.equal((await call('/api/admin/allot/publish', { method: 'POST', token: adm, body: { published: true } })).status, 409)
await call('/api/admin/cp/review', { method: 'POST', token: adm, body: { roll: cpRolls[38], status: 'submitted' } })
// publish
assert.equal((await call('/api/admin/allot/publish', { method: 'POST', token: adm, body: { published: true } })).status, 200)
const me1 = (await call('/api/me', { token: tokens[rolls[1]] })).data
assert.ok(me1.allotment && me1.allotment.faculty_name)
const meIh = (await call('/api/me', { token: tokens[ih[0].roll] })).data
if (meIh.allotment) assert.equal(meIh.allotment.project, 'Project 0')
const list = await call('/api/allotment', { token: tokens[rolls[1]] })
assert.equal(list.data.rows.length, 145)
assert.equal((await call('/api/me/choices', { method: 'POST', token: tokens[rolls[2]], body: { track: 'MP', cpi: 8, phone: '9876543210', choice1: fac[0], choice2: fac[1], choice3: fac[2] } })).status, 403)
assert.equal((await call('/api/admin/allot/run', { method: 'POST', token: adm, body: {} })).status, 409)

// verified CP student cannot switch to MP (publish lock also applies)
assert.equal((await call('/api/me/choices', { method: 'POST', token: tokens[cpRolls[0]], body: { track: 'MP', cpi: '8', phone: '9876543210', choice1: fac[0], choice2: fac[1], choice3: fac[2] } })).status, 403)

// password reset invalidates session
assert.equal((await call('/api/admin/reset-password', { method: 'POST', token: adm, body: { roll: rolls[5] } })).status, 200)
assert.equal((await call('/api/me', { token: tokens[rolls[5]] })).status, 401)
assert.equal((await call('/api/login', { method: 'POST', body: { roll: rolls[5], password: '' } })).data.setup, true)

// lockout after 8 wrong passwords
for (let i = 0; i < 8; i++) await call('/api/login', { method: 'POST', body: { roll: rolls[7], password: 'nope-nope' } })
assert.equal((await call('/api/login', { method: 'POST', body: { roll: rolls[7], password: 'pass-' + rolls[7] } })).status, 429)
// coordinator adds a CP confirmation for an MP student (refused while published)
{
  const mk = () => { const fd = new FormData(); fd.append('roll', rolls[120]); fd.append('company', 'KHS Test'); fd.append('start_date', '2027-01-01'); fd.append('file', pdf, 'mail.pdf'); return fd }
  assert.equal((await call('/api/admin/cp/add', { method: 'POST', token: adm, form: mk() })).status, 409)
  await call('/api/admin/allot/publish', { method: 'POST', token: adm, body: { published: false } })
  const noFile = new FormData(); noFile.append('roll', rolls[121]); noFile.append('company', 'X')
  assert.equal((await call('/api/admin/cp/add', { method: 'POST', token: adm, form: noFile })).status, 400)
  const r = await call('/api/admin/cp/add', { method: 'POST', token: adm, form: mk() })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  const dd = (await call('/api/admin/data', { token: adm })).data
  const c = dd.cp.find(x => x.roll === rolls[120])
  assert.deepEqual([c.status, c.company, c.remark], ['verified', 'KHS Test', 'Added by coordinator'])
  assert.equal(dd.students.find(x => x.roll === rolls[120]).track, 'CP')
  assert.equal((await call('/api/admin/cp/file?roll=' + rolls[120], { token: adm })).status, 200)
  // next run allots the student as CP
  await call('/api/admin/allot/run', { method: 'POST', token: adm, body: {} })
  const d9 = (await call('/api/admin/data', { token: adm })).data
  assert.equal(d9.allotment.find(x => x.roll === rolls[120]).track, 'CP')
}
console.log('E2E OK')

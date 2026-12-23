// Supervisor allotment for B.Tech. ME Major (MP) and Comprehensive (CP) projects.
//
// Rules (CP/MP Policy v2.0, clauses 8(iv) and 21, plus the department decision of Dec 2026):
//  * CP and MP students are allotted separately, so that every faculty member gets an equal
//    share of CP students and an equal share of MP students.
//  * Within a track, students are taken in order of CPI (highest first). Ties: earlier
//    submission of choices, then roll number.
//  * With n students and F active faculty in a track, every faculty member gets either
//    floor(n/F) or floor(n/F)+1 students; exactly n mod F faculty get the extra one. The extra
//    seats go to whoever is chosen first.
//  * A student gets the first of their three choices that still has a seat. If none has, the
//    student is placed, after all choice-holders, with the faculty member who has the fewest
//    students in that track (then fewest in total), so the split stays equal.
//  * Fixed (manually set) allotments are kept and counted before the run.

export function effectiveCpi(s) {
  const v = s.cpi_official ?? s.cpi
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function rankOrder(a, b) {
  const ca = effectiveCpi(a)
  const cb = effectiveCpi(b)
  if (ca !== cb) {
    if (ca === null) return 1
    if (cb === null) return -1
    return cb - ca
  }
  const ta = a.choices_at || '9999'
  const tb = b.choices_at || '9999'
  if (ta !== tb) return ta < tb ? -1 : 1
  return a.roll < b.roll ? -1 : a.roll > b.roll ? 1 : 0
}

export function computeAllotment({ students, faculty, fixed = {} }) {
  const fac = [...faculty].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || (a.name < b.name ? -1 : 1))
  const facIds = new Set(fac.map(f => f.id))
  const order = new Map(fac.map((f, i) => [f.id, i]))
  const F = fac.length
  const rows = []
  const warnings = []
  const summary = {}
  const total = Object.fromEntries(fac.map(f => [f.id, 0]))

  if (F === 0) {
    return { rows, summary, warnings: ['No active faculty members.'] }
  }

  for (const track of ['CP', 'MP']) {
    const pool = students.filter(s => s.track === track)
    const n = pool.length
    const base = Math.floor(n / F)
    const extra = n - base * F
    const load = Object.fromEntries(fac.map(f => [f.id, 0]))

    // Fixed allotments first.
    const free = []
    for (const s of pool) {
      const fx = fixed[s.roll]
      if (fx && facIds.has(fx)) {
        load[fx]++
        total[fx]++
        rows.push({ roll: s.roll, faculty_id: fx, track, basis: 'Set by coordinator', rank: null, fixed: true })
      } else {
        if (fx) warnings.push(`${s.roll}: hand-set supervisor is no longer active; allotted again by the rules.`)
        free.push(s)
      }
    }
    let extrasUsed = fac.reduce((acc, f) => acc + Math.max(0, load[f.id] - base), 0)
    const hasSeat = id => load[id] < base || (load[id] < base + 1 && extrasUsed < extra)
    const take = (id) => {
      if (load[id] >= base) extrasUsed++
      load[id]++
      total[id]++
    }

    free.sort(rankOrder)
    const rankOf = new Map(free.map((s, i) => [s.roll, i + 1]))
    const deferred = []
    for (const s of free) {
      const choices = (s.choices || []).filter(Boolean)
      let placed = null
      for (let k = 0; k < choices.length; k++) {
        const id = choices[k]
        if (facIds.has(id) && hasSeat(id)) {
          take(id)
          placed = { faculty_id: id, basis: `Choice ${k + 1}` }
          break
        }
      }
      if (placed) rows.push({ roll: s.roll, track, rank: rankOf.get(s.roll), ...placed })
      else deferred.push(s)
    }

    for (const s of deferred) {
      let candidates = fac.filter(f => hasSeat(f.id))
      if (candidates.length === 0) {
        candidates = fac
        warnings.push(`${track}: seat limit exceeded for ${s.roll} (check coordinator-set allotments).`)
      }
      candidates.sort((a, b) => load[a.id] - load[b.id] || total[a.id] - total[b.id] || order.get(a.id) - order.get(b.id))
      const id = candidates[0].id
      take(id)
      const hadChoices = (s.choices || []).some(Boolean)
      rows.push({
        roll: s.roll, faculty_id: id, track, rank: rankOf.get(s.roll),
        basis: hadChoices ? 'Auto (choices full)' : 'Auto (no choices)',
      })
    }

    const noCpi = pool.filter(s => effectiveCpi(s) === null).length
    if (noCpi) warnings.push(`${track}: ${noCpi} student(s) without CPI were placed last.`)
    summary[track] = { students: n, faculty: F, base, extra, load }
  }

  return { rows, summary, warnings }
}

// Group-based rule (department decision, 23 Dec 2026): every faculty member ends up with the same
// number of project GROUPS, `target` (default: total expected groups / faculty, rounded up).
// An in-house MP group (one or two students on one project title) is one group; each CP student
// is one group.
//  * Fixed allotments (in-house projects, hand-set) are kept. Fixed students with the same
//    supervisor and project title form one group; any other fixed student is a group alone.
//  * CP students, in merit order, get the first of their choices with fewer than `target` groups.
//    So a faculty member with 3 in-house groups and a target of 4 takes at most 1 CP student.
//    Students whose choices are all full go to the faculty member with the fewest groups.
//  * MP students without a fixed allotment are NOT placed: they still have to form a group of one
//    or two and take an in-house project with a faculty member who has room (`groups` < target).
export function groupKey(roll, fx) {
  return fx.project ? `${fx.faculty_id}|${fx.project.trim().toLowerCase()}` : `${fx.faculty_id}|roll:${roll}`
}

export function computeGroupAllotment({ students, faculty, fixed = {}, target = null }) {
  const fac = [...faculty].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || (a.name < b.name ? -1 : 1))
  const facIds = new Set(fac.map(f => f.id))
  const order = new Map(fac.map((f, i) => [f.id, i]))
  const F = fac.length
  const rows = []
  const warnings = []
  const unplaced = []
  if (F === 0) return { rows, summary: {}, warnings: ['No active faculty members.'], unplaced, groups: {} }

  const keys = Object.fromEntries(fac.map(f => [f.id, new Set()]))
  const cpLoad = Object.fromEntries(fac.map(f => [f.id, 0]))
  const freeCp = []
  for (const s of students) {
    const raw = fixed[s.roll]
    const fx = typeof raw === 'string' ? { faculty_id: raw } : raw
    if (fx && facIds.has(fx.faculty_id)) {
      keys[fx.faculty_id].add(groupKey(s.roll, fx))
      if (s.track === 'CP') cpLoad[fx.faculty_id]++
      rows.push({ roll: s.roll, faculty_id: fx.faculty_id, track: s.track, basis: 'Set by coordinator', rank: null, fixed: true })
      continue
    }
    if (fx) warnings.push(`${s.roll}: hand-set supervisor is no longer active; allotted again by the rules.`)
    if (s.track === 'CP') freeCp.push(s)
    else unplaced.push(s.roll)
  }
  const load = Object.fromEntries(fac.map(f => [f.id, keys[f.id].size]))
  const fixedGroups = fac.reduce((a, f) => a + load[f.id], 0)
  const expected = fixedGroups + freeCp.length + Math.ceil(unplaced.length / 2)
  const T = Number.isInteger(target) && target > 0 ? target : Math.max(1, Math.ceil(expected / F))
  for (const f of fac) if (load[f.id] > T) warnings.push(`${f.name} already has ${load[f.id]} groups (target ${T}).`)
  const take = id => { load[id]++; cpLoad[id]++ }

  freeCp.sort(rankOrder)
  const rankOf = new Map(freeCp.map((s, i) => [s.roll, i + 1]))
  const deferred = []
  for (const s of freeCp) {
    const choices = (s.choices || []).filter(Boolean)
    let placed = null
    for (let k = 0; k < choices.length; k++) {
      if (facIds.has(choices[k]) && load[choices[k]] < T) { take(choices[k]); placed = { faculty_id: choices[k], basis: `Choice ${k + 1}` }; break }
    }
    if (placed) rows.push({ roll: s.roll, track: 'CP', rank: rankOf.get(s.roll), ...placed })
    else deferred.push(s)
  }
  for (const s of deferred) {
    const cand = [...fac].sort((a, b) => load[a.id] - load[b.id] || cpLoad[a.id] - cpLoad[b.id] || order.get(a.id) - order.get(b.id))
    const id = cand[0].id
    if (load[id] >= T) warnings.push(`CP: ${s.roll} placed above the target of ${T} groups.`)
    take(id)
    rows.push({ roll: s.roll, faculty_id: id, track: 'CP', rank: rankOf.get(s.roll),
      basis: (s.choices || []).some(Boolean) ? 'Auto (choices full)' : 'Auto (no choices)' })
  }
  const noCpi = freeCp.filter(s => effectiveCpi(s) === null).length
  if (noCpi) warnings.push(`CP: ${noCpi} student(s) without CPI were placed last.`)
  const room = fac.reduce((a, f) => a + Math.max(0, T - load[f.id]), 0)
  if (unplaced.length) warnings.push(`MP: ${unplaced.length} student(s) have no in-house project yet and are not allotted; ${room} group place(s) left at a target of ${T}.`)
  return { rows, summary: { target: T, faculty: F, cp: freeCp.length, fixedGroups, room }, warnings, unplaced, groups: load }
}

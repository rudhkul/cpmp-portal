// API for the ME CP/MP project portal (Cloudflare Worker + D1 + KV).
//
// Bindings: DB (D1), FILES (KV).
// Secrets:  SESSION_SECRET (random, >= 32 chars), ADMIN_PASSWORD, PEPPER (random).
// Vars:     ALLOWED_ORIGINS (comma separated).

import { computeGroupAllotment, effectiveCpi } from './allot.js'

const SESSION_TTL_MS = 12 * 60 * 60 * 1000
const MAX_PDF_BYTES = 5 * 1024 * 1024
const PBKDF2_ITERATIONS = 10000
const ROLL_RE = /^[0-9]{2}B[A-Z]{2,3}[0-9]{3}D?$/
const MAX_UPLOADS = 10            // PDF uploads per student (protects the KV daily write limit)
const MAX_FAILS = 8               // wrong passwords before a 15-minute lock
const LOCK_MS = 15 * 60 * 1000

// ── helpers ─────────────────────────────────────────────────────────────

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

const nowIso = () => new Date().toISOString()

function corsHeaders(env, request) {
  const origin = request.headers.get('Origin') || ''
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
  const headers = { Vary: 'Origin' }
  if (allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type'
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
    headers['Access-Control-Max-Age'] = '86400'
  }
  return headers
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
  })
}

async function readJson(request) {
  try { return await request.json() } catch { throw new HttpError(400, 'Invalid request body.') }
}

function str(v, max = 300) {
  if (v === undefined || v === null) return ''
  return String(v).trim().slice(0, max)
}

function b64url(bytes) {
  let bin = ''
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlDecode(s) {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)
  return Uint8Array.from(atob(p), c => c.charCodeAt(0))
}

function timingSafeEqual(a, b) {
  a = String(a); b = String(b)
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))
}

async function hashPassword(password, saltB64, env) {
  const salt = saltB64 ? b64urlDecode(saltB64) : crypto.getRandomValues(new Uint8Array(16))
  const peppered = await hmac(env.PEPPER, password)
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(peppered), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256)
  return { hash: b64url(bits), salt: b64url(salt) }
}

async function signToken(payload, env) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)))
  return `${body}.${await hmac(env.SESSION_SECRET, body)}`
}

async function verifyToken(token, env) {
  if (!token || !token.includes('.')) return null
  const [body, sig] = token.split('.')
  if (!timingSafeEqual(await hmac(env.SESSION_SECRET, body), sig)) return null
  try {
    const p = JSON.parse(new TextDecoder().decode(b64urlDecode(body)))
    if (!p.exp || p.exp < Date.now()) return null
    return p
  } catch { return null }
}

async function adminFingerprint(env) {
  return (await hmac(env.SESSION_SECRET, 'admin:' + env.ADMIN_PASSWORD)).slice(0, 16)
}

async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all()
  return Object.fromEntries(results.map(r => [r.key, r.value]))
}

function passed(deadline) {
  const t = Date.parse(deadline || '')
  return Number.isFinite(t) && Date.now() > t
}

async function audit(env, actor, action, detail) {
  await env.DB.prepare('INSERT INTO audit (at, actor, action, detail) VALUES (?, ?, ?, ?)')
    .bind(nowIso(), actor, action, typeof detail === 'string' ? detail : JSON.stringify(detail)).run()
}

async function activeFaculty(env) {
  const { results } = await env.DB.prepare('SELECT id, name, email, sort FROM faculty WHERE active = 1 ORDER BY sort, name').all()
  return results
}

function publicCp(cp) {
  if (!cp) return null
  const { file_key: _k, ...rest } = cp
  return { ...rest, has_file: Boolean(cp.file_key) }
}

// ── auth ────────────────────────────────────────────────────────────────

async function session(request, env) {
  const auth = request.headers.get('Authorization') || ''
  const p = await verifyToken(auth.replace(/^Bearer\s+/i, ''), env)
  if (!p || p.role === 'file') throw new HttpError(401, 'Please log in again.')
  if (p.role === 'admin') {
    if (p.pv !== await adminFingerprint(env)) throw new HttpError(401, 'Please log in again.')
    return p
  }
  const s = await env.DB.prepare('SELECT roll, pw_hash FROM students WHERE roll = ?').bind(p.sub).first()
  if (!s || !s.pw_hash || s.pw_hash.slice(0, 12) !== p.pv) throw new HttpError(401, 'Please log in again.')
  return p
}

function requireAdmin(sess) {
  if (sess.role !== 'admin') throw new HttpError(403, 'Coordinator access only.')
}

function normRoll(v) { return str(v, 20).toUpperCase().replace(/\s+/g, '') }

function checkNewPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 100) {
    throw new HttpError(400, 'Password must be 8 to 100 characters.')
  }
}

async function login(request, env) {
  const body = await readJson(request)
  const roll = normRoll(body.roll)
  const password = typeof body.password === 'string' ? body.password : ''

  if (roll === 'ADMIN') {
    if (!env.ADMIN_PASSWORD || !timingSafeEqual(password, env.ADMIN_PASSWORD)) throw new HttpError(401, 'Wrong password.')
    const exp = Date.now() + SESSION_TTL_MS
    await audit(env, 'admin', 'login', '')
    return { token: await signToken({ sub: 'admin', role: 'admin', exp, pv: await adminFingerprint(env) }, env), role: 'admin', exp }
  }

  const s = await env.DB.prepare('SELECT roll, name, pw_hash, pw_salt, fail_count, fail_until FROM students WHERE roll = ?').bind(roll).first()
  if (!s) throw new HttpError(404, 'This roll number is not on the Semester VII ME list. Contact the project coordinator.')
  if (!s.pw_hash) return { setup: true, roll: s.roll, name: s.name }
  if (s.fail_until && Date.parse(s.fail_until) > Date.now()) {
    throw new HttpError(429, 'Too many wrong passwords. Try again after 15 minutes, or ask the project coordinator to reset your password.')
  }
  const { hash } = await hashPassword(password, s.pw_salt, env)
  if (!timingSafeEqual(hash, s.pw_hash)) {
    const fails = (s.fail_count || 0) + 1
    const until = fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MS).toISOString() : null
    await env.DB.prepare('UPDATE students SET fail_count = ?, fail_until = ? WHERE roll = ?').bind(until ? 0 : fails, until, roll).run()
    throw new HttpError(401, 'Wrong password. If you forgot it, ask the project coordinator to reset it.')
  }
  await env.DB.prepare('UPDATE students SET last_login = ?, fail_count = 0, fail_until = NULL WHERE roll = ?').bind(nowIso(), roll).run()
  const exp = Date.now() + SESSION_TTL_MS
  const token = await signToken({ sub: roll, role: 'student', exp, pv: s.pw_hash.slice(0, 12) }, env)
  return { token, role: 'student', exp, me: await me(env, { sub: roll }) }
}

async function setupPassword(request, env) {
  const body = await readJson(request)
  const roll = normRoll(body.roll)
  checkNewPassword(body.password)
  const s = await env.DB.prepare('SELECT roll, pw_hash FROM students WHERE roll = ?').bind(roll).first()
  if (!s) throw new HttpError(404, 'Roll number not found.')
  if (s.pw_hash) throw new HttpError(409, 'A password is already set for this roll number. If it was not you, contact the project coordinator.')
  const { hash, salt } = await hashPassword(body.password, null, env)
  const res = await env.DB.prepare('UPDATE students SET pw_hash = ?, pw_salt = ?, pw_set_at = ?, last_login = ? WHERE roll = ? AND pw_hash IS NULL')
    .bind(hash, salt, nowIso(), nowIso(), roll).run()
  if (!res.meta.changes) throw new HttpError(409, 'A password is already set for this roll number.')
  await audit(env, roll, 'password-setup', '')
  const exp = Date.now() + SESSION_TTL_MS
  const token = await signToken({ sub: roll, role: 'student', exp, pv: hash.slice(0, 12) }, env)
  return { token, role: 'student', exp, me: await me(env, { sub: roll }) }
}

async function changePassword(request, env, sess) {
  const body = await readJson(request)
  checkNewPassword(body.newPassword)
  const s = await env.DB.prepare('SELECT pw_hash, pw_salt FROM students WHERE roll = ?').bind(sess.sub).first()
  const { hash: oldHash } = await hashPassword(String(body.oldPassword || ''), s.pw_salt, env)
  if (!timingSafeEqual(oldHash, s.pw_hash)) throw new HttpError(401, 'Current password is wrong.')
  const { hash, salt } = await hashPassword(body.newPassword, null, env)
  await env.DB.prepare('UPDATE students SET pw_hash = ?, pw_salt = ?, pw_set_at = ? WHERE roll = ?').bind(hash, salt, nowIso(), sess.sub).run()
  await audit(env, sess.sub, 'password-change', '')
  const exp = Date.now() + SESSION_TTL_MS
  return { token: await signToken({ sub: sess.sub, role: 'student', exp, pv: hash.slice(0, 12) }, env), exp }
}

// ── student ─────────────────────────────────────────────────────────────

async function me(env, sess) {
  const [st, cps, set, al] = await env.DB.batch([
    env.DB.prepare(`SELECT roll, name, email, division, phone, track, cpi, cpi_official,
      choice1, choice2, choice3, choices_at, updated_at FROM students WHERE roll = ?`).bind(sess.sub),
    env.DB.prepare('SELECT * FROM cp_submissions WHERE roll = ?').bind(sess.sub),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'published'"),
    env.DB.prepare(`SELECT a.track, a.faculty_id, a.project, f.name AS faculty_name, f.email AS faculty_email
        FROM allotment a LEFT JOIN faculty f ON f.id = a.faculty_id WHERE a.roll = ?`).bind(sess.sub),
  ])
  const published = set.results[0]?.value === '1'
  return { student: st.results[0], cp: publicCp(cps.results[0]), allotment: published ? (al.results[0] || null) : null }
}

async function saveChoices(request, env, sess) {
  const settings = await getSettings(env)
  if (settings.published === '1') throw new HttpError(403, 'The allotment has been published. Choices are closed.')
  if (passed(settings.choices_deadline)) throw new HttpError(403, 'The last date for choices has passed.')
  const body = await readJson(request)
  const track = body.track === 'CP' ? 'CP' : body.track === 'MP' ? 'MP' : null
  if (!track) throw new HttpError(400, 'Select the project type (CP or MP).')
  const cpiRaw = typeof body.cpi === 'number' ? String(body.cpi) : typeof body.cpi === 'string' ? body.cpi.trim() : ''
  const cpi = /^\d{1,2}(\.\d{1,2})?$/.test(cpiRaw) ? Number(cpiRaw) : NaN
  if (!Number.isFinite(cpi) || cpi < 0 || cpi > 10) throw new HttpError(400, 'CPI must be a number between 0 and 10, with at most two decimals.')
  const phone = str(body.phone, 20)
  if (!/^[0-9+\-\s]{10,20}$/.test(phone)) throw new HttpError(400, 'Enter a valid mobile number.')
  const choices = [body.choice1, body.choice2, body.choice3].map(c => str(c, 80))
  if (choices.some(c => !c)) throw new HttpError(400, 'Select three supervisor choices.')
  if (new Set(choices).size !== 3) throw new HttpError(400, 'The three choices must be different faculty members.')
  const active = new Set((await activeFaculty(env)).map(f => f.id))
  if (choices.some(c => !active.has(c))) throw new HttpError(400, 'One of the selected faculty members is not available.')

  const cp = await env.DB.prepare('SELECT status FROM cp_submissions WHERE roll = ?').bind(sess.sub).first()
  if (track === 'CP' && !cp && passed(settings.cp_deadline)) {
    throw new HttpError(403, 'The last date for CP confirmation has passed and no confirmation was uploaded. Choose MP.')
  }
  if (track === 'MP' && cp && cp.status === 'verified') {
    throw new HttpError(403, 'Your CP confirmation is verified. To change to MP, ask the project coordinator first.')
  }

  const prev = await env.DB.prepare('SELECT choice1, choice2, choice3, choices_at FROM students WHERE roll = ?').bind(sess.sub).first()
  const sameChoices = prev && prev.choice1 === choices[0] && prev.choice2 === choices[1] && prev.choice3 === choices[2]
  const choicesAt = sameChoices && prev.choices_at ? prev.choices_at : nowIso()
  await env.DB.prepare(`UPDATE students SET track = ?, cpi = ?, phone = ?, choice1 = ?, choice2 = ?, choice3 = ?,
      choices_at = ?, updated_at = ? WHERE roll = ?`)
    .bind(track, Math.round(cpi * 100) / 100, phone, ...choices, choicesAt, nowIso(), sess.sub).run()
  await audit(env, sess.sub, 'choices', { track, cpi, choices })
  return { ok: true }
}

const CP_FIELDS = {
  company: [150, true], location: [150, true], ind_sup_name: [100, true], ind_sup_desig: [100, false],
  ind_sup_email: [120, true], ind_sup_phone: [20, false], start_date: [10, true], end_date: [10, false],
  stipend: [60, false], evidence_type: [40, true], confirmed_on: [10, true], project_area: [200, true],
  design_task: [1500, false],
}

async function saveCp(request, env, sess) {
  const settings = await getSettings(env)
  const existing = await env.DB.prepare('SELECT * FROM cp_submissions WHERE roll = ?').bind(sess.sub).first()
  const late = passed(settings.cp_deadline)
  const resubmitAllowed = existing && existing.status === 'returned' && !passed(settings.choices_deadline)
  if (late && !resubmitAllowed) throw new HttpError(403, 'The last date for CP confirmation has passed.')
  if (existing && existing.status === 'verified') throw new HttpError(403, 'Your CP confirmation is already verified. Contact the coordinator to change it.')
  if (settings.published === '1') throw new HttpError(403, 'The allotment has been published. CP details are closed.')

  let form
  try { form = await request.formData() } catch { throw new HttpError(400, 'Invalid form data.') }
  const data = {}
  for (const [k, [max, req]] of Object.entries(CP_FIELDS)) {
    data[k] = str(form.get(k), max)
    if (req && !data[k]) throw new HttpError(400, `Missing field: ${k.replace(/_/g, ' ')}.`)
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.ind_sup_email)) throw new HttpError(400, 'Enter a valid e-mail for the industry supervisor.')
  for (const d of ['start_date', 'end_date', 'confirmed_on']) {
    if (data[d] && !/^\d{4}-\d{2}-\d{2}$/.test(data[d])) throw new HttpError(400, `Invalid date: ${d.replace(/_/g, ' ')}.`)
  }
  if (!['Offer letter', 'Confirmation e-mail', 'Other letter'].includes(data.evidence_type)) {
    throw new HttpError(400, 'Select the type of confirmation document.')
  }

  const oldKey = existing?.file_key || null
  let fileKey = oldKey
  let fileName = existing?.file_name || null
  let fileSize = existing?.file_size || null
  let uploads = existing?.uploads || 0
  let newKey = null
  const file = form.get('file')
  if (file && typeof file === 'object' && file.size > 0) {
    if (file.size > MAX_PDF_BYTES) throw new HttpError(400, 'The PDF must be 5 MB or smaller.')
    if (uploads >= MAX_UPLOADS) throw new HttpError(429, 'Upload limit reached. Contact the project coordinator.')
    const buf = await file.arrayBuffer()
    const head = new TextDecoder().decode(new Uint8Array(buf.slice(0, 5)))
    if (head !== '%PDF-') throw new HttpError(400, 'Upload a PDF file (save the e-mail or letter as PDF).')
    newKey = `cp/${sess.sub}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.pdf`
    await env.FILES.put(newKey, buf, { metadata: { roll: sess.sub, name: str(file.name, 120) } })
    uploads++
    fileKey = newKey
    fileName = str(file.name, 120) || 'confirmation.pdf'
    fileSize = file.size
  }
  if (!fileKey) throw new HttpError(400, 'Attach the offer letter or confirmation e-mail as a PDF.')

  const cols = Object.keys(CP_FIELDS)
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cp_submissions (roll, ${cols.join(', ')}, file_key, file_name, file_size, uploads, submitted_at, status, remark, reviewed_at, noc_issued)
          VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?, ?, ?, ?, 'submitted', NULL, NULL, 0)
          ON CONFLICT(roll) DO UPDATE SET ${cols.map(c => `${c} = excluded.${c}`).join(', ')},
            file_key = excluded.file_key, file_name = excluded.file_name, file_size = excluded.file_size, uploads = excluded.uploads,
            submitted_at = excluded.submitted_at, status = 'submitted', remark = NULL, reviewed_at = NULL, noc_issued = 0`)
        .bind(sess.sub, ...cols.map(c => data[c] || null), fileKey, fileName, fileSize, uploads, nowIso()),
      env.DB.prepare("UPDATE students SET track = 'CP', updated_at = ? WHERE roll = ?").bind(nowIso(), sess.sub),
    ])
  } catch (err) {
    if (newKey) await env.FILES.delete(newKey).catch(() => {})
    throw err
  }
  if (newKey && oldKey && oldKey !== newKey) await env.FILES.delete(oldKey).catch(() => {})
  await audit(env, sess.sub, 'cp-submit', { company: data.company })
  return { ok: true }
}

// Coordinator adds (or replaces) a CP confirmation for a student, e.g. one received by e-mail.
// Stored as verified; the student's type becomes CP. Only company and the PDF are required.
async function adminAddCp(request, env) {
  const settings = await getSettings(env)
  if (settings.published === '1') throw new HttpError(409, 'Unpublish the allotment before changing CP details.')
  let form
  try { form = await request.formData() } catch { throw new HttpError(400, 'Invalid form data.') }
  const roll = normRoll(form.get('roll'))
  const st = await env.DB.prepare('SELECT roll FROM students WHERE roll = ?').bind(roll).first()
  if (!st) throw new HttpError(404, 'Roll number not found.')
  const data = {}
  for (const [k, [max]] of Object.entries(CP_FIELDS)) data[k] = str(form.get(k), max)
  if (!data.company) throw new HttpError(400, 'Company is required.')
  for (const d of ['start_date', 'end_date', 'confirmed_on']) {
    if (data[d] && !/^\d{4}-\d{2}-\d{2}$/.test(data[d])) throw new HttpError(400, `Invalid date: ${d.replace(/_/g, ' ')}.`)
  }
  const existing = await env.DB.prepare('SELECT file_key, file_name, file_size, uploads FROM cp_submissions WHERE roll = ?').bind(roll).first()
  let fileKey = existing?.file_key || null
  let fileName = existing?.file_name || null
  let fileSize = existing?.file_size || null
  let newKey = null
  const file = form.get('file')
  if (file && typeof file === 'object' && file.size > 0) {
    if (file.size > MAX_PDF_BYTES) throw new HttpError(400, 'The PDF must be 5 MB or smaller.')
    const buf = await file.arrayBuffer()
    if (new TextDecoder().decode(new Uint8Array(buf.slice(0, 5))) !== '%PDF-') throw new HttpError(400, 'Upload a PDF file.')
    newKey = `cp/${roll}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.pdf`
    await env.FILES.put(newKey, buf, { metadata: { roll, name: str(file.name, 120), by: 'admin' } })
    fileKey = newKey
    fileName = str(file.name, 120) || 'confirmation.pdf'
    fileSize = file.size
  }
  if (!fileKey) throw new HttpError(400, 'Attach the confirmation as a PDF.')
  const cols = Object.keys(CP_FIELDS)
  const at = nowIso()
  const remark = str(form.get('remark'), 500) || 'Added by coordinator'
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cp_submissions (roll, ${cols.join(', ')}, file_key, file_name, file_size, uploads, submitted_at, status, remark, reviewed_at, noc_issued)
          VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?, ?, ?, ?, 'verified', ?, ?, 0)
          ON CONFLICT(roll) DO UPDATE SET ${cols.map(c => `${c} = excluded.${c}`).join(', ')},
            file_key = excluded.file_key, file_name = excluded.file_name, file_size = excluded.file_size,
            submitted_at = excluded.submitted_at, status = 'verified', remark = excluded.remark, reviewed_at = excluded.reviewed_at`)
        .bind(roll, ...cols.map(c => data[c] || null), fileKey, fileName, fileSize, existing?.uploads || 0, at, remark, at),
      env.DB.prepare("UPDATE students SET track = 'CP', updated_at = ? WHERE roll = ?").bind(at, roll),
    ])
  } catch (err) {
    if (newKey) await env.FILES.delete(newKey).catch(() => {})
    throw err
  }
  if (newKey && existing?.file_key && existing.file_key !== newKey) await env.FILES.delete(existing.file_key).catch(() => {})
  await audit(env, 'admin', 'cp-add', { roll, company: data.company })
  return { ok: true }
}

async function sendFile(env, roll, cors) {
  const cp = await env.DB.prepare('SELECT file_key, file_name FROM cp_submissions WHERE roll = ?').bind(roll).first()
  if (!cp || !cp.file_key) throw new HttpError(404, 'No file uploaded.')
  const buf = await env.FILES.get(cp.file_key, 'arrayBuffer')
  if (!buf) throw new HttpError(404, 'File not found.')
  const safe = `${roll}_${(cp.file_name || 'confirmation.pdf').replace(/[^A-Za-z0-9._-]/g, '_')}`
  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${safe}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
      'Cache-Control': 'no-store',
      ...cors,
    },
  })
}

// A short-lived link that opens the PDF as a normal page (works in every browser, on phones too,
// and survives a reload). The token names the stored file, so a replaced upload invalidates old links.
const FILE_LINK_MS = 10 * 60 * 1000

async function fileLink(env, roll) {
  const cp = await env.DB.prepare('SELECT file_key FROM cp_submissions WHERE roll = ?').bind(roll).first()
  if (!cp || !cp.file_key) throw new HttpError(404, 'No file uploaded.')
  const t = await signToken({ sub: roll, role: 'file', k: cp.file_key, exp: Date.now() + FILE_LINK_MS }, env)
  return { url: '/api/file?t=' + encodeURIComponent(t) }
}

async function sendFileByLink(env, t) {
  const text = (status, msg) => new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  const p = await verifyToken(t, env)
  if (!p || p.role !== 'file') return text(403, 'This PDF link has expired. Open the PDF again from the CP/MP portal.')
  const cp = await env.DB.prepare('SELECT file_key, file_name FROM cp_submissions WHERE roll = ?').bind(p.sub).first()
  if (!cp || cp.file_key !== p.k) return text(404, 'This file has been replaced or removed. Open it again from the CP/MP portal.')
  const buf = await env.FILES.get(cp.file_key, 'arrayBuffer')
  if (!buf) return text(404, 'File not found.')
  const name = `${p.sub}_${(cp.file_name || 'confirmation.pdf').replace(/[^A-Za-z0-9._-]/g, '_')}`
  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, no-store',
    },
  })
}

async function allotmentList(env) {
  const settings = await getSettings(env)
  if (settings.published !== '1') throw new HttpError(403, 'The allotment is not published yet.')
  const { results } = await env.DB.prepare(`SELECT a.roll, s.name, a.track, a.project, f.name AS faculty_name
      FROM allotment a JOIN students s ON s.roll = a.roll LEFT JOIN faculty f ON f.id = a.faculty_id
      WHERE COALESCE(s.is_test, 0) = 0
      ORDER BY f.sort, f.name, a.track, a.roll`).all()
  return { rows: results }
}

// ── admin ───────────────────────────────────────────────────────────────

async function adminData(env) {
  const [students, cps, faculty, allot, settings] = await Promise.all([
    env.DB.prepare(`SELECT roll, name, email, division, phone, track, cpi, cpi_official, choice1, choice2, choice3,
        choices_at, updated_at, last_login, pw_set_at, (pw_hash IS NOT NULL) AS has_password, COALESCE(is_test, 0) AS is_test
        FROM students ORDER BY roll`).all(),
    env.DB.prepare('SELECT * FROM cp_submissions').all(),
    env.DB.prepare('SELECT * FROM faculty ORDER BY sort, name').all(),
    env.DB.prepare('SELECT * FROM allotment').all(),
    getSettings(env),
  ])
  return {
    students: students.results,
    cp: cps.results.map(publicCp),
    faculty: faculty.results,
    allotment: allot.results,
    settings,
  }
}

const SETTING_KEYS = ['cp_deadline', 'choices_deadline', 'allotment_target', 'notice']

async function adminSettings(request, env) {
  const body = await readJson(request)
  const current = await getSettings(env)
  const next = { ...current }
  for (const k of SETTING_KEYS) {
    if (body[k] === undefined) continue
    const v = str(body[k], 1000)
    if ((k === 'cp_deadline' || k === 'choices_deadline') && !Number.isFinite(Date.parse(v))) {
      throw new HttpError(400, `Invalid date for ${k.replace('_', ' ')}.`)
    }
    next[k] = v
  }
  if (Date.parse(next.cp_deadline) > Date.parse(next.choices_deadline)) {
    throw new HttpError(400, 'The CP last date must be on or before the last date for choices.')
  }
  await env.DB.batch(SETTING_KEYS.filter(k => body[k] !== undefined).map(k =>
    env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, next[k])))
  await audit(env, 'admin', 'settings', body)
  return { ok: true }
}

async function adminStudents(request, env) {
  const body = await readJson(request)
  const list = Array.isArray(body.students) ? body.students : []
  if (!list.length) throw new HttpError(400, 'No students given.')
  const stmts = []
  for (const s of list) {
    const roll = normRoll(s.roll)
    if (!ROLL_RE.test(roll)) throw new HttpError(400, `Invalid roll number: ${s.roll}`)
    const name = str(s.name, 120)
    if (!name) throw new HttpError(400, `Missing name for ${roll}`)
    const email = str(s.email, 120) || `${roll}@sot.pdpu.ac.in`
    stmts.push(env.DB.prepare(`INSERT INTO students (roll, name, email, division) VALUES (?, ?, ?, ?)
        ON CONFLICT(roll) DO UPDATE SET name = excluded.name, email = excluded.email, division = excluded.division`)
      .bind(roll, name, email, str(s.division, 20) || null))
  }
  await env.DB.batch(stmts)
  await audit(env, 'admin', 'students-upsert', `${list.length} rows`)
  return { ok: true, count: list.length }
}

async function adminDeleteStudent(request, env) {
  const { roll: r } = await readJson(request)
  const roll = normRoll(r)
  const cp = await env.DB.prepare('SELECT file_key FROM cp_submissions WHERE roll = ?').bind(roll).first()
  if (cp?.file_key) await env.FILES.delete(cp.file_key)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM cp_submissions WHERE roll = ?').bind(roll),
    env.DB.prepare('DELETE FROM allotment WHERE roll = ?').bind(roll),
    env.DB.prepare('DELETE FROM students WHERE roll = ?').bind(roll),
  ])
  await audit(env, 'admin', 'student-delete', roll)
  return { ok: true }
}

async function adminResetPassword(request, env) {
  const { roll: r } = await readJson(request)
  const roll = normRoll(r)
  const res = await env.DB.prepare('UPDATE students SET pw_hash = NULL, pw_salt = NULL, pw_set_at = NULL WHERE roll = ?').bind(roll).run()
  if (!res.meta.changes) throw new HttpError(404, 'Roll number not found.')
  await audit(env, 'admin', 'password-reset', roll)
  return { ok: true }
}

async function adminCpi(request, env) {
  const body = await readJson(request)
  const list = Array.isArray(body.rows) ? body.rows : []
  const stmts = []
  for (const row of list) {
    const roll = normRoll(row.roll)
    const v = row.cpi === null || row.cpi === '' ? null : Number(row.cpi)
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 10)) throw new HttpError(400, `Invalid CPI for ${roll}`)
    stmts.push(env.DB.prepare('UPDATE students SET cpi_official = ? WHERE roll = ?').bind(v, roll))
  }
  const results = stmts.length ? await env.DB.batch(stmts) : []
  const unmatched = list.filter((_, i) => !results[i]?.meta?.changes).map(r => normRoll(r.roll))
  await audit(env, 'admin', 'cpi-official', `${stmts.length - unmatched.length} rows`)
  return { ok: true, count: stmts.length - unmatched.length, unmatched }
}

async function adminCpReview(request, env) {
  const body = await readJson(request)
  const roll = normRoll(body.roll)
  const status = ['submitted', 'verified', 'returned'].includes(body.status) ? body.status : null
  if (!status) throw new HttpError(400, 'Invalid status.')
  const res = await env.DB.prepare('UPDATE cp_submissions SET status = ?, remark = ?, noc_issued = ?, reviewed_at = ? WHERE roll = ?')
    .bind(status, str(body.remark, 500) || null, body.noc_issued ? 1 : 0, nowIso(), roll).run()
  if (!res.meta.changes) throw new HttpError(404, 'No CP submission for this roll number.')
  await audit(env, 'admin', 'cp-review', { roll, status, remark: body.remark, noc: !!body.noc_issued })
  return { ok: true }
}

async function adminFaculty(request, env) {
  const body = await readJson(request)
  const id = str(body.id, 80).toLowerCase()
  const name = str(body.name, 120)
  if (!id || !name) throw new HttpError(400, 'Faculty id and name are required.')
  await env.DB.prepare(`INSERT INTO faculty (id, name, email, active, sort) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email, active = excluded.active, sort = excluded.sort`)
    .bind(id, name, str(body.email, 120) || null, body.active ? 1 : 0, Number(body.sort) || 0).run()
  await audit(env, 'admin', 'faculty', { id, name, active: !!body.active })
  return { ok: true }
}

async function effectiveStudents(env) {
  const { results: students } = await env.DB.prepare(`SELECT s.roll, s.track, s.cpi, s.cpi_official, s.choice1, s.choice2, s.choice3,
      s.choices_at, c.status AS cp_status FROM students s LEFT JOIN cp_submissions c ON c.roll = s.roll
      WHERE COALESCE(s.is_test, 0) = 0`).all()
  return students.map(s => ({
    roll: s.roll,
    track: s.track === 'CP' && s.cp_status === 'verified' ? 'CP' : 'MP',
    cpi: s.cpi,
    cpi_official: s.cpi_official,
    choices: [s.choice1, s.choice2, s.choice3],
    choices_at: s.choices_at,
  }))
}

async function adminRunAllotment(request, env) {
  const settings = await getSettings(env)
  if (settings.published === '1') throw new HttpError(409, 'Unpublish the allotment before running it again.')
  const body = await readJson(request)
  const keepFixed = body.keepFixed !== false
  const students = await effectiveStudents(env)
  const faculty = await activeFaculty(env)
  const fixed = {}
  const kept = {}
  if (keepFixed) {
    const { results } = await env.DB.prepare('SELECT roll, faculty_id, basis, project FROM allotment WHERE fixed = 1').all()
    for (const r of results) { fixed[r.roll] = { faculty_id: r.faculty_id, project: r.project }; kept[r.roll] = r }
  }
  if (!faculty.length) throw new HttpError(400, 'No active faculty. Tick at least one faculty member first.')
  const target = Number.isInteger(body.target) && body.target > 0 ? body.target : null
  const { rows, summary, warnings, unplaced, groups } = computeGroupAllotment({ students, faculty, fixed, target })
  const at = nowIso()
  const stmts = [env.DB.prepare('DELETE FROM allotment')]
  for (const r of rows) {
    const k = r.fixed ? kept[r.roll] : null
    stmts.push(env.DB.prepare('INSERT INTO allotment (roll, faculty_id, track, basis, rank, fixed, created_at, project) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(r.roll, r.faculty_id, r.track, k?.basis || r.basis, r.rank, r.fixed ? 1 : 0, at, k?.project || null))
  }
  await env.DB.batch(stmts)
  await audit(env, 'admin', 'allot-run', { count: rows.length, keepFixed, target: summary.target, unplaced: unplaced.length })
  return { ok: true, count: rows.length, summary, warnings, unplaced, groups }
}

async function adminSetAllotment(request, env) {
  const settings = await getSettings(env)
  if (settings.published === '1') throw new HttpError(409, 'Unpublish the allotment before changing it.')
  const body = await readJson(request)
  const roll = normRoll(body.roll)
  const fid = str(body.faculty_id, 80)
  if (!fid) {
    await env.DB.prepare('UPDATE allotment SET fixed = 0 WHERE roll = ?').bind(roll).run()
    await audit(env, 'admin', 'allot-unfix', roll)
    return { ok: true }
  }
  const f = await env.DB.prepare('SELECT id FROM faculty WHERE id = ? AND active = 1').bind(fid).first()
  if (!f) throw new HttpError(400, 'Unknown or inactive faculty member.')
  const [s] = (await effectiveStudents(env)).filter(x => x.roll === roll)
  if (!s) throw new HttpError(404, 'Roll number not found.')
  // project: given -> set it (students with the same supervisor and title are one group);
  // not given -> kept if the supervisor is unchanged, cleared otherwise.
  const hasProject = body.project !== undefined
  const project = hasProject ? (str(body.project, 300) || null) : null
  await env.DB.prepare(`INSERT INTO allotment (roll, faculty_id, track, basis, rank, fixed, created_at, project) VALUES (?, ?, ?, 'Set by coordinator', NULL, 1, ?, ?)
      ON CONFLICT(roll) DO UPDATE SET track = excluded.track, rank = NULL, fixed = 1,
        basis = CASE WHEN allotment.faculty_id = excluded.faculty_id AND allotment.fixed = 1 THEN allotment.basis ELSE excluded.basis END,
        project = CASE WHEN ? THEN excluded.project WHEN allotment.faculty_id = excluded.faculty_id THEN allotment.project ELSE NULL END,
        faculty_id = excluded.faculty_id`)
    .bind(roll, fid, s.track, nowIso(), project, hasProject ? 1 : 0).run()
  await audit(env, 'admin', 'allot-set', { roll, faculty: fid, project: hasProject ? project : undefined })
  return { ok: true }
}

// Bulk import of supervisor + project pairs agreed outside the portal (e.g. the in-house MP project list).
// Each row becomes a fixed allotment, kept on every re-run.
async function adminImportAllotment(request, env) {
  const settings = await getSettings(env)
  if (settings.published === '1') throw new HttpError(409, 'Unpublish the allotment before changing it.')
  const body = await readJson(request)
  const list = Array.isArray(body.rows) ? body.rows : []
  if (!list.length) throw new HttpError(400, 'No rows given.')
  const basis = str(body.basis, 60) || 'In-house project'
  const fac = new Set((await activeFaculty(env)).map(f => f.id))
  const eff = new Map((await effectiveStudents(env)).map(s => [s.roll, s]))
  const errors = []
  for (const r of list) {
    const roll = normRoll(r.roll)
    if (!eff.has(roll)) errors.push(`${roll}: not on the student list`)
    else if (!fac.has(str(r.faculty_id, 80))) errors.push(`${roll}: unknown or inactive faculty ${r.faculty_id}`)
  }
  if (errors.length) throw new HttpError(400, errors.join('; '))
  const at = nowIso()
  await env.DB.batch(list.map(r => {
    const roll = normRoll(r.roll)
    return env.DB.prepare(`INSERT INTO allotment (roll, faculty_id, track, basis, rank, fixed, created_at, project) VALUES (?, ?, ?, ?, NULL, 1, ?, ?)
        ON CONFLICT(roll) DO UPDATE SET faculty_id = excluded.faculty_id, track = excluded.track, basis = excluded.basis, rank = NULL, fixed = 1, project = excluded.project`)
      .bind(roll, str(r.faculty_id, 80), eff.get(roll).track, basis, at, str(r.project, 300) || null)
  }))
  await audit(env, 'admin', 'allot-import', { count: list.length, basis })
  return { ok: true, count: list.length }
}

async function adminPublish(request, env) {
  const body = await readJson(request)
  const value = body.published ? '1' : '0'
  if (value === '1') {
    const students = await effectiveStudents(env)
    const { results } = await env.DB.prepare('SELECT a.roll, a.track, f.active FROM allotment a LEFT JOIN faculty f ON f.id = a.faculty_id').all()
    const al = new Map(results.map(r => [r.roll, r]))
    const missing = students.filter(s => !al.has(s.roll)).map(s => s.roll)
    const wrongTrack = students.filter(s => al.has(s.roll) && al.get(s.roll).track !== s.track).map(s => s.roll)
    const inactive = results.filter(r => al.has(r.roll) && !r.active).map(r => r.roll)
    if (!results.length) throw new HttpError(400, 'Run the allotment first.')
    if (missing.length || wrongTrack.length || inactive.length) {
      throw new HttpError(409, 'The allotment is out of date. Run it again before publishing. ' +
        [missing.length && `Not allotted: ${missing.join(', ')}.`, wrongTrack.length && `CP/MP changed: ${wrongTrack.join(', ')}.`,
          inactive.length && `Inactive supervisor: ${inactive.join(', ')}.`].filter(Boolean).join(' '))
    }
  }
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('published', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(value).run()
  await audit(env, 'admin', value === '1' ? 'publish' : 'unpublish', '')
  return { ok: true }
}

async function adminAudit(env) {
  const { results } = await env.DB.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 500').all()
  return { rows: results }
}

// ── router ──────────────────────────────────────────────────────────────

async function route(request, env, cors) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '')
  const m = request.method

  if (path === '/api/health') return { ok: true }
  if (path === '/api/public' && m === 'GET') {
    const settings = await getSettings(env)
    return {
      now: nowIso(),
      settings: {
        cp_deadline: settings.cp_deadline,
        choices_deadline: settings.choices_deadline,
        allotment_target: settings.allotment_target,
        published: settings.published === '1',
        notice: settings.notice || '',
      },
      faculty: (await activeFaculty(env)).map(f => ({ id: f.id, name: f.name })),
    }
  }
  if (path === '/api/login' && m === 'POST') return login(request, env)
  if (path === '/api/setup' && m === 'POST') return setupPassword(request, env)
  if (path === '/api/file' && m === 'GET') return sendFileByLink(env, url.searchParams.get('t') || '')

  const sess = await session(request, env)

  if (path === '/api/allotment' && m === 'GET') return allotmentList(env)

  if (path.startsWith('/api/me')) {
    if (sess.role !== 'student') throw new HttpError(403, 'Student access only.')
    if (path === '/api/me' && m === 'GET') return me(env, sess)
    if (path === '/api/me/choices' && m === 'POST') return saveChoices(request, env, sess)
    if (path === '/api/me/cp' && m === 'POST') return saveCp(request, env, sess)
    if (path === '/api/me/cp/file' && m === 'GET') return sendFile(env, sess.sub, cors)
    if (path === '/api/me/cp/link' && m === 'GET') return fileLink(env, sess.sub)
    if (path === '/api/me/password' && m === 'POST') return changePassword(request, env, sess)
  }

  if (path.startsWith('/api/admin')) {
    requireAdmin(sess)
    if (path === '/api/admin/data' && m === 'GET') return adminData(env)
    if (path === '/api/admin/settings' && m === 'POST') return adminSettings(request, env)
    if (path === '/api/admin/students' && m === 'POST') return adminStudents(request, env)
    if (path === '/api/admin/students/delete' && m === 'POST') return adminDeleteStudent(request, env)
    if (path === '/api/admin/reset-password' && m === 'POST') return adminResetPassword(request, env)
    if (path === '/api/admin/cpi' && m === 'POST') return adminCpi(request, env)
    if (path === '/api/admin/cp/add' && m === 'POST') return adminAddCp(request, env)
    if (path === '/api/admin/cp/review' && m === 'POST') return adminCpReview(request, env)
    if (path === '/api/admin/cp/file' && m === 'GET') return sendFile(env, normRoll(url.searchParams.get('roll')), cors)
    if (path === '/api/admin/cp/link' && m === 'GET') return fileLink(env, normRoll(url.searchParams.get('roll')))
    if (path === '/api/admin/faculty' && m === 'POST') return adminFaculty(request, env)
    if (path === '/api/admin/allot/run' && m === 'POST') return adminRunAllotment(request, env)
    if (path === '/api/admin/allot/set' && m === 'POST') return adminSetAllotment(request, env)
    if (path === '/api/admin/allot/import' && m === 'POST') return adminImportAllotment(request, env)
    if (path === '/api/admin/allot/publish' && m === 'POST') return adminPublish(request, env)
    if (path === '/api/admin/audit' && m === 'GET') return adminAudit(env)
  }

  throw new HttpError(404, 'Not found.')
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(env, request)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32 || !env.PEPPER || !env.ADMIN_PASSWORD) {
      return json({ error: 'Server configuration incomplete.' }, 503, cors)
    }
    try {
      const out = await route(request, env, cors)
      if (out instanceof Response) return out
      return json(out, 200, cors)
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status, cors)
      console.error(err)
      return json({ error: 'Server error. Please try again.' }, 500, cors)
    }
  },
}

export { effectiveCpi }

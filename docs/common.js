/* Shared helpers for the student and coordinator pages. */
(function () {
  const cfg = window.CPMP_CONFIG || {}
  const local = ['localhost', '127.0.0.1'].includes(location.hostname)
  const API = local ? (cfg.localApi || 'http://localhost:8787') : cfg.api

  function tokenKey(role) { return role === 'admin' ? 'cpmp_admin_token' : 'cpmp_token' }

  function getToken(role) {
    try {
      const raw = localStorage.getItem(tokenKey(role))
      if (!raw) return null
      const t = JSON.parse(raw)
      if (!t.exp || t.exp < Date.now()) return null
      return t.token
    } catch { return null }
  }

  function setToken(role, token, exp) {
    try {
      if (token) localStorage.setItem(tokenKey(role), JSON.stringify({ token, exp }))
      else localStorage.removeItem(tokenKey(role))
    } catch { /* storage unavailable: session lasts for this page only */ }
    memory[role] = token ? { token, exp } : null
  }
  const memory = {}

  async function api(path, { method = 'GET', body, form, role = 'student', raw = false } = {}) {
    const headers = {}
    const mem = memory[role]
    const token = getToken(role) || (mem && mem.exp > Date.now() ? mem.token : null)
    if (token) headers.Authorization = 'Bearer ' + token
    let payload
    if (form) payload = form
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
    let res
    try {
      res = await fetch(API + path, { method, headers, body: payload })
    } catch {
      throw Object.assign(new Error('Cannot reach the server. Check your internet connection and try again.'), { status: 0 })
    }
    if (raw && res.ok) return res
    let data = null
    try { data = await res.json() } catch { /* empty */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status}).`)
      err.status = res.status
      throw err
    }
    return data
  }

  // Tiny DOM builder: h('div.card#id', {attrs}, children...)
  function h(sel, attrs, ...kids) {
    const m = sel.match(/^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i)
    const el = document.createElement((m && m[1]) || 'div')
    if (m && m[2]) {
      for (const part of m[2].match(/[.#][\w-]+/g)) {
        if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1)
      }
    }
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (k === 'class') el.className = v
      else if (k === 'html') el.innerHTML = v
      else if (k in el && typeof v !== 'string') el[k] = v
      else el.setAttribute(k, v === true ? '' : v)
    }
    const add = c => {
      if (c === null || c === undefined || c === false) return
      if (Array.isArray(c)) c.forEach(add)
      else el.append(c instanceof Node ? c : document.createTextNode(String(c)))
    }
    kids.forEach(add)
    return el
  }

  const IST = { timeZone: 'Asia/Kolkata' }
  function fmtDateTime(iso) {
    if (!iso) return ''
    const d = new Date(iso)
    if (isNaN(d)) return iso
    return d.toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  function fmtDate(iso) {
    if (!iso) return ''
    const d = new Date(iso.length === 10 ? iso + 'T00:00:00+05:30' : iso)
    if (isNaN(d)) return iso
    return d.toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' })
  }

  let toastTimer
  function toast(msg, bad = false) {
    let el = document.getElementById('toast')
    if (!el) { el = h('div#toast'); document.body.append(el) }
    el.textContent = msg
    el.className = 'show' + (bad ? ' bad' : '')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { el.className = '' }, bad ? 6000 : 3200)
  }

  function csvDownload(filename, rows) {
    const esc = v => {
      let s = v === null || v === undefined ? '' : String(v)
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s   // stop Excel treating text as a formula
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
    }
    const text = '﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    const a = h('a', { href: url, download: filename })
    document.body.append(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  // Open an uploaded PDF. The server returns a short-lived link, which the browser opens as a
  // normal page with its own PDF viewer (no blob: URLs, so it also works on phones and on reload).
  async function openPdf(linkPath, role) {
    const win = window.open('about:blank', '_blank')
    try {
      const r = await api(linkPath, { role })
      const url = API + r.url
      if (win && !win.closed) win.location.replace(url)
      else window.location.assign(url)   // pop-up blocked: open in this tab (Back returns here)
    } catch (e) {
      if (win) win.close()
      toast(e.message, true)
    }
  }

  // Server clock offset, so that deadline locks do not depend on the device clock.
  let offset = 0
  function setServerTime(iso) { const t = Date.parse(iso || ''); if (Number.isFinite(t)) offset = t - Date.now() }
  function now() { return Date.now() + offset }

  // Schedule from clause 18 of the CP/MP Policy v2.0, with the portal dates from settings.
  function timeline(settings) {
    const s = settings || {}
    return [
      { when: 'Nov 2026, 2nd week', what: 'Course Coordinator appointed', end: '2026-11-14' },
      { when: 'Nov 2026, 3rd week', what: 'Meeting with students and faculty', end: '2026-11-21' },
      { when: 'Nov 2026, 4th week', what: 'Problem definitions invited from faculty', end: '2026-11-28' },
      { when: 'Dec 2026, 1st week', what: 'Problem definitions shared with students', end: '2026-12-05' },
      { when: fmtDateTime(s.cp_deadline), what: 'CP: upload offer letter or confirmation e-mail', end: s.cp_deadline, portal: true },
      { when: fmtDateTime(s.choices_deadline), what: 'All students: CPI and three supervisor choices', end: s.choices_deadline, portal: true },
      { when: s.allotment_target || 'Dec 2026', what: 'Supervisor allotment published (after HoD approval)', end: '2027-01-08', portal: true },
      { when: 'After the allotment', what: 'No change between CP and MP after this (clause 21)', end: '2027-01-08' },
      { when: 'Jan 2027, 1st week', what: 'Project starts; weekly progress reports begin (Annexure I)', end: '2027-01-08' },
      { when: 'Jan 2027, 3rd week', what: 'Design Brief approved (for CP, countersigned by the industry supervisor and design task confirmed with the company)', end: '2027-01-22' },
      { when: '30 days from start', what: 'Last date to change project, supervisor or industry, with HoD permission', end: '2027-02-05' },
      { when: 'Feb 2027, 2nd week', what: 'Design Review 1 (presentation)', end: '2027-02-12' },
      { when: 'Mar 2027', what: 'First design iteration evaluated; supervisor visits the industry (CP)', end: '2027-03-31' },
      { when: 'Apr 2027, 1st week', what: 'Design Review 2 (poster)', end: '2027-04-09' },
      { when: 'Apr 2027, 4th week', what: 'Draft report to the supervisor', end: '2027-04-30' },
      { when: 'May 2027, 2nd week', what: 'Final report, design portfolio and presentation submitted', end: '2027-05-14' },
      { when: 'May 2027, 3rd week', what: 'Final Presentation', end: '2027-05-21' },
    ]
  }

  function renderTimeline(settings) {
    const items = timeline(settings)
    const tNow = now()
    let currentMarked = false
    return h('ul.timeline', items.map(it => {
      const end = Date.parse(it.end && it.end.length === 10 ? it.end + 'T23:59:59+05:30' : it.end)
      let cls = ''
      if (Number.isFinite(end) && end < tNow) cls = 'done'
      else if (!currentMarked) { cls = 'now'; currentMarked = true }
      if (it.portal) cls += ' portal'
      return h('li', { class: cls.trim() }, h('span.when', it.when), h('span.what', it.what))
    }))
  }

  window.CPMP = { api, h, toast, fmtDate, fmtDateTime, csvDownload, openPdf, getToken, setToken, renderTimeline, setServerTime, now, API }
})()

/* Coordinator page */
(function () {
  const { api, h, toast, fmtDate, fmtDateTime, csvDownload, getToken, setToken, openPdf } = window.CPMP
  const app = document.getElementById('app')
  const who = document.getElementById('who')
  const A = (path, opts = {}) => api(path, { ...opts, role: 'admin' })

  let D = null       // admin data
  let tab = 'overview'
  try { tab = sessionStorage.getItem('cpmp_tab') || 'overview' } catch { /* ignore */ }

  const facMap = () => Object.fromEntries(D.faculty.map(f => [f.id, f]))
  const cpMap = () => Object.fromEntries(D.cp.map(c => [c.roll, c]))
  const allotMap = () => Object.fromEntries(D.allotment.map(a => [a.roll, a]))
  const effTrack = s => (s.track === 'CP' && (cpMap()[s.roll] || {}).status === 'verified') ? 'CP' : 'MP'

  async function start() {
    if (getToken('admin')) {
      try { await reload(); return } catch (e) {
        if (e.status === 401 || e.status === 403) setToken('admin', null)
        else { app.replaceChildren(h('div.card.login', h('h2', 'Could not load data'), h('p.sub', e.message), h('div.actions', h('button', { onclick: () => location.reload() }, 'Try again')))); return }
      }
    }
    showLogin()
  }

  async function reload() {
    D = await A('/api/admin/data')
    render()
  }

  function showLogin() {
    who.replaceChildren()
    const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true })
    app.replaceChildren(h('div.card.login',
      h('h2', 'Coordinator login'),
      h('form', {
        onsubmit: async ev => {
          ev.preventDefault()
          try {
            const r = await api('/api/login', { method: 'POST', body: { roll: 'admin', password: pw.value } })
            setToken('admin', r.token, r.exp)
            await reload()
          } catch (e) { toast(e.message, true) }
        },
      }, h('label', 'Password'), pw, h('div.actions', h('button', { type: 'submit' }, 'Log in')))))
    pw.focus()
  }

  const TABS = [
    ['overview', 'Overview'], ['cp', 'CP confirmations'], ['students', 'Students'],
    ['allot', 'Allotment'], ['faculty', 'Faculty'], ['settings', 'Settings'], ['log', 'Log'],
  ]

  function render() {
    who.replaceChildren(
      h('span', D.settings.published === '1' ? 'Allotment PUBLISHED' : 'Allotment not published'),
      h('button.ghost', { onclick: () => reload().then(() => toast('Refreshed.')) }, 'Refresh'),
      h('button.ghost', { onclick: () => { setToken('admin', null); showLogin() } }, 'Log out'))
    const nav = h('div.tabs', TABS.map(([id, label]) => h('button', {
      class: tab === id ? 'on' : '',
      onclick: () => { tab = id; try { sessionStorage.setItem('cpmp_tab', id) } catch { /* ignore */ } render() },
    }, label)))
    const body = { overview, cp: cpTab, students: studentsTab, allot: allotTab, faculty: facultyTab, settings: settingsTab, log: logTab }[tab]()
    app.replaceChildren(nav, body)
  }

  // Disable a button while its request runs (prevents double submission).
  function busy(fn) {
    return async ev => {
      const b = ev && ev.currentTarget
      if (b) b.disabled = true
      try { await fn(ev) } finally { if (b && b.isConnected) b.disabled = false }
    }
  }

  function stat(n, l) { return h('div.stat', h('div.n', n), h('div.l', l)) }

  // ── overview ──────────────────────────────────────────────────────────
  function overview() {
    const st = D.students.filter(s => !s.is_test)
    const testRolls = new Set(D.students.filter(s => s.is_test).map(s => s.roll))
    const cps = D.cp.filter(c => !testRolls.has(c.roll))
    const by = k => cps.filter(c => c.status === k).length
    const chosen = st.filter(s => s.choices_at)
    const eff = st.map(effTrack)
    const demand = Object.fromEntries(D.faculty.map(f => [f.id, [0, 0, 0]]))
    for (const s of chosen) [s.choice1, s.choice2, s.choice3].forEach((c, i) => { if (demand[c]) demand[c][i]++ })
    const activeF = D.faculty.filter(f => f.active).length
    const nCP = eff.filter(t => t === 'CP').length
    const nMP = eff.length - nCP

    return h('div',
      h('div.stats',
        stat(st.length, 'students on the list'),
        stat(st.filter(s => s.has_password).length, 'have logged in'),
        stat(chosen.length, 'submitted choices'),
        stat(st.length - chosen.length, 'not yet submitted'),
        stat(cps.length, 'CP confirmations uploaded'),
        stat(by('submitted'), 'CP awaiting verification'),
        stat(by('verified'), 'CP verified'),
        stat(by('returned'), 'CP returned'),
        stat(`${nCP} / ${nMP}`, 'CP / MP (verified CP only)'),
        stat(activeF, 'active faculty')),
      h('div.card', { style: 'margin-top:18px' },
        h('h2', 'Seats per faculty member'),
        h('p.sub', activeF ? `CP: ${Math.floor(nCP / activeF)} each, ${nCP % activeF} faculty get one more. MP: ${Math.floor(nMP / activeF)} each, ${nMP % activeF} faculty get one more. (Based on current entries.)` : 'No active faculty.'),
        h('h3', 'Demand by faculty (number of students choosing)'),
        h('div.tablewrap', h('table',
          h('thead', h('tr', h('th', 'Faculty'), h('th.num', '1st'), h('th.num', '2nd'), h('th.num', '3rd'), h('th.num', 'Any'))),
          h('tbody', D.faculty.filter(f => f.active)
            .map(f => [f, demand[f.id]])
            .sort((a, b) => (b[1][0] - a[1][0]) || (b[1][0] + b[1][1] + b[1][2]) - (a[1][0] + a[1][1] + a[1][2]))
            .map(([f, d]) => h('tr', h('td', f.name), h('td.num', d[0]), h('td.num', d[1]), h('td.num', d[2]), h('td.num', d[0] + d[1] + d[2]))))))),
      h('div.card',
        h('h2', 'Deadlines'),
        h('dl.kv',
          h('dt', 'CP confirmation'), h('dd', fmtDateTime(D.settings.cp_deadline)),
          h('dt', 'CPI and choices'), h('dd', fmtDateTime(D.settings.choices_deadline)),
          h('dt', 'Allotment target'), h('dd', D.settings.allotment_target || '')),
        h('div.actions', h('button.ghost', { onclick: exportAll }, 'Download all data (CSV)'))))
  }

  function exportAll() {
    const F = facMap(); const C = cpMap(); const AL = allotMap()
    const rows = [['Roll no.', 'Name', 'Division', 'E-mail', 'Mobile', 'Declared type', 'Allotted as', 'CPI (student)', 'CPI (official)',
      'Choice 1', 'Choice 2', 'Choice 3', 'Choices saved', 'CP status', 'NOC issued', 'Company', 'Location', 'Project area', 'Design task',
      'Industry supervisor', 'Designation', 'Ind. sup. e-mail', 'Ind. sup. phone', 'Start', 'End', 'Stipend', 'Document', 'Document date',
      'CP remark', 'Supervisor', 'Allotment basis', 'Merit rank', 'Project title']]
    for (const s of D.students.filter(x => !x.is_test)) {
      const c = C[s.roll] || {}; const a = AL[s.roll] || {}
      rows.push([s.roll, s.name, s.division, s.email, s.phone, s.track, a.track || effTrack(s), s.cpi, s.cpi_official,
        (F[s.choice1] || {}).name, (F[s.choice2] || {}).name, (F[s.choice3] || {}).name, s.choices_at ? fmtDateTime(s.choices_at) : '',
        c.status, c.noc_issued ? 'Yes' : '', c.company, c.location, c.project_area, c.design_task, c.ind_sup_name, c.ind_sup_desig,
        c.ind_sup_email, c.ind_sup_phone, c.start_date, c.end_date, c.stipend, c.evidence_type, c.confirmed_on, c.remark,
        (F[a.faculty_id] || {}).name, a.basis, a.rank, a.project])
    }
    csvDownload(`CP_MP_all_data_${new Date().toISOString().slice(0, 10)}.csv`, rows)
  }

  // ── CP confirmations ─────────────────────────────────────────────────
  const pdfLink = (roll, label) => h('a', { href: '#', onclick: e => { e.preventDefault(); openPdf('/api/admin/cp/link?roll=' + encodeURIComponent(roll), 'admin') } }, label)

  // All uploaded PDFs in one .zip (stored, not compressed: PDFs are already compressed).
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 }
  function zip(files) {
    const enc = new TextEncoder(); const parts = []; const central = []; let off = 0
    for (const f of files) {
      const name = enc.encode(f.name); const crc = crc32(f.data); const n = f.data.length
      const loc = new DataView(new ArrayBuffer(30))
      loc.setUint32(0, 0x04034b50, true); loc.setUint16(4, 20, true); loc.setUint16(6, 0x0800, true)
      loc.setUint32(14, crc, true); loc.setUint32(18, n, true); loc.setUint32(22, n, true); loc.setUint16(26, name.length, true)
      const cen = new DataView(new ArrayBuffer(46))
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true)
      cen.setUint32(16, crc, true); cen.setUint32(20, n, true); cen.setUint32(24, n, true); cen.setUint16(28, name.length, true); cen.setUint32(42, off, true)
      parts.push(loc, name, f.data); central.push(cen, name); off += 30 + name.length + n
    }
    const size = central.reduce((s, x) => s + x.byteLength, 0)
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true)
    end.setUint32(12, size, true); end.setUint32(16, off, true)
    return new Blob([...parts, ...central, end], { type: 'application/zip' })
  }
  async function downloadAllPdfs(btn) {
    const S = Object.fromEntries(D.students.map(s => [s.roll, s]))
    const list = D.cp.filter(c => c.has_file && !(S[c.roll] || {}).is_test)
    const files = []; const failed = []
    for (const [i, c] of list.entries()) {
      btn.textContent = `Downloading ${i + 1} of ${list.length}...`
      try {
        const res = await api('/api/admin/cp/file?roll=' + encodeURIComponent(c.roll), { role: 'admin', raw: true })
        const who = ((S[c.roll] || {}).name || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')
        const orig = (c.file_name || 'confirmation.pdf').replace(/\.pdf$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_')
        files.push({ name: `${c.status}/${c.roll}_${who}_${orig}.pdf`, data: new Uint8Array(await res.arrayBuffer()) })
      } catch { failed.push(c.roll) }
    }
    const url = URL.createObjectURL(zip(files))
    const a = h('a', { href: url, download: `CP_confirmations_${new Date().toISOString().slice(0, 10)}.zip` })
    document.body.append(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
    btn.textContent = 'Download all PDFs (.zip)'
    if (failed.length) toast('Could not download: ' + failed.join(', '), true)
    else toast(`${files.length} PDFs saved in one .zip (folders by status).`)
  }

  let cpFilter = 'all'
  // Coordinator adds a CP confirmation received outside the portal (stored as verified; type becomes CP).
  function addCpCard() {
    const f = {}
    const inp = (k, label, attrs = {}) => { f[k] = h('input', attrs); return h('label', label, f[k]) }
    f.evidence_type = h('select', ['Confirmation e-mail', 'Offer letter', 'Other letter'].map(v => h('option', { value: v }, v)))
    f.file = h('input', { type: 'file', accept: 'application/pdf' })
    const save = async () => {
      const roll = f.roll.value.trim().toUpperCase()
      const s = D.students.find(x => x.roll === roll)
      if (!s) { toast('Roll number not found.', true); return }
      if (!f.company.value.trim()) { toast('Company is required.', true); return }
      if (!f.file.files[0] && !D.cp.some(c => c.roll === roll)) { toast('Attach the PDF.', true); return }
      if (!confirm(`Add a verified CP confirmation for ${roll} ${s.name} (${f.company.value.trim()})? The student becomes CP.`)) return
      const fd = new FormData()
      for (const [k, el] of Object.entries(f)) if (k !== 'file') fd.append(k, el.value.trim())
      if (f.file.files[0]) fd.append('file', f.file.files[0])
      try { await A('/api/admin/cp/add', { method: 'POST', form: fd }); toast(`${roll}: CP added and verified. Run the allotment again.`); await reload() } catch (e) { toast(e.message, true) }
    }
    return h('details.card', h('summary', h('b', 'Add a CP confirmation received by e-mail')),
      h('p.sub', 'For a student who sent the offer letter or confirmation to you. It is saved as verified and the student is allotted as CP on the next run.'),
      h('div.grid2', inp('roll', 'Roll no.', { placeholder: '23BME000' }), inp('company', 'Company'), inp('location', 'Location'),
        inp('ind_sup_name', 'Industry contact'), inp('ind_sup_email', 'Contact e-mail'), inp('ind_sup_phone', 'Contact phone'),
        inp('start_date', 'Start', { type: 'date' }), inp('end_date', 'End', { type: 'date' }), inp('confirmed_on', 'Document date', { type: 'date' }),
        h('label', 'Document type', f.evidence_type), inp('project_area', 'Department / project area'), inp('remark', 'Remark', { placeholder: 'Added by coordinator' }),
        h('label', 'PDF', f.file)),
      h('div.actions', h('button', { onclick: busy(save) }, 'Add and verify')))
  }

  function cpTab() {
    const S = Object.fromEntries(D.students.map(s => [s.roll, s]))
    const order = { submitted: 0, returned: 1, verified: 2 }
    const list = D.cp.filter(c => cpFilter === 'all' || c.status === cpFilter)
      .sort((a, b) => (order[a.status] - order[b.status]) || (a.submitted_at < b.submitted_at ? -1 : 1))
    const zipBtn = h('button.ghost', { onclick: busy(ev => downloadAllPdfs(ev.currentTarget)) }, 'Download all PDFs (.zip)')
    const sel = h('select', { style: 'max-width:240px', onchange: e => { cpFilter = e.target.value; render() } },
      [['submitted', 'Awaiting verification'], ['verified', 'Verified'], ['returned', 'Returned'], ['all', 'All']]
        .map(([v, l]) => h('option', { value: v, selected: cpFilter === v }, `${l} (${v === 'all' ? D.cp.length : D.cp.filter(c => c.status === v).length})`)))
    return h('div',
      addCpCard(),
      h('div.toolbar', sel, zipBtn, h('span.small.muted', 'Awaiting first, then returned, then verified. Check the PDF, the company details and the design task, then verify or return with a remark.')),
      list.length ? list.map(c => cpItem(c, S[c.roll] || {})) : h('p.muted', 'Nothing here.'))
  }

  function cpItem(c, s) {
    const remark = h('input', { value: c.remark || '', placeholder: 'Remark to the student (shown to them)' })
    const noc = h('input', { type: 'checkbox', checked: !!c.noc_issued })
    const act = async status => {
      try {
        await A('/api/admin/cp/review', { method: 'POST', body: { roll: c.roll, status, remark: remark.value, noc_issued: noc.checked } })
        toast(`${c.roll}: ${status}.`)
        await reload()
      } catch (e) { toast(e.message, true) }
    }
    const badge = { submitted: h('span.badge.info', 'Awaiting'), verified: h('span.badge.ok', 'Verified'), returned: h('span.badge.bad', 'Returned') }[c.status]
    return h('div.card',
      h('h2', `${c.roll} · ${s.name || ''} `, badge),
      h('p.sub', `${c.company}, ${c.location} · submitted ${fmtDateTime(c.submitted_at)}${c.reviewed_at ? ' · reviewed ' + fmtDateTime(c.reviewed_at) : ''}`),
      h('dl.kv',
        h('dt', 'Project area'), h('dd', c.project_area || ''),
        h('dt', 'Design task'), h('dd', c.design_task || h('span.badge.warn', 'not given yet')),
        h('dt', 'Industry supervisor'), h('dd', [c.ind_sup_name, c.ind_sup_desig].filter(Boolean).join(', ')),
        h('dt', 'Contact'), h('dd', [c.ind_sup_email, c.ind_sup_phone].filter(Boolean).join(' · ')),
        h('dt', 'Period'), h('dd', `${fmtDate(c.start_date)}${c.end_date ? ' to ' + fmtDate(c.end_date) : ''}${c.stipend ? ' · stipend ' + c.stipend : ''}`),
        h('dt', 'Document'), h('dd', `${c.evidence_type || ''} dated ${fmtDate(c.confirmed_on)} · `,
          pdfLink(c.roll, 'Open PDF: ' + (c.file_name || 'confirmation.pdf'))),
        h('dt', 'Student'), h('dd', `${s.email || ''}${s.phone ? ' · ' + s.phone : ''} · CPI ${s.cpi ?? '-'}`)),
      h('label', 'Remark'), remark,
      h('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:400' }, noc, 'NOC issued (clause 6(iv); design task confirmed with the company under 6(xvii))'),
      h('div.actions',
        h('button', { onclick: busy(() => act('verified')) }, 'Verify'),
        h('button.danger', { onclick: busy(() => act('returned')) }, 'Return for correction'),
        c.status !== 'submitted' ? h('button.ghost', { onclick: busy(() => act('submitted')) }, 'Back to awaiting') : null))
  }

  // ── students ─────────────────────────────────────────────────────────
  let q = ''
  function studentsTab() {
    const F = facMap(); const C = cpMap(); const AL = allotMap()
    const search = h('input', { type: 'search', placeholder: 'Search roll no. or name', value: q })
    const tbody = h('tbody')
    const draw = () => {
      const needle = search.value.trim().toLowerCase()
      q = search.value
      tbody.replaceChildren(...D.students
        .filter(s => !needle || s.roll.toLowerCase().includes(needle) || s.name.toLowerCase().includes(needle))
        .map(s => {
          const c = C[s.roll]
          const cpiIn = h('input.cpi', { type: 'number', step: '0.01', min: 0, max: 10, value: s.cpi_official ?? '', title: 'Official CPI (used for merit if filled)' })
          cpiIn.addEventListener('change', async () => {
            try {
              await A('/api/admin/cpi', { method: 'POST', body: { rows: [{ roll: s.roll, cpi: cpiIn.value === '' ? null : cpiIn.value }] } })
              toast(`Official CPI saved for ${s.roll}.`)
              await reload()
            } catch (e) { toast(e.message, true); cpiIn.value = s.cpi_official ?? '' }
          })
          const mismatch = s.cpi_official !== null && s.cpi !== null && Math.abs(s.cpi_official - s.cpi) > 0.005
          return h('tr',
            h('td', s.roll, s.is_test ? h('span.badge.warn', ' test') : null), h('td', s.name), h('td', s.division || ''),
            h('td', s.has_password ? h('span.badge.ok', 'yes') : h('span.badge', 'no')),
            h('td', s.track || ''),
            h('td', c ? h('span', { class: 'badge ' + ({ verified: 'ok', returned: 'bad', submitted: 'info' }[c.status]) }, c.status) : '',
              c && c.has_file ? [' ', pdfLink(s.roll, 'PDF')] : null),
            h('td.num', s.cpi ?? '', mismatch ? h('span.badge.bad', { title: 'differs from official' }, '!') : null),
            h('td', cpiIn),
            h('td.small', [s.choice1, s.choice2, s.choice3].map(x => (F[x] || {}).name).filter(Boolean).join(' | ')),
            h('td.small', AL[s.roll] ? (F[AL[s.roll].faculty_id] || {}).name : ''),
            h('td',
              h('button.small.ghost', {
                disabled: !s.has_password,
                onclick: async () => {
                  if (!confirm(`Clear the password of ${s.roll} ${s.name}? The student will set a new one at the next login.`)) return
                  try { await A('/api/admin/reset-password', { method: 'POST', body: { roll: s.roll } }); toast('Password cleared.'); await reload() } catch (e) { toast(e.message, true) }
                },
              }, 'Reset password')))
        }))
    }
    search.addEventListener('input', draw)
    draw()

    const bulkCpi = h('textarea', { placeholder: '23BME002, 8.45\n23BME003, 7.90' })
    const bulkStudents = h('textarea', { placeholder: '23BME150, Student Name, Div-1' })
    return h('div',
      h('div.toolbar', search, h('span.small.muted', `${D.students.length} students. "Official CPI" overrides the student's own entry for the merit order.`)),
      h('div.tablewrap', h('table',
        h('thead', h('tr', ['Roll no.', 'Name', 'Div', 'Login', 'Type', 'CP', 'CPI (own)', 'CPI (official)', 'Choices', 'Allotted', ''].map(t => h('th', t)))),
        tbody)),
      h('div.grid', { style: 'margin-top:18px;grid-template-columns:repeat(auto-fit,minmax(300px,1fr))' },
        h('div.card',
          h('h2', 'Paste official CPI'),
          h('p.sub', 'One student per line: roll number, CPI. From the ERP or exam section export.'),
          bulkCpi,
          h('div.actions', h('button', {
            onclick: async () => {
              const rows = bulkCpi.value.split(/\n/).map(l => l.split(/[,\t;]/).map(x => x.trim())).filter(r => r[0]).map(([roll, cpi]) => ({ roll, cpi }))
              const clean = rows.filter(r => /^\d/.test(r.roll) && r.cpi !== undefined && r.cpi !== '')
              try {
                const r = await A('/api/admin/cpi', { method: 'POST', body: { rows: clean } })
                toast(`${r.count} CPI values saved.`)
                if (r.unmatched && r.unmatched.length) alert('These roll numbers were not found and were NOT saved:\n' + r.unmatched.join('\n'))
                await reload()
              } catch (e) { toast(e.message, true) }
            },
          }, 'Save CPI values'))),
        h('div.card',
          h('h2', 'Add or update students'),
          h('p.sub', 'One per line: roll number, name, division. Existing roll numbers are updated.'),
          bulkStudents,
          h('div.actions', h('button', {
            onclick: async () => {
              const students = bulkStudents.value.split(/\n/).map(l => l.split(/[,\t;]/).map(x => x.trim())).filter(r => r[0]).map(([roll, name, division]) => ({ roll, name, division }))
              try { const r = await A('/api/admin/students', { method: 'POST', body: { students } }); toast(`${r.count} students saved.`); await reload() } catch (e) { toast(e.message, true) }
            },
          }, 'Save students'),
          h('button.danger', {
            onclick: async () => {
              const roll = prompt('Roll number to REMOVE from the portal (deletes their entries and CP file):')
              if (!roll) return
              try { await A('/api/admin/students/delete', { method: 'POST', body: { roll } }); toast('Removed.'); await reload() } catch (e) { toast(e.message, true) }
            },
          }, 'Remove a student')))))
  }

  // ── allotment ────────────────────────────────────────────────────────
  function allotTab() {
    const F = facMap(); const AL = allotMap()
    const S = Object.fromEntries(D.students.map(s => [s.roll, s]))
    const published = D.settings.published === '1'
    const testRolls = new Set(D.students.filter(s => s.is_test).map(s => s.roll))
    const pending = D.cp.filter(c => c.status === 'submitted' && !testRolls.has(c.roll)).length
    const notChosen = D.students.filter(s => !s.choices_at && !s.is_test).length
    const active = D.faculty.filter(f => f.active)
    // groups: an in-house project (1-2 students, same supervisor + title) is one group; every other student is one
    const groupSets = Object.fromEntries(D.faculty.map(f => [f.id, new Set()]))
    for (const a of D.allotment) if (groupSets[a.faculty_id]) groupSets[a.faculty_id].add(a.project ? 'p:' + a.project.trim().toLowerCase() : 'r:' + a.roll)
    const nGroups = id => groupSets[id] ? groupSets[id].size : 0
    const unplaced = D.students.filter(s => !s.is_test && !AL[s.roll])
    const totalGroups = active.reduce((a, f) => a + nGroups(f.id), 0)
    const target = active.length ? Math.max(1, Math.ceil((totalGroups + Math.ceil(unplaced.length / 2)) / active.length)) : 0

    const run = async () => {
      if (D.allotment.length && !confirm('Run the allotment again? Allotments you set by hand are kept; all others are recomputed.')) return
      try {
        const r = await A('/api/admin/allot/run', { method: 'POST', body: { keepFixed: true } })
        toast(`Allotted ${r.count} students; target ${r.summary.target} groups per faculty member.`)
        if (r.warnings.length) alert(r.warnings.join('\n'))
        await reload()
      } catch (e) { toast(e.message, true) }
    }
    const publish = async val => {
      if (val && !confirm('Publish the allotment? Students will see their supervisor and the full list, and choices close.')) return
      try { await A('/api/admin/allot/publish', { method: 'POST', body: { published: val } }); toast(val ? 'Published.' : 'Unpublished.'); await reload() } catch (e) { toast(e.message, true) }
    }

    const counts = Object.fromEntries(D.faculty.map(f => [f.id, { CP: [], MP: [] }]))
    for (const a of D.allotment) if (counts[a.faculty_id]) counts[a.faculty_id][a.track].push(a.roll)
    const C0 = cpMap()
    const stu = r => `${r} ${(S[r] || {}).name || ''}`
    // per faculty: in-house groups (same title = one group) and CP students
    const groupsOf = id => {
      const mp = new Map()
      for (const a of D.allotment.filter(x => x.faculty_id === id && x.track === 'MP')) {
        const k = a.project ? 'p:' + a.project.trim().toLowerCase() : 'r:' + a.roll
        if (!mp.has(k)) mp.set(k, { project: a.project, rolls: [] })
        mp.get(k).rolls.push(a.roll)
      }
      return { mp: [...mp.values()], cp: counts[id].CP }
    }

    const facTable = h('div.tablewrap', { style: 'max-height:none' }, h('table',
      h('thead', h('tr', h('th', 'Faculty'), h('th.num', 'In-house groups'), h('th.num', 'CP'), h('th.num', 'Total groups'), h('th.num', 'Room'), h('th', 'Groups'))),
      h('tbody', D.faculty.filter(f => f.active || counts[f.id].CP.length + counts[f.id].MP.length).map(f => {
        const g = groupsOf(f.id)
        const room = f.active ? Math.max(0, target - nGroups(f.id)) : 0
        return h('tr', h('td', f.name), h('td.num', g.mp.length || ''), h('td.num', g.cp.length || ''), h('td.num', h('b', nGroups(f.id))),
          h('td.num', room ? h('span.badge.info', room) : ''),
          h('td.small',
            g.mp.map(x => h('div', h('b', 'MP: '), x.project ? x.project + ' — ' : '(no title) — ', x.rolls.map(stu).join(', '))),
            g.cp.map(r => h('div', h('b', 'CP: '), stu(r), (C0[r] || {}).company ? ` (${C0[r].company})` : ''))))
      }))))

    const facOptions = sel => [
      ...(sel && !active.some(f => f.id === sel) ? [h('option', { value: sel, disabled: true, selected: true }, `${(F[sel] || {}).name || '-'} (inactive)`)] : []),
      ...(sel ? [] : [h('option', { value: '', disabled: true, selected: true }, '— not allotted —')]),
      ...active.map(f => h('option', { value: f.id, selected: sel === f.id }, f.name))]
    const setAllot = async (roll, body, msg) => {
      try { await A('/api/admin/allot/set', { method: 'POST', body: { roll, ...body } }); toast(msg); await reload() } catch (e) { toast(e.message, true) }
    }
    const studentRow = (s, a) => {
      const track = a ? a.track : 'MP'
      const sel = h('select', { disabled: published }, facOptions(a && a.faculty_id))
      const proj = track === 'MP' ? h('input', { value: (a && a.project) || '', placeholder: 'Project title', disabled: published, style: 'min-width:16em' }) : null
      sel.addEventListener('change', () => setAllot(s.roll, proj ? { faculty_id: sel.value, project: proj.value } : { faculty_id: sel.value }, `${s.roll} set by hand.`))
      if (proj) proj.addEventListener('change', () => {
        if (!sel.value) { toast('Choose the supervisor first.', true); return }
        setAllot(s.roll, { faculty_id: sel.value, project: proj.value }, `${s.roll}: project saved.`)
      })
      const ch = [s.choice1, s.choice2, s.choice3].map(x => (F[x] || {}).name || '-')
      return h(a ? 'tr' : 'tr.warnrow', { style: a ? null : 'background:#fff7e0' },
        h('td', track), h('td.num', (a && a.rank) ?? ''), h('td', s.roll), h('td', s.name || ''),
        h('td.num', s.cpi_official ?? s.cpi ?? ''), h('td.small', ch.join(' | ')), h('td', sel), h('td.small', proj || (a && a.project) || ''),
        h('td.small', a ? a.basis : 'Not allotted', a && a.fixed && track === 'CP' ? ' ' : null, a && a.fixed && track === 'CP' ? h('button.small.ghost', {
          disabled: published,
          onclick: () => setAllot(s.roll, { faculty_id: '' }, 'Released; it will be recomputed on the next run.'),
        }, 'release') : null))
    }
    const fsort = id => (F[id] || {}).sort ?? 999
    const mpRows = D.allotment.filter(a => a.track === 'MP')
      .sort((a, b) => fsort(a.faculty_id) - fsort(b.faculty_id) || (a.project || '~').localeCompare(b.project || '~') || a.roll.localeCompare(b.roll))
    const cpRows = D.allotment.filter(a => a.track === 'CP').sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || a.roll.localeCompare(b.roll))
    const studentTable = list => h('div.tablewrap', { style: 'max-height:none' }, h('table',
      h('thead', h('tr', ['Type', 'Rank', 'Roll no.', 'Name', 'CPI', 'Choices', 'Supervisor', 'Project', 'Basis'].map(t => h('th', t)))),
      h('tbody', list)))

    // Same layout as the faculty-wise table: one line per group; faculty totals on the first line of each faculty.
    const exportFacultyWise = () => {
      const C = cpMap()
      const rows = [[`Faculty-wise allotment, target ${target} groups per faculty member`], [],
        ['Sr. no.', 'Faculty', 'In-house groups', 'CP', 'Total groups', 'Room', 'Group', 'Type', 'Project title / Company', 'Student 1', 'Student 2', 'Basis']]
      let sr = 0
      for (const f of D.faculty.filter(x => x.active || counts[x.id].CP.length + counts[x.id].MP.length)) {
        const g = groupsOf(f.id)
        const room = f.active ? Math.max(0, target - nGroups(f.id)) : 0
        const lines = [
          ...g.mp.map(x => ['MP', x.project || '(no title)', x.rolls, (AL[x.rolls[0]] || {}).basis]),
          ...g.cp.map(r => ['CP', (C[r] || {}).company || '', [r], (AL[r] || {}).basis]),
        ]
        const head = [++sr, f.name, g.mp.length, g.cp.length, nGroups(f.id), room || '']
        if (!lines.length) rows.push([...head, '', '', '', '', '', ''])
        lines.forEach(([type, title, rolls, basis], k) =>
          rows.push([...(k === 0 ? head : ['', '', '', '', '', '']), k + 1, type, title, stu(rolls[0]), rolls[1] ? stu(rolls[1]) : '', basis]))
      }
      const all = D.faculty.filter(x => x.active)
      rows.push(['', 'Total', all.reduce((a, f) => a + groupsOf(f.id).mp.length, 0), all.reduce((a, f) => a + counts[f.id].CP.length, 0),
        all.reduce((a, f) => a + nGroups(f.id), 0), all.reduce((a, f) => a + Math.max(0, target - nGroups(f.id)), 0)])
      if (unplaced.length) {
        rows.push([], [`MP students without a project (${unplaced.length})`], ['Sr. no.', 'Roll no.', 'Name', 'Choice 1', 'Choice 2', 'Choice 3'])
        unplaced.forEach((s, k) => rows.push([k + 1, s.roll, s.name, ...[s.choice1, s.choice2, s.choice3].map(x => (F[x] || {}).name || '')]))
      }
      csvDownload(`Faculty_wise_allotment_${new Date().toISOString().slice(0, 10)}.csv`, rows)
    }

    return h('div',
      pending ? h('div.note.warn', `${pending} CP confirmation(s) are still awaiting verification. Unverified CP students are allotted as MP.`) : null,
      notChosen ? h('div.note.warn', `${notChosen} student(s) have not submitted choices. CP students without choices are placed last, with the faculty who have the fewest groups.`) : null,
      D.allotment.length && unplaced.length ? h('div.note.warn', `${unplaced.length} MP student(s) have no in-house project yet and are not allotted (publishing needs everyone placed): `,
        'they are listed below the faculty-wise table.') : null,
      h('div.card',
        h('h2', 'Allotment ', published ? h('span.badge.ok', 'Published') : D.allotment.length ? h('span.badge.info', 'Draft') : h('span.badge', 'Not run')),
        h('p.sub', 'Every faculty member gets the same number of project groups. An in-house MP project (one or two students) is one group; each CP student is one group. In-house projects are fixed first; CP students are then taken in merit order (official CPI if entered, else the student\'s entry; ties by earlier submission, then roll number) and given the first choice that is below the target number of groups. A CP student whose three choices are full goes to the faculty member with the fewest groups. MP students without an in-house project are not placed by the run.'),
        h('div.actions',
          h('button', { onclick: busy(run), disabled: published }, D.allotment.length ? 'Run again' : 'Run allotment'),
          published ? h('button.danger', { onclick: () => publish(false) }, 'Unpublish') : h('button', { onclick: () => publish(true), disabled: !D.allotment.length }, 'Publish to students'),
          h('button.ghost', { onclick: exportFacultyWise, disabled: !D.allotment.length }, 'Download faculty-wise list (CSV)'))),
      D.allotment.length ? h('div',
        h('div.card', h('h2', `Faculty-wise (target ${target} groups each)`),
          h('p.sub', 'An in-house MP project (one or two students) is one group; each CP student is one group. Room = groups still open up to the target.'), facTable),
        unplaced.length ? h('div.card', h('h2', `MP students without a project (${unplaced.length})`),
          h('p.sub', 'Choose a supervisor with room and type the project title. Two students with the same supervisor and the same title form one group.'),
          studentTable(unplaced.map(s => studentRow(s, null)))) : null,
        h('div.card', h('h2', `In-house MP groups (${mpRows.length} students)`),
          h('p.sub', 'Kept when the allotment is run again. Changing the supervisor clears the title unless you type it again.'),
          studentTable(mpRows.map(a => studentRow(S[a.roll] || { roll: a.roll }, a)))),
        h('div.card', h('h2', `CP students (${cpRows.length}), in merit order`),
          h('p.sub', 'Changing a supervisor here marks the allotment as set by hand; it is kept when the allotment is run again.'),
          studentTable(cpRows.map(a => studentRow(S[a.roll] || { roll: a.roll }, a))))) : null)
  }

  // ── faculty ──────────────────────────────────────────────────────────
  function facultyTab() {
    const save = async f => {
      try { await A('/api/admin/faculty', { method: 'POST', body: f }); toast('Saved.'); await reload(); return true } catch (e) { toast(e.message, true); return false }
    }
    const id = h('input', { placeholder: 'e-mail id before @, e.g. firstname.lastname' })
    const name = h('input', { placeholder: 'Dr. Full Name' })
    const email = h('input', { placeholder: 'name@sot.pdpu.ac.in' })
    return h('div',
      h('div.card',
        h('h2', 'Faculty available as supervisors'),
        h('p.sub', 'Untick a faculty member to remove them from the choice list and from the allotment (e.g. on leave). Students who already chose them keep their other choices.'),
        h('div.tablewrap', h('table',
          h('thead', h('tr', h('th', 'Active'), h('th', 'Name'), h('th', 'E-mail'))),
          h('tbody', D.faculty.map(f => h('tr',
            h('td', h('input', { type: 'checkbox', checked: !!f.active, onchange: e => save({ ...f, active: e.target.checked }).then(ok => { if (!ok) e.target.checked = !!f.active }) })),
            h('td', f.name), h('td', f.email || ''))))))),
      h('div.card',
        h('h2', 'Add a faculty member'),
        h('div.row', h('div', h('label', 'Id'), id), h('div', h('label', 'Name'), name), h('div', h('label', 'E-mail'), email)),
        h('div.actions', h('button', {
          onclick: () => {
            const ex = D.faculty.find(f => f.id === id.value.trim().toLowerCase())
            if (ex && !confirm(`Id "${ex.id}" already belongs to ${ex.name}. Overwrite?`)) return
            save({ id: id.value, name: name.value, email: email.value, active: true, sort: ex ? ex.sort : D.faculty.length })
          },
        }, 'Add'))))
  }

  // ── settings ─────────────────────────────────────────────────────────
  function toLocalInput(iso) {
    const d = new Date(iso)
    if (isNaN(d)) return ''
    const ist = new Date(d.getTime() + 5.5 * 3600 * 1000)
    return ist.toISOString().slice(0, 16)
  }

  function settingsTab() {
    const cpd = h('input', { type: 'datetime-local', value: toLocalInput(D.settings.cp_deadline) })
    const chd = h('input', { type: 'datetime-local', value: toLocalInput(D.settings.choices_deadline) })
    const tgt = h('input', { value: D.settings.allotment_target || '' })
    const notice = h('textarea', { placeholder: 'Shown at the top of every student page. Leave empty for none.' })
    notice.value = D.settings.notice || ''
    return h('div.card', { style: 'max-width:640px' },
      h('h2', 'Dates and notice'),
      h('p.sub', 'Times are Indian Standard Time.'),
      h('label', 'Last date for CP confirmation'), cpd,
      h('label', 'Last date for CPI and choices'), chd,
      h('label', 'Allotment to be published by (text shown in the timeline)'), tgt,
      h('label', 'Notice to students'), notice,
      h('div.actions', h('button', {
        onclick: async () => {
          try {
            await A('/api/admin/settings', {
              method: 'POST',
              body: { cp_deadline: cpd.value + ':59+05:30', choices_deadline: chd.value + ':59+05:30', allotment_target: tgt.value, notice: notice.value },
            })
            toast('Settings saved.'); await reload()
          } catch (e) { toast(e.message, true) }
        },
      }, 'Save')))
  }

  // ── log ──────────────────────────────────────────────────────────────
  function logTab() {
    const box = h('div', h('p.muted', 'Loading...'))
    A('/api/admin/audit').then(({ rows }) => {
      box.replaceChildren(h('div.tablewrap', h('table',
        h('thead', h('tr', h('th', 'Time'), h('th', 'Who'), h('th', 'Action'), h('th', 'Detail'))),
        h('tbody', rows.map(r => h('tr', h('td.small', fmtDateTime(r.at)), h('td', r.actor), h('td', r.action), h('td.small', r.detail || '')))))))
    }).catch(e => box.replaceChildren(h('p', e.message)))
    return box
  }

  start()
})()

/* Student page */
(function () {
  const { api, h, toast, fmtDateTime, getToken, setToken, renderTimeline, openPdf, setServerTime, now } = window.CPMP
  const app = document.getElementById('app')
  const who = document.getElementById('who')
  let pub = null   // { settings, faculty, now }
  let state = null // { student, cp, allotment }

  const past = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) && now() > t }
  let draft = null // unsaved Step 2 entries, kept when the page is redrawn
  const facName = id => (pub.faculty.find(f => f.id === id) || {}).name || id || ''

  async function start() {
    // Load the public data and (if logged in) the student's own data in parallel.
    const mine = getToken('student') ? api('/api/me').catch(e => e) : null
    try {
      pub = await api('/api/public')
      setServerTime(pub.now)
    } catch (e) {
      app.replaceChildren(h('div.card.login', h('h2', 'Portal unavailable'), h('p.sub', e.message),
        h('div.actions', h('button', { onclick: () => location.reload() }, 'Try again'))))
      return
    }
    if (mine) {
      const r = await mine
      if (!(r instanceof Error)) { state = r; renderDashboard(); return }
      if (r.status === 401 || r.status === 403) setToken('student', null)
      else {
        app.replaceChildren(h('div.card.login', h('h2', 'Could not load your data'), h('p.sub', r.message),
          h('div.actions', h('button', { onclick: () => location.reload() }, 'Try again'))))
        return
      }
    }
    showLogin()
  }

  async function loadMe() {
    state = await api('/api/me')
    renderDashboard()
  }

  function logout() {
    setToken('student', null)
    state = null; chosenTrack = null; draft = null
    who.replaceChildren()
    showLogin()
  }

  // ── login ─────────────────────────────────────────────────────────────
  function showLogin(msg) {
    who.replaceChildren()
    const roll = h('input', { id: 'roll', autocomplete: 'username', placeholder: 'e.g. 23BME045', required: true })
    const pw = h('input', { id: 'pw', type: 'password', autocomplete: 'current-password' })
    const btn = h('button', { type: 'submit' }, 'Log in')
    const form = h('form', {
      onsubmit: async ev => {
        ev.preventDefault()
        btn.disabled = true
        try {
          const r = await api('/api/login', { method: 'POST', body: { roll: roll.value, password: pw.value } })
          if (r.setup) showSetup(r)
          else { setToken('student', r.token, r.exp); if (r.me) { state = r.me; renderDashboard() } else await loadMe() }
        } catch (e) { toast(e.message, true) } finally { btn.disabled = false }
      },
    },
    h('label', { for: 'roll' }, 'Roll number'), roll,
    h('label', { for: 'pw' }, 'Password ', h('span.opt', '(leave empty on your first visit)')), pw,
    h('div.actions', btn))
    app.replaceChildren(
      h('div.card.login',
        h('h2', 'Student login'),
        h('p.sub', 'Semester VII B.Tech. Mechanical Engineering students. On your first visit, enter your roll number and you will be asked to set a password.'),
        msg ? h('div.note', msg) : null,
        form),
      timelineCard())
    roll.focus()
  }

  function showSetup(r) {
    const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true })
    const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true })
    const btn = h('button', { type: 'submit' }, 'Set password and continue')
    app.replaceChildren(h('div.card.login',
      h('h2', 'Set your password'),
      h('p.sub', `${r.name} (${r.roll})`),
      h('div.note.warn', 'If this is not your name, stop here and log in with your own roll number. Do not set a password for another student.'),
      h('form', {
        onsubmit: async ev => {
          ev.preventDefault()
          if (pw.value !== pw2.value) return toast('The two passwords do not match.', true)
          btn.disabled = true
          try {
            const t = await api('/api/setup', { method: 'POST', body: { roll: r.roll, password: pw.value } })
            setToken('student', t.token, t.exp)
            if (t.me) { state = t.me; renderDashboard() } else await loadMe()
          } catch (e) { toast(e.message, true) } finally { btn.disabled = false }
        },
      },
      h('label', 'New password (at least 8 characters)'), pw,
      h('label', 'Repeat password'), pw2,
      h('div.actions', btn, h('button.ghost', { type: 'button', onclick: () => showLogin() }, 'Back')))))
    pw.focus()
  }

  // ── dashboard ─────────────────────────────────────────────────────────
  function timelineCard() {
    return h('div.card', h('h2', 'Timeline'), h('p.sub', 'From the CP/MP Policy (Version 2.0), clause 18.'), renderTimeline(pub.settings))
  }

  function rulesCard() {
    return h('div.card',
      h('h2', 'Rules in brief'),
      h('ul.small', { style: 'padding-left:18px;margin:0' },
        h('li', 'CP (industry project) is counted only if your offer letter or confirmation e-mail is uploaded by the CP last date and verified by the coordinator. Otherwise you are allotted as MP.'),
        h('li', 'Every faculty member supervises the same number of project groups (an in-house MP project of one or two students is one group; each CP student is one group). In-house MP projects are agreed with the supervisor. CP supervisors are allotted on merit (CPI up to Semester VI), in the order of your three choices, so your choices may be full.'),
        h('li', 'Enter your CPI exactly as on your grade card. It will be checked against the official record.'),
        h('li', 'For a CP, the company must agree to give you a defined design task. This is confirmed in writing before the NOC is issued.'),
        h('li', 'No change between CP and MP after the allotment is published. Change of project, supervisor or industry needs HoD permission and is allowed only up to 30 days from the start of Semester VIII.')))
  }

  function renderDashboard() {
    const s = state.student
    who.replaceChildren(
      h('span', `${s.name} · ${s.roll}`),
      h('button.ghost', { onclick: changePassword }, 'Password'),
      h('button.ghost', { onclick: logout }, 'Log out'))

    const left = h('div')
    if (pub.settings.notice) left.append(h('div.note.warn', pub.settings.notice))
    if (state.allotment) left.append(allotmentCard())
    left.append(typeCard())
    const cpc = cpCard()
    if (cpc.childNodes.length) left.append(cpc)
    left.append(choicesCard())

    app.replaceChildren(h('div.grid', left, h('div', timelineCard(), rulesCard())))
  }

  function allotmentCard() {
    const a = state.allotment
    return h('div.card', { style: 'border-color:var(--accent)' },
      h('span.step', 'Result'),
      h('h2', `Your project supervisor: ${a.faculty_name || '(not allotted)'}`),
      h('p.sub', `Project type: ${a.track === 'CP' ? 'Comprehensive Project (industry)' : 'Major Project (in-house)'}${a.faculty_email ? ' · ' + a.faculty_email : ''}`),
      a.project ? h('p', h('b', 'Project: '), a.project) : null,
      h('p', 'Meet your supervisor in the coming days to prepare the draft Design Brief. The project starts in the first week of January 2027.'),
      h('div.actions', h('button.ghost', { onclick: showFullList }, 'View the full allotment list')))
  }

  async function showFullList() {
    try {
      const { rows } = await api('/api/allotment')
      const groups = new Map()
      for (const r of rows) {
        const k = r.faculty_name || '(not allotted)'
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(r)
      }
      app.replaceChildren(h('div.card',
        h('div.actions', { style: 'margin:0 0 12px' }, h('button.ghost', { onclick: renderDashboard }, 'Back')),
        h('h2', 'Supervisor allotment 2026-27'),
        h('div.tablewrap', h('table',
          h('thead', h('tr', h('th', 'Supervisor'), h('th', 'Type'), h('th', 'Roll no.'), h('th', 'Name'), h('th', 'Project'))),
          h('tbody', [...groups.entries()].flatMap(([fac, list]) => list.map((r, i) =>
            h('tr', h('td', i === 0 ? fac : ''), h('td', r.track), h('td', r.roll), h('td', r.name), h('td.small', r.project || '')))))))))
    } catch (e) { toast(e.message, true) }
  }

  // Step 1: project type
  let chosenTrack = null
  function typeCard() {
    const s = state.student
    chosenTrack = chosenTrack || s.track || (state.cp ? 'CP' : null)
    const locked = pub.settings.published || past(pub.settings.choices_deadline)
    const cpClosed = past(pub.settings.cp_deadline) && !state.cp
    const opt = (val, title, text, disabled) => h('label',
      h('input', {
        type: 'radio', name: 'track', value: val, checked: chosenTrack === val, disabled: locked || disabled,
        onchange: () => { chosenTrack = val; saveDraft(); renderDashboard() },
      }),
      h('div', h('strong', title), h('span', text)))
    return h('div.card',
      h('span.step', 'Step 1'),
      h('h2', 'Project type'),
      h('p.sub', 'Choose CP only if a company has confirmed your project in writing (offer letter or e-mail).'),
      h('div.choice-type',
        opt('CP', 'Comprehensive Project (CP)', `Industry project. Upload the confirmation by ${fmtDateTime(pub.settings.cp_deadline)}.`, cpClosed),
        opt('MP', 'Major Project (MP)', 'In-house design project in the department.', false)),
      cpClosed && s.track !== 'CP' ? h('div.note.warn', 'The last date for CP confirmation has passed. New CP entries are closed.') : null)
  }

  // Step 1b: CP confirmation
  function cpStatusBadge(cp) {
    if (!cp) return h('span.badge.warn', 'Not uploaded')
    if (cp.status === 'verified') return h('span.badge.ok', cp.noc_issued ? 'Verified · NOC issued' : 'Verified')
    if (cp.status === 'returned') return h('span.badge.bad', 'Returned for correction')
    return h('span.badge.info', 'Submitted, awaiting verification')
  }

  function cpCard() {
    const cp = state.cp
    const card = h('div.card')
    if (chosenTrack !== 'CP' && !cp) return card
    const verified = cp && cp.status === 'verified'
    const late = past(pub.settings.cp_deadline)
    const canEdit = !verified && !pub.settings.published && (!late || (cp && cp.status === 'returned' && !past(pub.settings.choices_deadline)))
    const v = k => (cp && cp[k]) || ''
    const field = (k, label, attrs = {}, req = true) => [
      h('label', { for: 'cp_' + k }, label, req ? null : h('span.opt', ' (optional)')),
      h(attrs.tag || 'input', { id: 'cp_' + k, name: k, value: v(k), required: req, disabled: !canEdit, ...attrs, tag: undefined }),
    ]
    const evSel = h('select', { id: 'cp_evidence_type', name: 'evidence_type', required: true, disabled: !canEdit },
      ['', 'Offer letter', 'Confirmation e-mail', 'Other letter'].map(o => h('option', { value: o, selected: v('evidence_type') === o }, o || 'Select')))
    const file = h('input', { type: 'file', name: 'file', accept: 'application/pdf,.pdf', disabled: !canEdit, required: !cp })
    const btn = h('button', { type: 'submit', disabled: !canEdit }, cp ? 'Update CP details' : 'Submit CP details')
    const dt = h('textarea', { id: 'cp_design_task', name: 'design_task', disabled: !canEdit, placeholder: 'What will you design during the project? (system, component or process, main requirements). Leave empty if not yet known.' })
    dt.value = v('design_task')

    const form = h('form', {
      onsubmit: async ev => {
        ev.preventDefault()
        const fd = new FormData(form)
        const f = file.files[0]
        if (f && f.size > 5 * 1024 * 1024) return toast('The PDF must be 5 MB or smaller.', true)
        btn.disabled = true
        try {
          await api('/api/me/cp', { method: 'POST', form: fd })
          toast('CP details saved.')
          chosenTrack = 'CP'
          await loadMe()
        } catch (e) { toast(e.message, true); btn.disabled = false }
      },
    },
    h('h3', 'Company'),
    h('div.row', h('div', field('company', 'Company / organisation')), h('div', field('location', 'Location (city)'))),
    h('div.row', h('div', field('project_area', 'Project title or area')), h('div', field('stipend', 'Stipend per month', {}, false))),
    h('div.row', h('div', field('start_date', 'Start date', { type: 'date' })), h('div', field('end_date', 'End date', { type: 'date' }, false))),
    h('label', { for: 'cp_design_task' }, 'Design task given by the company', h('span.opt', ' (optional now; needed before the Design Brief)')), dt,
    h('h3', 'Industry supervisor'),
    h('div.row', h('div', field('ind_sup_name', 'Name')), h('div', field('ind_sup_desig', 'Designation', {}, false))),
    h('div.row', h('div', field('ind_sup_email', 'E-mail', { type: 'email' })), h('div', field('ind_sup_phone', 'Phone', { type: 'tel' }, false))),
    h('h3', 'Confirmation document'),
    h('div.row',
      h('div', h('label', { for: 'cp_evidence_type' }, 'Type of document'), evSel),
      h('div', field('confirmed_on', 'Date of the letter / e-mail', { type: 'date' }))),
    h('label', 'PDF of the offer letter or confirmation e-mail (max 5 MB)', cp ? h('span.opt', ' (upload again only to replace)') : null), file,
    cp && cp.has_file ? h('p.small', 'Uploaded: ', h('a', { href: '#', onclick: e => { e.preventDefault(); openPdf('/api/me/cp/link', 'student') } }, cp.file_name), ` (${Math.round((cp.file_size || 0) / 1024)} KB)`) : null,
    h('p.small.muted', 'For an e-mail, open it and use Print > Save as PDF so that the sender, date and text are visible.'),
    h('div.actions', btn, cp ? h('span.small.muted', `Last submitted ${fmtDateTime(cp.submitted_at)}`) : null))

    card.append(...[
      h('span.step', 'Step 1 (CP only)'),
      h('h2', 'CP confirmation ', cpStatusBadge(cp)),
      h('p.sub', `Last date: ${fmtDateTime(pub.settings.cp_deadline)}.`),
      cp && cp.status === 'returned' ? h('div.note.bad', 'Returned by the coordinator: ', cp.remark || 'please correct and submit again.') : null,
      verified ? h('div.note', 'Your CP confirmation has been verified.', cp.remark ? ' Remark: ' + cp.remark : '') : null,
      !canEdit && !verified ? h('div.note.warn', 'The CP last date has passed. Details cannot be changed.') : null,
      form].filter(Boolean))
    return card
  }

  // Step 2: CPI and choices
  function choicesCard() {
    const s = state.student
    const locked = pub.settings.published || past(pub.settings.choices_deadline)
    const d = draft || { cpi: s.cpi ?? '', phone: s.phone || '', choices: [s.choice1, s.choice2, s.choice3] }
    const activeIds = new Set(pub.faculty.map(f => f.id))
    const gone = [s.choice1, s.choice2, s.choice3].map((c, i) => c && !activeIds.has(c) ? i + 1 : null).filter(Boolean)
    const cpi = h('input#cpi', { type: 'number', step: '0.01', min: '0', max: '10', value: d.cpi, required: true, disabled: locked, inputmode: 'decimal' })
    const phone = h('input#phone', { type: 'tel', value: d.phone, required: true, disabled: locked, placeholder: '10-digit mobile' })
    const sels = [1, 2, 3].map(i => h('select', { required: true, disabled: locked, 'aria-label': `Choice ${i}`, 'data-choice': i },
      h('option', { value: '' }, 'Select faculty'),
      pub.faculty.map(f => h('option', { value: f.id, selected: d.choices[i - 1] === f.id }, f.name))))
    const sync = () => {
      const picked = sels.map(x => x.value)
      sels.forEach((x, i) => [...x.options].forEach(o => { o.disabled = !!o.value && picked.includes(o.value) && picked[i] !== o.value }))
    }
    sels.forEach(x => x.addEventListener('change', sync)); sync()
    const btn = h('button', { type: 'submit', disabled: locked }, s.choices_at ? 'Update my choices' : 'Submit my choices')
    ;[cpi, phone, ...sels].forEach(x => x.addEventListener('input', saveDraft))

    const form = h('form', {
      onsubmit: async ev => {
        ev.preventDefault()
        if (!chosenTrack) return toast('Select CP or MP in Step 1 first.', true)
        if (chosenTrack === 'CP' && !state.cp) return toast('Upload your CP confirmation first, or choose MP.', true)
        btn.disabled = true
        try {
          await api('/api/me/choices', {
            method: 'POST',
            body: { track: chosenTrack, cpi: cpi.value, phone: phone.value, choice1: sels[0].value, choice2: sels[1].value, choice3: sels[2].value },
          })
          toast('Choices saved.')
          draft = null
          await loadMe()
        } catch (e) { toast(e.message, true); btn.disabled = false }
      },
    },
    h('div.row',
      h('div', h('label', 'CPI up to Semester VI'), cpi),
      h('div', h('label', 'Mobile number'), phone)),
    h('div.row',
      h('div', h('label', 'Choice 1'), sels[0]),
      h('div', h('label', 'Choice 2'), sels[1]),
      h('div', h('label', 'Choice 3'), sels[2])),
    h('div.actions', btn,
      s.choices_at ? h('span.small.muted', `Saved: ${s.track || ''} · CPI ${s.cpi} · ${fmtDateTime(s.updated_at)}`) : h('span.badge.warn', 'Not submitted')))

    return h('div.card',
      h('span.step', 'Step 2 (all students)'),
      h('h2', 'CPI and supervisor choices'),
      h('p.sub', `Last date: ${fmtDateTime(pub.settings.choices_deadline)}. You can change your entries until then.`),
      locked ? h('div.note.warn', pub.settings.published ? 'The allotment is published. Choices are closed.' : 'The last date has passed. Choices are closed.') : null,
      gone.length && !locked ? h('div.note.bad', `Your choice ${gone.join(' and ')} is no longer available. Select another faculty member and submit again.`) : null,
      form)
  }

  function saveDraft() {
    const cpi = document.getElementById('cpi')
    if (!cpi) return
    draft = {
      cpi: cpi.value,
      phone: document.getElementById('phone').value,
      choices: [1, 2, 3].map(i => document.querySelector(`select[data-choice="${i}"]`).value),
    }
  }

  function changePassword() {
    const oldPw = h('input', { type: 'password', autocomplete: 'current-password', required: true })
    const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true })
    const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true })
    app.replaceChildren(h('div.card.login',
      h('h2', 'Change password'),
      h('form', {
        onsubmit: async ev => {
          ev.preventDefault()
          if (pw.value !== pw2.value) return toast('The two passwords do not match.', true)
          const b = ev.submitter || ev.currentTarget.querySelector('button[type=submit]')
          if (b) b.disabled = true
          try {
            const t = await api('/api/me/password', { method: 'POST', body: { oldPassword: oldPw.value, newPassword: pw.value } })
            setToken('student', t.token, t.exp)
            toast('Password changed.')
            renderDashboard()
          } catch (e) { toast(e.message, true); if (b) b.disabled = false }
        },
      },
      h('label', 'Current password'), oldPw,
      h('label', 'New password'), pw,
      h('label', 'Repeat new password'), pw2,
      h('div.actions', h('button', { type: 'submit' }, 'Change'), h('button.ghost', { type: 'button', onclick: renderDashboard }, 'Cancel')))))
  }

  start()
})()

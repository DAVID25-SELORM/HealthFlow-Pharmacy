import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileUp, SkipForward, Download, RotateCw } from 'lucide-react'
import { EmptyState, PageHeader } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { canPrivilegedCorrectNhisClaim } from '../utils/nhisPrivilegedCorrection'
import {
  attachScanToClaim,
  describeAttachError,
  findClaimsWithAttachmentByCcc,
  findClaimsWithoutAttachmentByCcc,
  getClaimDisplayName,
  getScanFileProblem,
  normalizeCcc,
} from '../services/nhisScanAttachService'
import { applyTurns, getPdfPageCount, hasTurns, isPdfFile, normalizeTurn } from '../utils/nhisScanRotation'
import './NhisScanAttach.css'

const DONE_KEY = 'hf-scan-attach-done'

const readDone = (orgKey) => {
  try {
    const all = JSON.parse(window.localStorage.getItem(DONE_KEY) || '{}')
    return new Set(Array.isArray(all[orgKey]) ? all[orgKey] : [])
  } catch {
    return new Set()
  }
}

const writeDone = (orgKey, set) => {
  try {
    const all = JSON.parse(window.localStorage.getItem(DONE_KEY) || '{}')
    all[orgKey] = Array.from(set)
    window.localStorage.setItem(DONE_KEY, JSON.stringify(all))
  } catch {
    // Remembering progress is a convenience only.
  }
}

const showDate = (value) => {
  const text = String(value || '').slice(0, 10)
  const [y, m, d] = text.split('-')
  return y && m && d ? `${d}/${m}/${y}` : text || 'No date'
}

const NhisScanAttach = () => {
  const { role, organization, profile } = useAuth()
  const organizationId = organization?.id || profile?.organization_id || ''
  const allowed = canPrivilegedCorrectNhisClaim({ activeRole: role })

  const [files, setFiles] = useState([])
  const [done, setDone] = useState(() => new Set())
  const [skippedNames, setSkippedNames] = useState(() => new Set())
  const [ccc, setCcc] = useState('')
  const [matches, setMatches] = useState(null)
  const [alreadyAttached, setAlreadyAttached] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [report, setReport] = useState([])
  const [turns, setTurns] = useState([])
  const [turnedFile, setTurnedFile] = useState(null)
  const [turnNote, setTurnNote] = useState('')
  const cccRef = useRef(null)

  useEffect(() => {
    setDone(readDone(organizationId || 'none'))
  }, [organizationId])

  const queue = useMemo(
    () => files.filter((file) => !done.has(file.name) && !skippedNames.has(file.name)),
    [files, done, skippedNames]
  )
  const current = queue[0] || null
  const alreadyDoneCount = files.filter((file) => done.has(file.name)).length

  // What is shown and attached: the scan with the pages turned so far (or the original).
  const shownFile = turnedFile || current
  const previewUrl = useMemo(() => (shownFile ? URL.createObjectURL(shownFile) : ''), [shownFile])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])

  // Read how many pages the scan has, so each page can be turned on its own.
  useEffect(() => {
    let cancelled = false
    setTurns([]); setTurnedFile(null); setTurnNote('')
    if (!current) return undefined
    if (!isPdfFile(current)) { setTurns([0]); return undefined }
    getPdfPageCount(current)
      .then((count) => { if (!cancelled) setTurns(Array(count).fill(0)) })
      .catch(() => { if (!cancelled) setTurnNote('This file\'s pages cannot be turned here. It will be attached as it is.') })
    return () => { cancelled = true }
  }, [current])

  // Build the turned copy whenever a page is turned.
  useEffect(() => {
    let cancelled = false
    if (!current || !hasTurns(turns)) { setTurnedFile(null); return undefined }
    applyTurns(current, turns)
      .then((file) => { if (!cancelled) { setTurnedFile(file); setTurnNote('') } })
      .catch(() => { if (!cancelled) { setTurnedFile(null); setTurnNote('Turning failed for this file. It will be attached as it is.') } })
    return () => { cancelled = true }
  }, [current, turns])

  const turnPage = (index) =>
    setTurns((list) => list.map((value, i) => (i === index ? normalizeTurn(value + 90) : value)))
  const turnAll = () => setTurns((list) => list.map((value) => normalizeTurn(value + 90)))

  const resetScanForm = useCallback(() => {
    setCcc('')
    setMatches(null)
    setSelectedId('')
    setChecked(false)
    setError('')
    window.setTimeout(() => cccRef.current?.focus(), 0)
  }, [])

  const handlePick = (event) => {
    const picked = Array.from(event.target.files || []).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true })
    )
    event.target.value = ''
    setFiles(picked)
    setSkippedNames(new Set())
    setReport([])
    setNotice('')
    resetScanForm()
  }

  const handleSearch = async (event) => {
    event?.preventDefault()
    const code = normalizeCcc(ccc)
    if (!code) { setError('Type the CCC written on the scan.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const rows = await findClaimsWithoutAttachmentByCcc(code)
      let done = []
      if (rows.length === 0) {
        try { done = await findClaimsWithAttachmentByCcc(code) } catch { done = [] } // only explains the empty result
      }
      setAlreadyAttached(done)
      setMatches(rows)
      setChecked(false)
      setSelectedId(rows.length === 1 ? rows[0].id : '')
    } catch (err) {
      setMatches(null)
      setError(describeAttachError(err))
    } finally {
      setBusy(false)
    }
  }

  const record = (file, outcome, claim, note = '') =>
    setReport((rows) => [...rows, { name: file.name, outcome, claimNumber: claim?.claim_number || '', note }])

  const handleAttach = async () => {
    const claim = (matches || []).find((row) => row.id === selectedId)
    if (!current || !claim || !checked || busy) return
    setBusy(true); setError('')
    try {
      await attachScanToClaim({ file: shownFile, claim, organizationId })
      record(current, 'attached', claim)
      const next = new Set(done); next.add(current.name)
      setDone(next); writeDone(organizationId || 'none', next)
      setNotice(`${current.name} attached to ${claim.claim_number}.`)
      resetScanForm()
    } catch (err) {
      setError(describeAttachError(err))
      if (err?.code === '40001' || /modified by another user/i.test(err?.message || '')) setMatches(null)
    } finally {
      setBusy(false)
    }
  }

  const handleSkip = (reason) => {
    if (!current) return
    record(current, 'skipped', null, reason)
    setSkippedNames((names) => new Set(names).add(current.name))
    setNotice(`${current.name} skipped. It is listed in the report.`)
    resetScanForm()
  }

  const downloadReport = () => {
    const lines = ['file,outcome,claim_number,note', ...report.map((row) =>
      [row.name, row.outcome, row.claimNumber, row.note].map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))]
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }))
    const link = document.createElement('a')
    link.href = url; link.download = 'scan-attach-report.csv'; link.click()
    URL.revokeObjectURL(url)
  }

  const counts = {
    attached: report.filter((row) => row.outcome === 'attached').length,
    skipped: report.filter((row) => row.outcome === 'skipped').length,
  }
  const currentProblem = current ? getScanFileProblem(current) : ''
  const selected = (matches || []).find((row) => row.id === selectedId) || null

  if (!allowed) {
    return (
      <div className="scan-attach">
        <PageHeader title="Attach scanned prescriptions" />
        <EmptyState title="Not available for your role" description="Only an Admin or a Claims Officer can attach scanned prescriptions to claims." />
      </div>
    )
  }

  return (
    <div className="scan-attach">
      <PageHeader
        eyebrow="NHIS"
        title="Attach scanned prescriptions"
        description="Pick your scans, type the CCC written on each one, check the claim, and confirm. Nothing is attached until you confirm each scan."
      />

      {error && <div className="scan-attach-alert" role="alert">{error}</div>}
      {notice && <div className="scan-attach-notice" role="status">{notice}</div>}

      <section className="scan-attach-card">
        <label className="btn scan-attach-pick">
          <FileUp size={18} aria-hidden="true" /> Choose scanned files
          <input type="file" multiple accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={handlePick} />
        </label>
        {files.length > 0 && (
          <p className="scan-attach-muted">
            {files.length} files chosen · {queue.length} left to do
            {alreadyDoneCount > 0 && ` · ${alreadyDoneCount} already attached earlier on this computer`}
            {counts.attached > 0 && ` · ${counts.attached} attached now`}
            {counts.skipped > 0 && ` · ${counts.skipped} skipped`}
          </p>
        )}
      </section>

      {files.length > 0 && !current && (
        <EmptyState title="All chosen scans are done" description="Download the report below to see what was attached and what was skipped." />
      )}

      {current && (
        <div className="scan-attach-work">
          <section className="scan-attach-card scan-attach-preview" aria-label="Scan preview">
            <div className="scan-attach-preview-head">
              <strong>{current.name}</strong>
              {turns.length > 1 && (
                <button type="button" className="btn btn-secondary" onClick={turnAll}>
                  <RotateCw size={16} aria-hidden="true" /> Turn all pages
                </button>
              )}
            </div>
            {turns.length > 0 && (
              <div className="scan-attach-turns" role="group" aria-label="Turn pages">
                {turns.map((value, index) => (
                  <button key={index} type="button" className="btn btn-secondary" onClick={() => turnPage(index)}>
                    <RotateCw size={16} aria-hidden="true" /> {turns.length > 1 ? `Turn page ${index + 1}` : 'Turn'}
                    {value ? ` (${value}°)` : ''}
                  </button>
                ))}
              </div>
            )}
            <div className="scan-attach-frame">
              <div className="scan-attach-frame-inner">
                {shownFile.type?.startsWith('image/')
                  ? <img src={previewUrl} alt={`Scan ${current.name}`} />
                  : <iframe title={`Scan ${current.name}`} src={previewUrl} />}
              </div>
            </div>
            {turnNote && <p className="scan-attach-muted" role="status">{turnNote}</p>}
            <p className="scan-attach-muted">Each press turns a page a quarter turn to the right. The saved file is turned too, so reviewers see it the right way up.</p>
          </section>

          <section className="scan-attach-card" aria-label="Match the claim">
            {currentProblem ? (
              <>
                <div className="scan-attach-alert" role="alert">{currentProblem}</div>
                <button type="button" className="btn" onClick={() => handleSkip(currentProblem)}>
                  <SkipForward size={16} aria-hidden="true" /> Skip this scan
                </button>
              </>
            ) : (
              <>
                <form onSubmit={handleSearch} className="scan-attach-search">
                  <label htmlFor="scan-ccc">CCC written on the scan</label>
                  <div className="scan-attach-search-row">
                    <input
                      id="scan-ccc" ref={cccRef} value={ccc} inputMode="numeric" maxLength={5} autoComplete="off" autoFocus
                      onChange={(event) => { setCcc(normalizeCcc(event.target.value).slice(0, 5)); setMatches(null); setSelectedId(''); setChecked(false) }}
                      placeholder="e.g. 45756"
                    />
                    <button type="submit" className="btn btn-primary" disabled={busy}>Find claim</button>
                  </div>
                </form>

                {matches && matches.length === 0 && alreadyAttached.length > 0 && (
                  <div className="scan-attach-done" role="status">
                    <p><strong>Already done.</strong> This CCC belongs to a claim that already has a prescription attached, so there is nothing left to do for this scan. Check that the patient is the same, then press Skip this scan.</p>
                    <ul>
                      {alreadyAttached.map((claim) => (
                        <li key={claim.id || claim.claim_number}>
                          {claim.claim_number} · {getClaimDisplayName(claim)} · Visit {showDate(claim.service_date_from)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {matches && matches.length === 0 && alreadyAttached.length === 0 && (
                  <p className="scan-attach-muted" role="status">
                    No claim without an attachment has this CCC. Check the digits, or skip this scan.
                  </p>
                )}

                {matches && matches.length > 0 && (
                  <fieldset className="scan-attach-matches">
                    <legend>{matches.length === 1 ? 'One claim found' : `${matches.length} claims share this CCC. Choose the right one.`}</legend>
                    {matches.map((claim) => (
                      <label key={claim.id} className={`scan-attach-match${claim.id === selectedId ? ' is-selected' : ''}`}>
                        <input type="radio" name="claim" checked={claim.id === selectedId} onChange={() => { setSelectedId(claim.id); setChecked(false) }} />
                        <span>
                          <strong>{claim.claim_number}</strong> · {getClaimDisplayName(claim)}
                          <small>
                            Visit {showDate(claim.service_date_from)} · Member {claim.member_no || '—'} · Folder {claim.folder_no || '—'} · {claim.status}
                          </small>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                )}

                {selected && (
                  <label className="scan-attach-check">
                    <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
                    I checked that the name, card number and date on this scan are the same patient and visit as this claim, and that it is the patient's prescription.
                  </label>
                )}

                <div className="scan-attach-actions">
                  <button type="button" className="btn btn-primary" disabled={!selected || !checked || busy} onClick={handleAttach}>
                    {busy ? 'Working…' : 'Attach and go to next'}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => handleSkip(matches && matches.length === 0 ? (alreadyAttached.length > 0 ? 'Claim already has a prescription' : 'No claim found for this CCC') : 'Skipped by user')}>
                    <SkipForward size={16} aria-hidden="true" /> Skip this scan
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {report.length > 0 && (
        <section className="scan-attach-card" aria-label="Report">
          <div className="scan-attach-preview-head">
            <strong>This session: {counts.attached} attached, {counts.skipped} skipped</strong>
            <button type="button" className="btn" onClick={downloadReport}><Download size={16} aria-hidden="true" /> Download report</button>
          </div>
          <ul className="scan-attach-list">
            {report.filter((row) => row.outcome !== 'attached').map((row) => (
              <li key={row.name}>{row.name} — skipped ({row.note})</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export default NhisScanAttach

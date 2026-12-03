import { useEffect, useId, useRef, useState } from 'react'
import { Printer } from 'lucide-react'
import {
  SLIP_PAPERS,
  buildSlipHtml,
  loadSlipPaper,
  printSlipHtml,
  saveSlipPaper,
} from '../../utils/medicineInstructionSlip'
import './MedicineInstructions.css'

// Shows the slip as it will print. `slip` is null for a blank slip only, to be filled in by hand.
const MedicineSlipPreview = ({ slip = null, pharmacy = {}, onClose }) => {
  const [paper, setPaper] = useState(loadSlipPaper)
  const [blank, setBlank] = useState(!slip)
  const dialogRef = useRef(null)
  const ids = useId()
  const html = buildSlipHtml({
    ...(slip || {}),
    pharmacyName: pharmacy.name || '',
    pharmacyPhone: pharmacy.phone || '',
    paper,
    blank,
  })

  useEffect(() => {
    dialogRef.current?.focus()
  }, [])

  return (
    <div className="med-instructions__backdrop">
      <div
        ref={dialogRef}
        className="med-instructions med-instructions--preview"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
      >
        <header>
          <h3 id={`${ids}-title`}>Medicine Instructions slip</h3>
        </header>
        <div className="med-instructions__body">
          <label className="med-instructions__field">
            Paper
            <select
              value={paper}
              onChange={(event) => {
                setPaper(event.target.value)
                saveSlipPaper(event.target.value)
              }}
            >
              {SLIP_PAPERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          {slip && (
            <label className="med-instructions__check">
              <input type="checkbox" checked={blank} onChange={(event) => setBlank(event.target.checked)} />
              Blank slip, to write on by hand
            </label>
          )}
          {/* No scripts can run in the preview. */}
          <iframe title="Slip preview" className="med-instructions__frame" sandbox="" srcDoc={html} />
        </div>
        <footer>
          <div className="med-instructions__actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
            <button type="button" className="btn btn-primary" onClick={() => printSlipHtml(html)}>
              <Printer size={16} /> Print slip
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}

export default MedicineSlipPreview

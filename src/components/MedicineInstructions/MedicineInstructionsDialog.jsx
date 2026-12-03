import { useEffect, useId, useRef, useState } from 'react'
import {
  INSTRUCTION_UNITS,
  MAX_NOTE_LENGTH,
  TIMES_OF_DAY,
  defaultTimesOfDay,
  describeInstructions,
  getInstructionsIssue,
  normalizeInstructions,
  suggestInstructionUnit,
} from '../../../local-branch-server/src/medicineInstructions.js'
import './MedicineInstructions.css'

const AMOUNT_CHOICES = [['0.5', '½'], ['1', '1'], ['2', '2'], ['3', '3']]
const ML_CHOICES = [['2.5', '2.5'], ['5', '5'], ['10', '10'], ['15', '15']]
const TIMES_CHOICES = [1, 2, 3, 4]
const DAY_CHOICES = [3, 5, 7, 14, 30]
const NOTE_CHOICES = ['After food', 'Before food', 'With water', 'Shake well before use', 'Finish the course']

// Nothing about the dose is filled in for the seller. Only the unit follows the stock unit when it is plain.
const startingEntry = (item) => {
  const saved = normalizeInstructions(item.instructions)
  return {
    unit: saved?.unit || suggestInstructionUnit(item.unit),
    amount: saved?.amount ? String(saved.amount) : '',
    timesPerDay: saved?.timesPerDay || '',
    whenNeeded: saved?.whenNeeded || false,
    days: saved?.days ? String(saved.days) : '',
    timesOfDay: saved?.timesOfDay || [],
    note: saved?.note || '',
  }
}

const Choice = ({ pressed, onClick, children }) => (
  <button type="button" className="med-instructions__choice" aria-pressed={pressed} onClick={onClick}>
    {children}
  </button>
)

const MedicineInstructionsDialog = ({ item, onSave, onRemove, onCancel }) => {
  const [entry, setEntry] = useState(() => startingEntry(item))
  const [error, setError] = useState('')
  const dialogRef = useRef(null)
  const ids = useId()
  const unit = INSTRUCTION_UNITS.find((candidate) => candidate.value === entry.unit)
  const preview = getInstructionsIssue(entry) ? '' : describeInstructions(entry)

  useEffect(() => {
    dialogRef.current?.focus()
  }, [])

  const change = (patch) => {
    setError('')
    setEntry((current) => ({ ...current, ...patch }))
  }

  const chooseTimes = (value) => change({
    timesPerDay: value,
    timesOfDay: entry.whenNeeded ? [] : defaultTimesOfDay(value),
  })

  const toggleSlot = (slot) => change({
    timesOfDay: entry.timesOfDay.includes(slot)
      ? entry.timesOfDay.filter((value) => value !== slot)
      : [...entry.timesOfDay, slot],
  })

  const addNote = (text) => {
    if (entry.note.toLowerCase().includes(text.toLowerCase())) return
    change({ note: [entry.note.trim().replace(/\.$/, ''), text].filter(Boolean).join('. ').slice(0, MAX_NOTE_LENGTH) })
  }

  const submit = (event) => {
    event.preventDefault()
    const issue = getInstructionsIssue(entry)
    if (issue) {
      setError(issue)
      return
    }
    onSave(normalizeInstructions(entry))
  }

  return (
    <div className="med-instructions__backdrop">
      <div
        ref={dialogRef}
        className="med-instructions"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      >
        <form onSubmit={submit} noValidate>
          <header>
            <h3 id={`${ids}-title`}>Medicine instructions</h3>
            <p>{item.name}</p>
          </header>

          <div className="med-instructions__body">
            <fieldset>
              <legend>How much each time</legend>
              <select aria-label="What is taken" value={entry.unit} onChange={(event) => change({ unit: event.target.value })}>
                <option value="">Choose tablets, ml…</option>
                {INSTRUCTION_UNITS.map((option) => <option key={option.value} value={option.value}>{option.many}</option>)}
              </select>
              {!unit?.noAmount && (
                <div className="med-instructions__row">
                  {(entry.unit === 'ml' ? ML_CHOICES : AMOUNT_CHOICES).map(([value, label]) => (
                    <Choice key={value} pressed={entry.amount === value} onClick={() => change({ amount: value })}>{label}</Choice>
                  ))}
                  <input
                    aria-label="Other amount"
                    inputMode="decimal"
                    placeholder="Other"
                    value={entry.amount}
                    onChange={(event) => change({ amount: event.target.value })}
                  />
                </div>
              )}
            </fieldset>

            <fieldset>
              <legend>How many times a day</legend>
              <div className="med-instructions__row">
                {TIMES_CHOICES.map((value) => (
                  <Choice key={value} pressed={Number(entry.timesPerDay) === value} onClick={() => chooseTimes(value)}>{value}</Choice>
                ))}
                <input
                  aria-label="Other number of times a day"
                  inputMode="numeric"
                  placeholder="Other"
                  value={entry.timesPerDay}
                  onChange={(event) => chooseTimes(event.target.value.replace(/\D/g, ''))}
                />
              </div>
              <label className="med-instructions__check">
                <input
                  type="checkbox"
                  checked={entry.whenNeeded}
                  onChange={(event) => change({
                    whenNeeded: event.target.checked,
                    timesOfDay: event.target.checked ? [] : defaultTimesOfDay(entry.timesPerDay),
                  })}
                />
                Only when needed (the number is the most in one day)
              </label>
              {!entry.whenNeeded && (
                <div className="med-instructions__row" role="group" aria-label="Times of day">
                  {TIMES_OF_DAY.map((slot) => (
                    <Choice key={slot.value} pressed={entry.timesOfDay.includes(slot.value)} onClick={() => toggleSlot(slot.value)}>
                      {slot.label}
                    </Choice>
                  ))}
                </div>
              )}
            </fieldset>

            <fieldset>
              <legend>For how many days (optional)</legend>
              <div className="med-instructions__row">
                {DAY_CHOICES.map((value) => (
                  <Choice key={value} pressed={entry.days === String(value)} onClick={() => change({ days: entry.days === String(value) ? '' : String(value) })}>{value}</Choice>
                ))}
                <input
                  aria-label="Other number of days"
                  inputMode="numeric"
                  placeholder="Other"
                  value={entry.days}
                  onChange={(event) => change({ days: event.target.value.replace(/\D/g, '') })}
                />
              </div>
            </fieldset>

            <fieldset>
              <legend>Note (optional)</legend>
              <div className="med-instructions__row">
                {NOTE_CHOICES.map((text) => (
                  <button type="button" key={text} className="med-instructions__choice" onClick={() => addNote(text)}>+ {text}</button>
                ))}
              </div>
              <textarea
                aria-label="Note for the patient"
                rows={2}
                maxLength={MAX_NOTE_LENGTH}
                value={entry.note}
                onChange={(event) => change({ note: event.target.value })}
              />
            </fieldset>
          </div>

          <footer>
            <p className="med-instructions__preview" aria-live="polite">
              {preview ? <><span>The patient will read:</span> <strong>{preview}</strong></> : null}
            </p>
            {error && <p className="med-instructions__error" role="alert">{error}</p>}
            <p className="med-instructions__reminder">Enter what the prescriber or pharmacist directed.</p>
            <div className="med-instructions__actions">
              {item.instructions && <button type="button" className="btn btn-secondary" onClick={onRemove}>Remove</button>}
              <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
              <button type="submit" className="btn btn-primary">Save instructions</button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  )
}

export default MedicineInstructionsDialog

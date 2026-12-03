// The printed Medicine Instructions slip. It is built as a page of its own and printed from a hidden frame, so the
// receipt's print styles and the app's styles cannot change it.
import { TIMES_OF_DAY, describeInstructions, normalizeInstructions } from '../../local-branch-server/src/medicineInstructions.js'

// A receipt roll has no fixed page length, so the paper size comes from the printer's own setting; the slip is made
// narrow enough to fit it.
export const SLIP_PAPERS = Object.freeze([
  { value: '80mm', label: '80 mm receipt paper', width: '72mm', margin: '3mm', font: '12px', slotsPerRow: 4 },
  { value: '58mm', label: '58 mm receipt paper', width: '48mm', margin: '2mm', font: '10.5px', slotsPerRow: 2 },
  { value: 'page', label: 'Full page (A4 or A5)', width: '130mm', margin: '12mm', font: '14px', slotsPerRow: 4 },
])

const BLANK_MEDICINES = 4
const PAPER_STORAGE_KEY = 'healthflow.medicineSlipPaper'

export const loadSlipPaper = () => {
  try {
    const saved = window.localStorage.getItem(PAPER_STORAGE_KEY)
    return SLIP_PAPERS.some((paper) => paper.value === saved) ? saved : '80mm'
  } catch {
    return '80mm'
  }
}

export const saveSlipPaper = (value) => {
  try {
    window.localStorage.setItem(PAPER_STORAGE_KEY, value)
  } catch {
    // The choice is only a convenience for this computer.
  }
}

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

// Pictures for patients who find the words hard to read.
const SYMBOLS = {
  morning: '<path d="M4 18h16M7 18a5 5 0 0 1 10 0M12 4v5M9.5 6.5 12 4l2.5 2.5M3 13l2 1M21 13l-2 1"/>',
  afternoon: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2.5V5M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300 7 7M17 17l1.700 1.700M18.700 5.300 17 7M7 17l-1.700 1.700"/>',
  evening: '<path d="M4 18h16M7 18a5 5 0 0 1 10 0M12 4v5M9.5 6.5 12 9l2.5-2.5M3 13l2 1M21 13l-2 1"/>',
  night: '<path d="M18.500 15.500A8 8 0 0 1 8.500 5.500a8 8 0 1 0 10 10Z"/>',
}

const timesOfDayRow = (ticked) => `<div class="times">${TIMES_OF_DAY.map((slot) => {
  const on = ticked.includes(slot.value)
  return `<div class="slot${on ? ' on' : ''}" data-slot="${slot.value}" data-ticked="${on}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true">${SYMBOLS[slot.value]}</svg>` +
    `<span>${slot.label}</span><b>${on ? '✔' : ''}</b></div>`
}).join('')}</div>`

const writingLine = (label = '') => `<div class="write">${label ? `<span>${label}</span>` : ''}<i></i></div>`

const medicineBlock = (line) => {
  const instructions = normalizeInstructions(line.instructions)
  const name = line.name ? `<h2>${escapeHtml(line.name)}</h2>` : writingLine('Medicine:')
  if (!instructions) {
    return `<section>${name}${writingLine('How to take:')}${writingLine()}${timesOfDayRow([])}</section>`
  }
  const sentence = describeInstructions(instructions)
  const note = instructions.note
    ? `<p class="${sentence ? 'note' : 'take'}">${escapeHtml(instructions.note)}</p>`
    : ''
  const times = instructions.timesOfDay?.length ? timesOfDayRow(instructions.timesOfDay) : ''
  return `<section>${name}${sentence ? `<p class="take">${escapeHtml(sentence)}</p>` : ''}${note}${times}</section>`
}

// One question to a line, how much first, so a number of times cannot be read as a number to take.
const blankBlock = () => `<section>${writingLine('Medicine:')}${writingLine('How much each time:')}` +
  `${writingLine('How many times a day:')}${writingLine('For how many days:')}` +
  `${timesOfDayRow([])}${writingLine('Note:')}</section>`

export const buildSlipHtml = ({
  paper = '80mm', pharmacyName = '', pharmacyPhone = '', patientName = '', date = '', saleNumber = '',
  servedBy = '', lines = [], blank = false,
} = {}) => {
  const size = SLIP_PAPERS.find((entry) => entry.value === paper) || SLIP_PAPERS[0]
  const field = (label, value) => (value
    ? `<div class="field"><span>${label}</span> ${escapeHtml(value)}</div>`
    : writingLine(`${label}`))
  const medicines = blank
    ? Array.from({ length: BLANK_MEDICINES }, blankBlock).join('')
    : lines.map(medicineBlock).join('')

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Medicine Instructions</title><style>
@page { margin: ${size.margin}; }
* { box-sizing: border-box; }
body { margin: 0 auto; padding: 4px; max-width: ${size.width}; font: ${size.font}/1.35 Arial, Helvetica, sans-serif; color: #000; background: #fff; }
header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 4px; margin-bottom: 6px; }
header strong { display: block; font-size: 1.2em; }
h1 { font-size: 1.05em; margin: 4px 0 0; text-transform: uppercase; letter-spacing: .04em; }
h2 { font-size: 1.05em; margin: 0 0 3px; }
section { border-bottom: 1px dashed #000; padding: 6px 0; break-inside: avoid; page-break-inside: avoid; }
p { margin: 2px 0; overflow-wrap: anywhere; }
.take { font-size: 1.15em; font-weight: 700; }
.field span, .write span { font-weight: 700; }
.write { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 4px; min-height: 2em; }
.write i { flex: 1; min-width: 28px; border-bottom: 1px solid #000; }
.times { display: grid; grid-template-columns: repeat(${size.slotsPerRow}, minmax(0, 1fr)); gap: 3px; margin-top: 5px; }
.slot { border: 1px solid #000; border-radius: 4px; padding: 2px 1px; text-align: center; font-size: .78em; }
.slot.on { border-width: 2.5px; font-weight: 700; }
.slot svg { width: 2em; height: 2em; fill: none; stroke: #000; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.slot span { display: block; }
.slot b { display: block; min-height: 1.3em; }
footer { padding-top: 6px; font-size: .9em; }
footer p { margin: 3px 0; }
</style></head><body>
<header><strong>${escapeHtml(pharmacyName)}</strong>${pharmacyPhone ? `<div>${escapeHtml(pharmacyPhone)}</div>` : ''}<h1>Medicine Instructions</h1></header>
${field('Patient:', blank ? '' : patientName)}${field('Date:', blank ? '' : date)}${!blank && saleNumber ? field('Sale:', saleNumber) : ''}
${medicines}
<footer>${field('Served by:', blank ? '' : servedBy)}<p>Ask the pharmacist if anything is unclear. Keep all medicines away from children.</p></footer>
</body></html>`
}

// Prints one self-contained page without leaving the till.
export const printSlipHtml = (html) => {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('data-medicine-slip-print', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  frame.onload = () => {
    frame.contentWindow.focus()
    frame.contentWindow.print()
    // Some browsers return from print() before the dialog closes, so the frame is removed later.
    setTimeout(() => frame.remove(), 60000)
  }
  frame.srcdoc = html
  document.body.appendChild(frame)
}

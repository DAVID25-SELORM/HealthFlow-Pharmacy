// How a patient should take a medicine, as the seller enters it at the till. Shared by the app and the offline server.
//
// Nothing here suggests a dose. The seller enters what the prescriber or pharmacist directed, and the app only
// turns it into a sentence the patient can read.

export const INSTRUCTION_UNITS = Object.freeze([
  { value: 'tablet', one: 'tablet', many: 'tablets', verb: 'Take' },
  { value: 'capsule', one: 'capsule', many: 'capsules', verb: 'Take' },
  { value: 'ml', one: 'ml', many: 'ml', verb: 'Take' },
  { value: 'sachet', one: 'sachet', many: 'sachets', verb: 'Take' },
  { value: 'drop', one: 'drop', many: 'drops', verb: 'Use' },
  { value: 'puff', one: 'puff', many: 'puffs', verb: 'Use' },
  { value: 'spray', one: 'spray', many: 'sprays', verb: 'Use' },
  { value: 'suppository', one: 'suppository', many: 'suppositories', verb: 'Insert' },
  { value: 'pessary', one: 'pessary', many: 'pessaries', verb: 'Insert' },
  // A cream or ointment has no countable amount.
  { value: 'application', one: 'application', many: 'applications', verb: 'Apply', noAmount: true },
])

export const TIMES_OF_DAY = Object.freeze([
  { value: 'morning', label: 'Morning' },
  { value: 'afternoon', label: 'Afternoon' },
  { value: 'evening', label: 'Evening' },
  { value: 'night', label: 'Night' },
])

export const MAX_AMOUNT = 1000
export const MAX_TIMES_PER_DAY = 12
export const MAX_DAYS = 365
export const MAX_NOTE_LENGTH = 200

const findUnit = (value) => INSTRUCTION_UNITS.find((unit) => unit.value === value) || null

const toAmount = (value) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 && number <= MAX_AMOUNT ? Math.round(number * 1000) / 1000 : null
}

const toWholeNumber = (value, max) => {
  const number = Number(value)
  return Number.isInteger(number) && number >= 1 && number <= max ? number : null
}

const cleanNote = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_LENGTH)

// The times of day ticked when the seller picks how often. They stay visible and can be changed or cleared.
export const defaultTimesOfDay = (timesPerDay) => ({
  2: ['morning', 'evening'],
  3: ['morning', 'afternoon', 'evening'],
  4: ['morning', 'afternoon', 'evening', 'night'],
}[Number(timesPerDay)] || [])

// The shop's stock unit, only where it plainly names what is swallowed or used. A pack or bottle names nothing.
export const suggestInstructionUnit = (stockUnit) => {
  const unit = String(stockUnit || '').trim().toLowerCase()
  if (/^(tab|tabs|tablet|tablets)$/.test(unit)) return 'tablet'
  if (/^(cap|caps|capsule|capsules)$/.test(unit)) return 'capsule'
  if (/^(sachet|sachets)$/.test(unit)) return 'sachet'
  if (/^(suppository|suppositories)$/.test(unit)) return 'suppository'
  if (/^(pessary|pessaries)$/.test(unit)) return 'pessary'
  return ''
}

// What still needs to be entered, in words for the seller. Empty when the entry can be saved.
export const getInstructionsIssue = (entry = {}) => {
  const note = cleanNote(entry.note)
  const started = Boolean(String(entry.amount ?? '').trim() || entry.timesPerDay || entry.days || entry.whenNeeded)
  if (!started) return note ? '' : 'Enter how to take this medicine, or write it in the note.'
  const unit = findUnit(entry.unit)
  if (!unit) return 'Choose what is being taken, such as tablets or ml.'
  if (!unit.noAmount && toAmount(entry.amount) === null) return 'Enter how much to take each time.'
  if (!toWholeNumber(entry.timesPerDay, MAX_TIMES_PER_DAY)) return 'Choose how many times a day.'
  if (String(entry.days ?? '').trim() && !toWholeNumber(entry.days, MAX_DAYS)) {
    return `Enter the days as a whole number from 1 to ${MAX_DAYS}.`
  }
  const ticked = Array.isArray(entry.timesOfDay) ? entry.timesOfDay.length : 0
  if (!entry.whenNeeded && ticked && ticked !== Number(entry.timesPerDay)) {
    return `Tick ${entry.timesPerDay} time${Number(entry.timesPerDay) === 1 ? '' : 's'} of day, or none.`
  }
  return ''
}

// The saved form, from an object or its JSON text. Anything incomplete or unreadable becomes null, apart from a
// note, which stands on its own.
export const normalizeInstructions = (value) => {
  let raw = value
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null

  const note = cleanNote(raw.note)
  const unit = findUnit(raw.unit)
  const amount = unit?.noAmount ? null : toAmount(raw.amount)
  const timesPerDay = toWholeNumber(raw.timesPerDay, MAX_TIMES_PER_DAY)
  if (!unit || !timesPerDay || (!unit.noAmount && amount === null)) {
    return note ? { note } : null
  }

  const whenNeeded = raw.whenNeeded === true
  const ticked = TIMES_OF_DAY.map((slot) => slot.value)
    .filter((slot) => Array.isArray(raw.timesOfDay) && raw.timesOfDay.includes(slot))
  return {
    unit: unit.value,
    amount,
    timesPerDay,
    whenNeeded,
    days: toWholeNumber(raw.days, MAX_DAYS),
    timesOfDay: !whenNeeded && ticked.length === timesPerDay ? ticked : [],
    note,
  }
}

const HALVES_AND_QUARTERS = { 0.25: '¼', 0.5: '½', 0.75: '¾' }

export const formatInstructionAmount = (amount) => {
  const whole = Math.floor(amount)
  const fraction = HALVES_AND_QUARTERS[Math.round((amount - whole) * 1000) / 1000]
  if (!fraction) return String(amount)
  return whole ? `${whole}${fraction}` : fraction
}

// "Take 2 tablets, 3 times a day, for 5 days." The note is shown apart, in the seller's own words.
export const describeInstructions = (value) => {
  const instructions = normalizeInstructions(value)
  if (!instructions?.unit) return ''
  const unit = findUnit(instructions.unit)
  const { amount, timesPerDay, whenNeeded, days } = instructions
  const what = unit.noAmount
    ? unit.verb
    : `${unit.verb} ${formatInstructionAmount(amount)} ${amount > 1 ? unit.many : unit.one}`
  const often = timesPerDay === 1 ? 'once a day' : `${timesPerDay} times a day`
  const when = whenNeeded
    ? `${what} only when needed, no more than ${often}`
    : `${what}${unit.noAmount ? ' ' : ', '}${often}`
  return `${when}${days ? `, for ${days} day${days === 1 ? '' : 's'}` : ''}.`
}

const NHIS_FREQUENCY = { 1: 'OD', 2: 'BD', 3: 'TDS', 4: 'QID' }

// The same directions in the words an NHIS claim uses. A part with no safe equivalent is left blank for the claims
// officer, so "when needed" never becomes a fixed daily frequency.
export const toNhisDirections = (value) => {
  const instructions = normalizeInstructions(value)
  if (!instructions?.unit) return { dose: '', frequency: '', duration: '' }
  const unit = findUnit(instructions.unit)
  const { amount, timesPerDay, whenNeeded, days } = instructions
  return {
    dose: unit.noAmount ? '1 application' : `${amount} ${amount > 1 ? unit.many : unit.one}`,
    frequency: whenNeeded ? '' : NHIS_FREQUENCY[timesPerDay] || '',
    duration: days ? `${days} day${days === 1 ? '' : 's'}` : '',
  }
}

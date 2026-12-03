import { describe, expect, it } from 'vitest'
import {
  defaultTimesOfDay,
  describeInstructions,
  getInstructionsIssue,
  normalizeInstructions,
  suggestInstructionUnit,
  toNhisDirections,
} from './medicineInstructions.js'
import { isValidNhisDuration } from './nhisDurationValidation.js'

const tablets = (extra = {}) => ({ unit: 'tablet', amount: '2', timesPerDay: 3, ...extra })

describe('the sentence the patient reads', () => {
  it.each([
    [tablets({ days: '5' }), 'Take 2 tablets, 3 times a day, for 5 days.'],
    [tablets({ amount: 1, timesPerDay: 1 }), 'Take 1 tablet, once a day.'],
    [tablets({ amount: '0.5', timesPerDay: 2, days: 1 }), 'Take ½ tablet, 2 times a day, for 1 day.'],
    [tablets({ amount: 1.5 }), 'Take 1½ tablets, 3 times a day.'],
    [{ unit: 'ml', amount: '5', timesPerDay: 3, days: 7 }, 'Take 5 ml, 3 times a day, for 7 days.'],
    [{ unit: 'drop', amount: 2, timesPerDay: 4 }, 'Use 2 drops, 4 times a day.'],
    [{ unit: 'suppository', amount: 1, timesPerDay: 1 }, 'Insert 1 suppository, once a day.'],
    [{ unit: 'application', timesPerDay: 2, days: 14 }, 'Apply 2 times a day, for 14 days.'],
    [tablets({ whenNeeded: true }), 'Take 2 tablets only when needed, no more than 3 times a day.'],
  ])('%j reads as %s', (entry, sentence) => {
    expect(describeInstructions(entry)).toBe(sentence)
  })

  it('says nothing rather than guess when part is missing', () => {
    for (const entry of [{}, { unit: 'tablet', timesPerDay: 3 }, { unit: 'tablet', amount: 2 }, { amount: 2, timesPerDay: 3 }]) {
      expect(describeInstructions(entry)).toBe('')
    }
  })
})

describe('what is saved', () => {
  it('reads back from the text the offline server stores', () => {
    const saved = normalizeInstructions(tablets({ days: '5', timesOfDay: ['evening', 'morning', 'afternoon'], note: ' After\nfood ' }))

    expect(saved).toEqual({
      unit: 'tablet', amount: 2, timesPerDay: 3, whenNeeded: false, days: 5,
      timesOfDay: ['morning', 'afternoon', 'evening'], note: 'After food',
    })
    expect(normalizeInstructions(JSON.stringify(saved))).toEqual(saved)
  })

  it('keeps a note on its own, for directions that do not fit the boxes', () => {
    expect(normalizeInstructions({ note: '2 today, then 1 daily' })).toEqual({ note: '2 today, then 1 daily' })
  })

  it('drops times of day that do not match how often, or that come with "when needed"', () => {
    expect(normalizeInstructions(tablets({ timesOfDay: ['morning'] })).timesOfDay).toEqual([])
    expect(normalizeInstructions(tablets({ whenNeeded: true, timesOfDay: ['morning', 'afternoon', 'evening'] })).timesOfDay).toEqual([])
  })

  it.each([null, '', 'not json', '[1]', 7, { unit: 'tablet', amount: -1, timesPerDay: 3 }, { unit: 'bucket', amount: 1, timesPerDay: 3 }])(
    'treats %j as nothing', (value) => {
      expect(normalizeInstructions(value)).toBeNull()
    })

  it('limits the size of what a request can store', () => {
    expect(normalizeInstructions({ note: 'x'.repeat(5000) }).note).toHaveLength(200)
    expect(normalizeInstructions(tablets({ days: 100000 })).days).toBeNull()
  })
})

describe('what the seller is asked for', () => {
  it.each([
    [{}, 'Enter how to take this medicine, or write it in the note.'],
    [{ amount: 2 }, 'Choose what is being taken, such as tablets or ml.'],
    [{ unit: 'tablet', timesPerDay: 3 }, 'Enter how much to take each time.'],
    [{ unit: 'tablet', amount: 2 }, 'Choose how many times a day.'],
    [tablets({ days: '999' }), 'Enter the days as a whole number from 1 to 365.'],
    [tablets({ timesOfDay: ['morning'] }), 'Tick 3 times of day, or none.'],
  ])('%j asks: %s', (entry, issue) => {
    expect(getInstructionsIssue(entry)).toBe(issue)
  })

  it('accepts a complete entry, or a note alone', () => {
    expect(getInstructionsIssue(tablets())).toBe('')
    expect(getInstructionsIssue({ note: 'As directed by the doctor' })).toBe('')
    expect(getInstructionsIssue({ unit: 'tablet', note: 'As directed' })).toBe('')
  })

  it('takes the unit from the stock unit only when it plainly names one, and never a dose', () => {
    expect(['Tablet', 'tabs', 'capsule', 'sachets'].map(suggestInstructionUnit)).toEqual(['tablet', 'tablet', 'capsule', 'sachet'])
    expect(['pack', 'bottle', 'unit', 'ml', '', undefined].map(suggestInstructionUnit)).toEqual(['', '', '', '', '', ''])
  })

  it('ticks usual times of day, but none for once a day', () => {
    expect(defaultTimesOfDay(1)).toEqual([])
    expect(defaultTimesOfDay(2)).toEqual(['morning', 'evening'])
    expect(defaultTimesOfDay(3)).toEqual(['morning', 'afternoon', 'evening'])
    expect(defaultTimesOfDay(6)).toEqual([])
  })
})

describe('the same directions on an NHIS claim', () => {
  it('uses the claim form\'s words, which the claim rules accept', () => {
    const claim = toNhisDirections(tablets({ days: 5 }))

    expect(claim).toEqual({ dose: '2 tablets', frequency: 'TDS', duration: '5 days' })
    expect(isValidNhisDuration(claim.duration)).toBe(true)
    expect(isValidNhisDuration(toNhisDirections(tablets({ days: 1 })).duration)).toBe(true)
    expect([1, 2, 4].map((timesPerDay) => toNhisDirections(tablets({ timesPerDay })).frequency)).toEqual(['OD', 'BD', 'QID'])
    expect(toNhisDirections({ unit: 'ml', amount: 5, timesPerDay: 3 }).dose).toBe('5 ml')
    expect(toNhisDirections(tablets({ amount: 0.5 })).dose).toBe('0.5 tablet')
  })

  it('leaves blank what has no safe equivalent', () => {
    expect(toNhisDirections(tablets({ whenNeeded: true })).frequency).toBe('')
    expect(toNhisDirections(tablets({ timesPerDay: 5 })).frequency).toBe('')
    expect(toNhisDirections(tablets()).duration).toBe('')
    expect(toNhisDirections({ note: 'taper' })).toEqual({ dose: '', frequency: '', duration: '' })
    expect(toNhisDirections(null)).toEqual({ dose: '', frequency: '', duration: '' })
  })
})

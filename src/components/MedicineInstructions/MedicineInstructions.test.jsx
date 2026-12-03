import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import MedicineInstructionsDialog from './MedicineInstructionsDialog'
import { buildSlipHtml } from '../../utils/medicineInstructionSlip'
import { moveCartFromNhis } from '../../utils/nhisCatalogueOnlyTill'

const ITEM = { id: 'd1', name: 'Invented Tablets', unit: 'tablet' }

const open = (item = ITEM) => {
  const handlers = { onSave: vi.fn(), onRemove: vi.fn(), onCancel: vi.fn() }
  render(<MedicineInstructionsDialog item={item} {...handlers} />)
  return handlers
}
const group = (name) => within(screen.getByRole('group', { name }))
const press = (groupName, name) => fireEvent.click(group(groupName).getByRole('button', { name }))
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }))

describe('entering instructions at the till', () => {
  it('fills in no dose: only the unit follows the stock', () => {
    open()

    expect(screen.getByLabelText('What is taken')).toHaveValue('tablet')
    expect(screen.getByLabelText('Other amount')).toHaveValue('')
    expect(screen.getByLabelText('Other number of times a day')).toHaveValue('')
    expect(screen.getByLabelText('Other number of days')).toHaveValue('')
    expect(screen.queryByRole('button', { pressed: true })).toBeNull()
  })

  it('shows the sentence the patient will read, then saves it', () => {
    const { onSave } = open()

    press('How much each time', '2')
    press('How many times a day', '3')
    press('For how many days (optional)', '5')
    fireEvent.click(screen.getByRole('button', { name: '+ After food' }))
    expect(screen.getByText('Take 2 tablets, 3 times a day, for 5 days.')).toBeInTheDocument()
    save()

    expect(onSave).toHaveBeenCalledWith({
      unit: 'tablet', amount: 2, timesPerDay: 3, whenNeeded: false, days: 5,
      timesOfDay: ['morning', 'afternoon', 'evening'], note: 'After food',
    })
  })

  it('says what is missing instead of saving part of a dose', () => {
    const { onSave } = open()

    press('How much each time', '2')
    save()

    expect(screen.getByRole('alert')).toHaveTextContent('Choose how many times a day.')
    expect(onSave).not.toHaveBeenCalled()
  })

  it('opens a saved entry as it was, and can remove it', () => {
    const { onRemove } = open({ ...ITEM, instructions: { unit: 'ml', amount: 5, timesPerDay: 2, days: 3, timesOfDay: ['morning', 'night'] } })

    expect(screen.getByText('Take 5 ml, 2 times a day, for 3 days.')).toBeInTheDocument()
    expect(group('Times of day').getByRole('button', { name: 'Night' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onRemove).toHaveBeenCalled()
  })

  it('closes on Escape without saving', () => {
    const { onSave, onCancel } = open()

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    expect(onCancel).toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
  })
})

describe('the printed slip', () => {
  const slip = {
    pharmacyName: 'Invented Pharmacy', pharmacyPhone: '0200000000', patientName: 'Invented Patient',
    date: '01 Dec 2026', saleNumber: 'TEST-1', servedBy: 'Invented Seller',
    lines: [
      { name: 'Invented Tablets', instructions: { unit: 'tablet', amount: 2, timesPerDay: 3, days: 5, timesOfDay: ['morning', 'afternoon', 'evening'], note: 'After food' } },
      { name: 'Invented Syrup', instructions: null },
    ],
  }
  const parse = (options) => new DOMParser().parseFromString(buildSlipHtml(options), 'text/html')

  it('lists every medicine, with the sentence and the ticked times of day', () => {
    const page = parse(slip)
    const [tablets, syrup] = page.querySelectorAll('section')

    expect(page.body.textContent).toContain('Invented Pharmacy')
    expect(page.body.textContent).toContain('Medicine Instructions')
    expect(page.body.textContent).toContain('Invented Seller')
    expect(tablets.textContent).toContain('Take 2 tablets, 3 times a day, for 5 days.')
    expect(tablets.textContent).toContain('After food')
    expect([...tablets.querySelectorAll('[data-ticked="true"]')].map((node) => node.dataset.slot)).toEqual(['morning', 'afternoon', 'evening'])
    // no instructions: room to write them, and nothing made up
    expect(syrup.textContent).toContain('How to take:')
    expect(syrup.textContent).not.toMatch(/times a day/)
    expect(syrup.querySelectorAll('[data-ticked="true"]')).toHaveLength(0)
  })

  it('has a blank form that carries nothing from the sale', () => {
    const page = parse({ ...slip, blank: true })

    expect(page.querySelectorAll('section')).toHaveLength(4)
    // how much comes first, on its own line
    expect([...page.querySelector('section').querySelectorAll('.write span')].map((node) => node.textContent))
      .toEqual(['Medicine:', 'How much each time:', 'How many times a day:', 'For how many days:', 'Note:'])
    expect(page.body.textContent).not.toContain('Take')
    expect(page.body.textContent).not.toMatch(/Invented (Patient|Seller|Tablets)|TEST-1/)
    expect(page.body.textContent).toContain('Invented Pharmacy')
  })

  it('prints typed text as text, never as page code', () => {
    const attack = '<img src=x onerror=alert(1)>'
    const page = parse({
      ...slip, patientName: attack, servedBy: attack, pharmacyName: attack,
      lines: [{ name: attack, instructions: { note: attack } }],
    })

    expect(page.querySelectorAll('img, script')).toHaveLength(0)
    expect(page.body.textContent).toContain(attack)
  })

  it.each([['80mm', '72mm'], ['58mm', '48mm'], ['page', '130mm']])('is made to fit %s paper', (paper, width) => {
    expect(buildSlipHtml({ ...slip, paper })).toContain(`max-width: ${width};`)
  })
})

describe('switching a sale between NHIS and cash', () => {
  it('keeps instructions when two lines of one medicine are joined', () => {
    const instructions = { note: 'As directed' }

    const moved = moveCartFromNhis(
      [{ id: 'd1', quantity: 1, price: 1, retailPrice: 1, available: 10 }],
      [{ id: 'd1', quantity: 2, price: 1, available: 10, instructions }],
    )

    expect(moved.cart).toEqual([expect.objectContaining({ quantity: 3, instructions })])
  })
})

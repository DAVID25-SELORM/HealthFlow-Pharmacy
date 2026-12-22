import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const service = vi.hoisted(() => ({
  getFestiveCalendar: vi.fn(),
  setAutoEnabled: vi.fn(async () => {}),
  activateNow: vi.fn(async () => {}),
  restoreNormal: vi.fn(async () => {}),
  backToAutomatic: vi.fn(async () => {}),
  saveCelebration: vi.fn(async () => {}),
  deleteCelebration: vi.fn(async () => {}),
  uploadArtwork: vi.fn(),
}))
vi.mock('../services/festiveService', () => service)

import FestiveAdmin from './FestiveAdmin'

const row = (over) => ({
  id: 'x', slug: 'x', name: 'X', theme: 'generic', rule_type: 'fixed', month: 6, day: 1, start_offset_days: 0, end_offset_days: 0,
  greeting_title: 'Hello', greeting_message: 'Hi there', display_mode: 'once', priority: 10, is_enabled: true, ...over,
})
const today = new Date().toISOString().slice(0, 10)
const [, m, d] = today.split('-').map(Number)

describe('FestiveAdmin', () => {
  beforeEach(() => {
    Object.values(service).forEach((fn) => fn.mockClear?.())
    service.getFestiveCalendar.mockResolvedValue({
      settings: { auto_enabled: true },
      celebrations: [row({ id: 'a', slug: 'today', name: 'Today Day', month: m, day: d }), row({ id: 'b', slug: 'later', name: 'Far Day', month: m === 1 ? 6 : 1, day: 15 })],
    })
  })

  it('shows what is on now and lets the administrator restore normal branding', async () => {
    render(<FestiveAdmin />)
    expect((await screen.findAllByText('Today Day', { selector: 'strong' })).length).toBeGreaterThan(0)
    expect(screen.getByText('Scheduled')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /restore normal branding/i }))
    await waitFor(() => expect(service.restoreNormal).toHaveBeenCalled())
  })

  it('switches a celebration on by hand and flips the master switch', async () => {
    render(<FestiveAdmin />)
    const buttons = await screen.findAllByRole('button', { name: /switch on/i })
    fireEvent.click(buttons[0])
    await waitFor(() => expect(service.activateNow).toHaveBeenCalledWith(expect.any(String), 3))
    fireEvent.click(screen.getByLabelText(/automatic festive branding/i))
    await waitFor(() => expect(service.setAutoEnabled).toHaveBeenCalledWith(false))
  })

  it('opens a preview and the new-celebration form', async () => {
    render(<FestiveAdmin />)
    fireEvent.click((await screen.findAllByRole('button', { name: /preview/i }))[0])
    expect(await screen.findByText('Dashboard greeting')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: /close/i }).pop())
    fireEvent.click(screen.getByRole('button', { name: /new celebration/i }))
    expect(await screen.findByLabelText('Greeting title')).toBeInTheDocument()
  })
})

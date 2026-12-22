import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import FestiveBanner from './FestiveBanner'
import { FestiveContext } from './festiveStore'

const christmas = { name: 'Christmas', theme: 'christmas', greeting_title: 'Merry Christmas!', greeting_message: 'Joyful season.' }
const show = (value) =>
  render(
    <FestiveContext.Provider value={value}>
      <FestiveBanner />
    </FestiveContext.Provider>
  )

describe('FestiveBanner', () => {
  it('shows nothing when no celebration is on', () => {
    const { container } = show({ active: null, bannerDismissed: false, dismiss: () => {} })
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the greeting and can be closed', () => {
    const dismiss = vi.fn()
    show({ active: christmas, bannerDismissed: false, dismiss })
    expect(screen.getByText('Merry Christmas!')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /close christmas greeting/i }))
    expect(dismiss).toHaveBeenCalled()
  })

  it('stays hidden once closed', () => {
    const { container } = show({ active: christmas, bannerDismissed: true, dismiss: () => {} })
    expect(container).toBeEmptyDOMElement()
  })
})

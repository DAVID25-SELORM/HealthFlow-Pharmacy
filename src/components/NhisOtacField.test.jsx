import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import NhisOtacField from './NhisOtacField'

afterEach(cleanup)

describe('NhisOtacField', () => {
  it('labels the box and keeps only four digits', () => {
    const onChange = vi.fn()
    render(<NhisOtacField value="" onChange={onChange} />)
    const input = screen.getByLabelText(/four-digit OTAC/)
    fireEvent.change(input, { target: { value: '12a 3456' } })
    expect(onChange).toHaveBeenCalledWith('1234')
  })
})

import { describe, expect, it } from 'vitest'
import { INSURANCE_PROVIDERS, getInsuranceProviderOptions } from './insuranceProviders'

describe('insurer choices', () => {
  it('lists the standard insurers by default', () => {
    expect(getInsuranceProviderOptions()).toEqual(INSURANCE_PROVIDERS)
  })

  it('adds the pharmacy\'s own insurers without repeating standard ones', () => {
    const options = getInsuranceProviderOptions('', ['Health Shield Ltd', ' glico  healthcare '])
    expect(options.at(-1)).toBe('Health Shield Ltd')
    expect(options.filter((name) => name.toLowerCase().includes('glico'))).toEqual(['GLICO Healthcare'])
  })

  it('keeps an unusual saved value at the top', () => {
    expect(getInsuranceProviderOptions('Old Insurer Co')[0]).toBe('Old Insurer Co')
    expect(getInsuranceProviderOptions('Health Shield Ltd', ['Health Shield Ltd'])[0]).toBe('NHIS')
  })
})

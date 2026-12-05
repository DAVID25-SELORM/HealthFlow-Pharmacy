export const INSURANCE_PROVIDERS = [
  'NHIS',
  'Acacia Health Insurance',
  'ACE Insurance',
  'Allianz Insurance',
  'AMC Care Foundation',
  'Apex Health Insurance',
  'Apex Care Limited',
  'Cosmo Health Insurance',
  'Equity Health Insurance',
  'GHIC / GAB Health Insurance',
  'GLICO Healthcare',
  'EmPLE Health Insurance Ghana Ltd.',
  'MyHealth Limited',
  'Nationwide Medical Insurance',
  'Phoenix Health Insurance',
  'Premier Health Insurance',
  'Star Health Insurance',
  'MedFocus Health Insurance',
  'OneHealth Insurance',
  'Rivia Health Insurance',
]

/**
 * Insurer choices for a patient or claim: the standard list plus the insurers this pharmacy has set up, and the
 * value already saved (so an old or unusual name is never lost). Names are compared without case or extra spaces.
 */
export const getInsuranceProviderOptions = (currentValue = '', configuredNames = []) => {
  const seen = new Set()
  const options = []
  const add = (name) => {
    const clean = String(name || '').trim()
    const key = clean.toLowerCase().replace(/\s+/g, ' ')
    if (!clean || seen.has(key)) return
    seen.add(key)
    options.push(clean)
  }
  const normalizedCurrent = String(currentValue || '').trim()
  const isKnown = [...INSURANCE_PROVIDERS, ...configuredNames].some(
    (provider) => String(provider || '').trim().toLowerCase().replace(/\s+/g, ' ') === normalizedCurrent.toLowerCase().replace(/\s+/g, ' ')
  )
  if (normalizedCurrent && !isKnown) add(normalizedCurrent)
  INSURANCE_PROVIDERS.forEach(add)
  configuredNames.forEach(add)
  return options
}

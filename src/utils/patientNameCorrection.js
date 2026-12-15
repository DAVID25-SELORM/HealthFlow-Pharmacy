// Decides whether the name NHIA returns for a member should replace the name
// HealthFlow has saved on the patient record.
//
// NHIA is the source of truth for an NHIS member's name. When NHIA corrects a
// name, HealthFlow's own copy goes stale. We update it automatically only when
// the two names still share at least one word (for example "Ama Boateng" ->
// "Abena Boateng"). If they share nothing, the pharmacist probably picked the
// wrong patient for that member number, so we never overwrite - we ask for a
// manual check instead.

const collapse = (value) => String(value ?? '').trim().replace(/\s+/g, ' ')

const words = (value) =>
  collapse(value)
    .toLowerCase()
    .split(' ')
    .map((word) => word.replace(/[^\p{L}\p{N}'-]/gu, ''))
    .filter(Boolean)

const isAllUpperCase = (value) => value === value.toUpperCase() && value !== value.toLowerCase()

const toTitleCase = (value) =>
  value
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_match, lead, letter) => `${lead}${letter.toUpperCase()}`)

// NHIA often sends names in capitals; HealthFlow patient names read as normal text.
export const formatNhiaMemberName = (value) => {
  const name = collapse(value)
  return isAllUpperCase(name) ? toTitleCase(name) : name
}

export const planNhiaNameCorrection = (currentName, nhiaName) => {
  const nhia = formatNhiaMemberName(nhiaName)
  const current = collapse(currentName)
  if (!nhia || !current) return { action: 'none', newName: '' }

  const nhiaWords = words(nhia)
  const currentWords = words(current)
  if (!nhiaWords.length || !currentWords.length) return { action: 'none', newName: '' }

  const sameWords =
    nhiaWords.length === currentWords.length &&
    [...nhiaWords].sort().join(' ') === [...currentWords].sort().join(' ')
  if (sameWords) return { action: 'none', newName: '' }

  const sharesAWord = nhiaWords.some((word) => currentWords.includes(word))
  return sharesAWord
    ? { action: 'update', newName: nhia }
    : { action: 'review', newName: nhia }
}

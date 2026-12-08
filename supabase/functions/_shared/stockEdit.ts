// A medicine edit form shows the stock as it was when it was opened. Saving it must not put back
// units that were sold in the meantime.
//
// original: what the form showed. An older screen does not send it, and is handled as before.
// Returns the quantity to write, or null to leave stock alone.
export const planStockEdit = (
  { entered, original, current }: { entered: number; original: unknown; current: unknown }
): number | null => {
  const now = Number(current || 0)
  const shown = original === undefined || original === null || original === '' ? null : Number(original)

  if (shown === null || !Number.isFinite(shown)) return entered === now ? null : entered
  if (entered === shown || entered === now) return null
  if (shown !== now) {
    throw new Error(
      `Stock changed while you were editing: it was ${shown} and is now ${now}. Close this form, open it again and enter the quantity.`
    )
  }
  return entered
}

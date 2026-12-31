import { PDFDocument, degrees } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { applyTurns, getPdfPageCount, hasTurns, isPdfFile, normalizeTurn, turnPdfPages } from './nhisScanRotation'

// Blank test PDFs made on the spot: no real scan or patient data.
const makePdf = async (pageCount, existingTurns = []) => {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([300, 400])
    if (existingTurns[i]) page.setRotation(degrees(existingTurns[i]))
  }
  const bytes = await doc.save()
  const file = new File([bytes], 'NOV_9999.pdf', { type: 'application/pdf' })
  // jsdom's File has no arrayBuffer in some versions; give it one backed by the same bytes.
  if (typeof file.arrayBuffer !== 'function') file.arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  return file
}
const readTurns = async (file) => {
  const buffer = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Response(file).arrayBuffer()
  const doc = await PDFDocument.load(buffer)
  return doc.getPages().map((page) => page.getRotation().angle)
}

describe('nhisScanRotation', () => {
  it('normalizes turns to 0, 90, 180 or 270', () => {
    expect(normalizeTurn(450)).toBe(90)
    expect(normalizeTurn(-90)).toBe(270)
    expect(normalizeTurn(undefined)).toBe(0)
    expect(hasTurns([0, 360])).toBe(false)
    expect(hasTurns([0, 90])).toBe(true)
  })

  it('counts the pages of a PDF and ignores pictures', async () => {
    expect(await getPdfPageCount(await makePdf(3))).toBe(3)
    expect(await getPdfPageCount(new File(['x'], 'a.png', { type: 'image/png' }))).toBe(0)
    expect(isPdfFile(new File(['x'], 'a.PDF'))).toBe(true)
  })

  it('turns only the chosen pages and keeps the name and type', async () => {
    const file = await makePdf(3)
    const turned = await turnPdfPages(file, [90, 0, 180])
    expect(turned.name).toBe('NOV_9999.pdf')
    expect(turned.type).toBe('application/pdf')
    expect(await readTurns(turned)).toEqual([90, 0, 180])
  })

  it('adds to a page that is already turned, wrapping around', async () => {
    const turned = await turnPdfPages(await makePdf(2, [270, 90]), [90, 270])
    expect(await readTurns(turned)).toEqual([0, 0])
  })

  it('returns the same file when nothing was turned', async () => {
    const file = await makePdf(2)
    expect(await turnPdfPages(file, [0, 0])).toBe(file)
    expect(await applyTurns(file, [0, 360])).toBe(file)
  })

  it('refuses a file that is not a readable PDF', async () => {
    const bad = new File(['not a pdf'], 'bad.pdf', { type: 'application/pdf' })
    await expect(turnPdfPages(bad, [90])).rejects.toBeTruthy()
  })
})

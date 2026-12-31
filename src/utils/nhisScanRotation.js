// Turning scanned pages the right way up before they are attached.
// pdf-lib is loaded only when a PDF is opened on the Attach Scans screen, so nothing else gets heavier.

export const normalizeTurn = (value) => (((Number(value) || 0) % 360) + 360) % 360

export const hasTurns = (turns = []) => turns.some((turn) => normalizeTurn(turn) !== 0)

const isPdf = (file) =>
  String(file?.type || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(String(file?.name || ''))

export const isPdfFile = isPdf

const loadPdf = async (file) => {
  const { PDFDocument } = await import('pdf-lib')
  return PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
}

// How many pages the scan has (0 when it is not a PDF this tool can open).
export const getPdfPageCount = async (file) => {
  if (!isPdf(file)) return 0
  const doc = await loadPdf(file)
  return doc.getPageCount()
}

// Returns a new file with each page turned clockwise by turns[i] degrees. The name and type are kept.
export const turnPdfPages = async (file, turns = []) => {
  if (!hasTurns(turns)) return file
  const { PDFDocument, degrees } = await import('pdf-lib')
  const doc = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
  doc.getPages().forEach((page, index) => {
    const extra = normalizeTurn(turns[index])
    if (extra) page.setRotation(degrees(normalizeTurn(page.getRotation().angle + extra)))
  })
  const bytes = await doc.save()
  return new File([bytes], file.name, { type: 'application/pdf', lastModified: file.lastModified })
}

// Pictures (JPEG/PNG) are redrawn turned.
export const turnImage = async (file, turn) => {
  const angle = normalizeTurn(turn)
  if (!angle) return file
  const bitmap = await createImageBitmap(file)
  const sideways = angle === 90 || angle === 270
  const canvas = document.createElement('canvas')
  canvas.width = sideways ? bitmap.height : bitmap.width
  canvas.height = sideways ? bitmap.width : bitmap.height
  const context = canvas.getContext('2d')
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate((angle * Math.PI) / 180)
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2)
  bitmap.close?.()
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('Could not turn the picture.'))), type, 0.92)
  )
  return new File([blob], file.name, { type, lastModified: file.lastModified })
}

// One call for the page: `turns` has one entry per PDF page, or one entry for a picture.
export const applyTurns = async (file, turns = []) =>
  isPdf(file) ? turnPdfPages(file, turns) : turnImage(file, turns[0] || 0)

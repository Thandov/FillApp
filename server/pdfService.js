import { PDFDocument, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// Fixed path: form lives in Forms/ folder (e.g. MICT form)
const FORM_PATH = path.join(ROOT, 'Forms', '2026 MICT Internship Agreement.pdf');
const OUTPUT_DIR = path.join(ROOT, 'output');

/**
 * PDF coordinate system: pdf-lib uses bottom-left origin.
 * Frontend sends coordinates in top-left origin (typical canvas/screen).
 * We receive from frontend: { x, y, width, height } in display coords (top-left).
 * We need page height to convert: pdfY = pageHeight - y - height
 */
function ensureOutputDir() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }
}

/**
 * Get raw bytes of the blank form PDF (for frontend to load via URL or for cloning).
 */
export function getFormPath() {
  return FORM_PATH;
}

/**
 * Get form as buffer (for backend PDF generation).
 */
export function getFormBuffer() {
  return fs.readFileSync(FORM_PATH);
}

/**
 * Convert frontend (top-left) coords to pdf-lib (bottom-left) coords.
 * @param {number} pageHeight - PDF page height in points
 * @param {number} x - left (same in both)
 * @param {number} y - top in display coords
 * @param {number} height - field height
 */
export function toPdfCoords(pageHeight, x, y, height) {
  const pdfY = pageHeight - y - height;
  return { x, y: pdfY };
}

/**
 * Generate one filled PDF per data row.
 * @param {Array<{ id: string, page: number, x: number, y: number, width: number, height: number, label: string, type: string }>} fields
 * @param {Array<{ fieldId: string, excelColumn: string }>} mappings
 * @param {any[][]} rows - each row is array of values aligned with column index
 * @param {string[]} headers - column headers; index in row matches index in headers
 */
export async function generatePdfs(fields, mappings, rows, headers) {
  ensureOutputDir();
  const formBytes = getFormBuffer();
  const results = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const pdfDoc = await PDFDocument.load(formBytes);
    const pages = pdfDoc.getPages();

    for (const mapping of mappings) {
      const field = fields.find((f) => f.id === mapping.fieldId);
      if (!field) continue;

      // Support single column (excelColumn) or combined columns (excelColumns + separator)
      const columns = mapping.excelColumns?.length
        ? mapping.excelColumns
        : mapping.excelColumn
          ? [mapping.excelColumn]
          : [];
      const separator = mapping.separator != null ? String(mapping.separator) : ' ';
      const findHeaderIndex = (col) => {
        const c = String(col).trim();
        if (!c) return -1;
        const i = headers.findIndex((h) => String(h).trim() === c);
        return i >= 0 ? i : headers.indexOf(col);
      };
      const parts = columns
        .map((col) => {
          const idx = findHeaderIndex(col);
          return idx >= 0 ? row[idx] : null;
        })
        .filter((v) => v != null && String(v).trim() !== '')
        .map((v) => String(v).trim());
      const str = parts.join(separator);

      const page = pages[field.page - 1];
      if (!page) continue;

      const pageHeight = page.getHeight();
      const { x, y: pdfY } = toPdfCoords(pageHeight, field.x, field.y, field.height);

      switch (field.type) {
        case 'checkbox':
          // Draw a simple X or check for checkbox when value is truthy
          if (str && str.toLowerCase() !== 'no' && str.toLowerCase() !== '0' && str !== '') {
            // pdf-lib doesn't have checkbox widget; we draw text "X" in the box
            page.drawText('X', {
              x: x + 2,
              y: pdfY + field.height / 2 - 6,
              size: 10,
            });
          }
          break;
        case 'radio':
          if (str) {
            page.drawText('•', {
              x: x + field.width / 2 - 3,
              y: pdfY + field.height / 2 - 6,
              size: 10,
            });
          }
          break;
        case 'grid': {
          const direction = field.gridDirection || 'horizontal';
          const n = Math.max(1, Math.min(99, Number(field.gridBlocks) || 11));
          const lineThickness = 0.5;
          const gray = rgb(0.7, 0.7, 0.7);
          const topPdfY = pageHeight - field.y - field.height;
          const bottomPdfY = pageHeight - field.y;

          if (direction === 'vertical') {
            // Vertical grid: one line per row (e.g. address). Row 0 = top of field in PDF (highest y).
            const cellHeight = field.height / n;
            const lines = String(str).split(/\r?\n/).map((s) => s.trim()).slice(0, n);
            const fontSize = Math.min(10, Math.max(6, cellHeight - 2));
            const topOfFieldPdfY = pageHeight - field.y; // top edge of field
            for (let i = 0; i < n; i++) {
              const rowTopPdfY = topOfFieldPdfY - i * cellHeight;
              const rowBottomPdfY = rowTopPdfY - cellHeight;
              const linePdfY = rowBottomPdfY + (cellHeight - fontSize) / 2;
              if (i > 0) {
                page.drawLine({
                  start: { x: field.x, y: rowTopPdfY },
                  end: { x: field.x + field.width, y: rowTopPdfY },
                  thickness: lineThickness,
                  color: gray,
                });
              }
              if (lines[i]) {
                page.drawText(lines[i], {
                  x: field.x + 2,
                  y: linePdfY,
                  size: fontSize,
                });
              }
            }
            break;
          }

          // Horizontal grid: one char per box (e.g. ID number)
          const cellWidth = field.width / n;
          const fontSize = Math.min(10, Math.max(6, field.height - 2));
          const halfChar = fontSize * 0.3;
          const chars = String(str).replace(/\s/g, '').slice(0, n).padEnd(n, ' ').split('');
          const cellPdfY = pdfY + (field.height - fontSize) / 2;
          for (let i = 1; i < n; i++) {
            const lineX = field.x + i * cellWidth;
            page.drawLine({
              start: { x: lineX, y: topPdfY },
              end: { x: lineX, y: bottomPdfY },
              thickness: lineThickness,
              color: gray,
            });
          }
          for (let i = 0; i < chars.length; i++) {
            const centerX = field.x + (i + 0.5) * cellWidth;
            const drawX = centerX - halfChar;
            if (chars[i] !== ' ') {
              page.drawText(chars[i], {
                x: drawX,
                y: cellPdfY,
                size: fontSize,
              });
            }
          }
          break;
        }
        case 'date':
        case 'number':
        case 'text':
        default: {
          if (!str) break;
          const fontSize = Math.min(10, Math.max(6, field.height - 2));
          const lineHeight = fontSize * 1.2;
          const maxLinesThatFit = Math.max(1, Math.floor(field.height / lineHeight));
          const approxCharWidth = fontSize * 0.5;
          const maxCharsPerLine = Math.max(1, Math.floor((field.width - 4) / approxCharWidth));

          if (maxLinesThatFit >= 2 && str.length > maxCharsPerLine) {
            // Multi-row highlight: fill left-to-right, wrap at right edge, then next row. Stay inside box.
            const lines = [];
            let remaining = str;
            while (remaining.length > 0 && lines.length < maxLinesThatFit) {
              let chunk = remaining.slice(0, maxCharsPerLine);
              const lastSpace = chunk.lastIndexOf(' ');
              if (remaining.length > maxCharsPerLine && lastSpace > maxCharsPerLine * 0.4) {
                chunk = chunk.slice(0, lastSpace + 1);
              }
              lines.push(chunk.trimEnd());
              remaining = remaining.slice(chunk.length).trimStart();
            }
            const topOfFieldPdfY = pdfY + field.height;
            for (let i = 0; i < lines.length; i++) {
              const linePdfY = topOfFieldPdfY - fontSize - i * lineHeight;
              page.drawText(lines[i], {
                x: x + 2,
                y: linePdfY,
                size: fontSize,
              });
            }
          } else {
            // Single line
            page.drawText(str, {
              x: x + 2,
              y: pdfY + (field.height - fontSize) / 2,
              size: fontSize,
            });
          }
          break;
        }
      }
    }

    const outPath = path.join(OUTPUT_DIR, `student_${i + 1}.pdf`);
    const pdfBytes = await pdfDoc.save();
    fs.writeFileSync(outPath, pdfBytes);
    results.push(outPath);
    console.log(`Generated: ${outPath}`);
  }

  console.log(`Generated ${results.length} PDF(s).`);
  return results;
}

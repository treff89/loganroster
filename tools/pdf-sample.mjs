import pdfLib from 'pdf-lib';
const { PDFDocument, StandardFonts, rgb } = pdfLib;
import { buildPdf } from '../js/lib/export-pdf.js';
import { sampleData } from '../tests/sample.js';
import { writeFileSync } from 'fs';
const bytes = await buildPdf({ PDFDocument, StandardFonts, rgb }, sampleData());
writeFileSync('/tmp/claude-1000/s/262470353654/scratchpad/col.pdf', bytes);

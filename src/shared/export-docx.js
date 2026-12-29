/**
 * Native Microsoft Word (.docx / OOXML) Quiz Exporter.
 * Builds a genuine, styled .docx document directly in the browser with:
 * - Embedded masked figures (labeled a, b, c, d... with cover masks applied)
 * - CC attribution captions
 * - Fill-in-the-blank lines (and optional Word Bank)
 * - Standard MCQ, Short-Answer, and Matching questions
 * - Optional separate Instructor Answer Key page at the end
 */

import { renderMaskedFigurePng } from './export-figure.js';
import { shuffleArray } from './random.js';
import { resolveAttribution } from './schema.js';
import { buildZipBlob } from './zip.js';

const EMU_PER_INCH = 914400;

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wPara(runsXml, { spaceBefore = 0, spaceAfter = 120, indentLeft = 0, keepNext = false, pageBreakBefore = false, borderBottom = false } = {}) {
  const pPr = [];
  if (pageBreakBefore) pPr.push('<w:pageBreakBefore/>');
  if (keepNext) pPr.push('<w:keepNext/>');
  if (borderBottom) {
    pPr.push('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="CBD5E1"/></w:pBdr>');
  }
  pPr.push(`<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}"/>`);
  if (indentLeft > 0) pPr.push(`<w:ind w:left="${indentLeft}"/>`);
  return `<w:p><w:pPr>${pPr.join('')}</w:pPr>${runsXml}</w:p>`;
}

function wRun(text, { bold = false, italic = false, sizeHalfPt = 22, color = '1E293B' } = {}) {
  const rPr = [
    '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>',
    `<w:sz w:val="${sizeHalfPt}"/>`,
    `<w:szCs w:val="${sizeHalfPt}"/>`,
    `<w:color w:val="${color}"/>`,
  ];
  if (bold) rPr.push('<w:b/>');
  if (italic) rPr.push('<w:i/>');
  return `<w:r><w:rPr>${rPr.join('')}</w:rPr><w:t xml:space="preserve">${escXml(text)}</w:t></w:r>`;
}

function wDrawingRun({ relId, docPrId, name, cx, cy }) {
  return `
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="${cx}" cy="${cy}"/>
          <wp:docPr id="${docPrId}" name="${escXml(name)}"/>
          <wp:cNvGraphicFramePr>
            <a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>
          </wp:cNvGraphicFramePr>
          <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:nvPicPr>
                  <pic:cNvPr id="${docPrId}" name="${escXml(name)}"/>
                  <pic:cNvPicPr/>
                </pic:nvPicPr>
                <pic:blipFill>
                  <a:blip r:embed="${relId}"/>
                  <a:stretch><a:fillRect/></a:stretch>
                </pic:blipFill>
                <pic:spPr>
                  <a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
                  <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                </pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>`;
}

export async function exportQuizToDocx({
  course,
  quiz,
  resolveImageUrl,
  groupDuplicates = true,
  includeWordBank = false,
  includeAnswerKey = true,
  onProgress = null,
}) {
  const bodyParts = [];
  const answerKeyParts = [];
  const mediaFiles = []; // { name, relId, data }
  let relCounter = 1;
  let docPrId = 1;

  // Title Header Block
  const courseHeader = [course?.code, course?.title].filter(Boolean).join(' — ');
  if (courseHeader) {
    bodyParts.push(wPara(wRun(courseHeader, { bold: true, sizeHalfPt: 20, color: '0F6277' }), { spaceAfter: 40 }));
  }
  bodyParts.push(wPara(wRun(quiz.title || 'Course Quiz', { bold: true, sizeHalfPt: 34, color: '131C26' }), { spaceAfter: 80 }));
  if (quiz.description) {
    bodyParts.push(wPara(wRun(quiz.description, { italic: true, sizeHalfPt: 21, color: '5A6B7D' }), { spaceAfter: 120 }));
  }
  bodyParts.push(
    wPara(
      wRun('Name: ____________________________________    Date: ____________________', { sizeHalfPt: 21, color: '334155' }),
      { spaceBefore: 60, spaceAfter: 200, borderBottom: true }
    )
  );

  const items = quiz.items || [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const qNum = idx + 1;
    if (onProgress) onProgress(`Formatting item ${qNum} of ${items.length}…`);

    if (item.type === 'figure') {
      const figTitle = item.title ? `${qNum}. ${item.title}` : `${qNum}. Figure Labeling`;
      bodyParts.push(wPara(wRun(figTitle, { bold: true, sizeHalfPt: 24, color: '131C26' }), { spaceBefore: 160, spaceAfter: 60, keepNext: true }));
      bodyParts.push(
        wPara(
          wRun(item.prompt || 'Identify each lettered structure on the figure below.', { sizeHalfPt: 22 }),
          { spaceAfter: 100, keepNext: true }
        )
      );

      let rendered = null;
      if (item.image) {
        const imgUrl = await resolveImageUrl(item.image);
        rendered = await renderMaskedFigurePng(item, imgUrl, { groupDuplicates, maxWidth: 1400 });

        const relId = `rId${relCounter++}`;
        const mediaName = `fig${mediaFiles.length + 1}.png`;
        mediaFiles.push({ name: mediaName, relId, data: rendered.pngBytes });

        // Fit inside 6.2 in wide x 4.5 in tall preserving aspect ratio
        const maxWIn = 6.2;
        const maxHIn = 4.5;
        const aspect = rendered.width / Math.max(1, rendered.height);
        let drawWIn = maxWIn;
        let drawHIn = drawWIn / aspect;
        if (drawHIn > maxHIn) {
          drawHIn = maxHIn;
          drawWIn = drawHIn * aspect;
        }
        const cx = Math.round(drawWIn * EMU_PER_INCH);
        const cy = Math.round(drawHIn * EMU_PER_INCH);

        bodyParts.push(
          wPara(wDrawingRun({ relId, docPrId: docPrId++, name: mediaName, cx, cy }), { spaceAfter: 60 })
        );
      }

      // CC Attribution line
      const attr = resolveAttribution(item.attribution, course?.attributionPresets || []);
      if (attr.hasAny) {
        const creditText = [attr.figureTitle, attr.citation, attr.license ? `(${attr.license})` : '']
          .filter(Boolean)
          .join(' — ');
        bodyParts.push(wPara(wRun(`Figure credit: ${creditText}`, { italic: true, sizeHalfPt: 17, color: '64748B' }), { spaceAfter: 100 }));
      }

      const callouts = rendered?.callouts || [];
      if (includeWordBank && callouts.length > 0) {
        const bankText = shuffleArray(callouts.map((c) => c.text)).join('   •   ');
        bodyParts.push(
          wPara(
            wRun('Word Bank: ', { bold: true, sizeHalfPt: 20, color: '0F6277' }) +
              wRun(bankText, { sizeHalfPt: 20, color: '1E293B' }),
            { spaceBefore: 40, spaceAfter: 120, indentLeft: 180 }
          )
        );
      }

      // Fill-in-the-blank lines (2 per row if many labels, or clean single lines)
      for (let i = 0; i < callouts.length; i += 2) {
        const left = callouts[i];
        const right = callouts[i + 1];
        const leftRun =
          wRun(`${left.letter}. `, { bold: true, sizeHalfPt: 22 }) +
          wRun('____________________________', { sizeHalfPt: 22, color: '64748B' });
        const rightRun = right
          ? wRun(`      ${right.letter}. `, { bold: true, sizeHalfPt: 22 }) +
            wRun('____________________________', { sizeHalfPt: 22, color: '64748B' })
          : '';
        bodyParts.push(wPara(leftRun + rightRun, { spaceAfter: 100, indentLeft: 240 }));
      }

      // Answer key section for this figure
      answerKeyParts.push(wPara(wRun(`${qNum}. ${item.title || 'Figure Labeling'}`, { bold: true, sizeHalfPt: 22 }), { spaceBefore: 120, spaceAfter: 40 }));
      for (const c of callouts) {
        const aliasNote = c.aliases?.length ? `  (also accepted: ${c.aliases.join(', ')})` : '';
        answerKeyParts.push(
          wPara(
            wRun(`${c.letter}. `, { bold: true, sizeHalfPt: 20 }) +
              wRun(c.text, { sizeHalfPt: 20 }) +
              (aliasNote ? wRun(aliasNote, { italic: true, sizeHalfPt: 19, color: '64748B' }) : ''),
            { spaceAfter: 40, indentLeft: 320 }
          )
        );
      }
      continue;
    }

    if (item.type === 'mcq') {
      bodyParts.push(wPara(wRun(`${qNum}. ${item.prompt || ''}`, { bold: true, sizeHalfPt: 22 }), { spaceBefore: 160, spaceAfter: 80, keepNext: true }));
      const opts = item.shuffleOptions !== false ? shuffleArray(item.options || []) : [...(item.options || [])];
      let correctLetter = 'A';
      let correctText = '';

      opts.forEach((opt, oIdx) => {
        const letter = String.fromCharCode(65 + oIdx);
        if (opt.id === item.correctOptionId) {
          correctLetter = letter;
          correctText = opt.text;
        }
        bodyParts.push(
          wPara(
            wRun(`${letter}. `, { bold: true, sizeHalfPt: 21 }) + wRun(opt.text, { sizeHalfPt: 21 }),
            { spaceAfter: 60, indentLeft: 360 }
          )
        );
      });

      answerKeyParts.push(
        wPara(
          wRun(`${qNum}. `, { bold: true, sizeHalfPt: 20 }) +
            wRun(`${correctLetter} — ${correctText}`, { sizeHalfPt: 20 }) +
            (item.explanation ? wRun(`  (${item.explanation})`, { italic: true, sizeHalfPt: 19, color: '64748B' }) : ''),
          { spaceBefore: 60, spaceAfter: 40 }
        )
      );
      continue;
    }

    if (item.type === 'short-answer') {
      bodyParts.push(wPara(wRun(`${qNum}. ${item.prompt || ''}`, { bold: true, sizeHalfPt: 22 }), { spaceBefore: 160, spaceAfter: 100, keepNext: true }));
      bodyParts.push(
        wPara(wRun('Answer: ____________________________________________________', { sizeHalfPt: 21, color: '64748B' }), { spaceAfter: 140, indentLeft: 240 })
      );

      const aliasNote = item.aliases?.length ? `  (also accepted: ${item.aliases.join(', ')})` : '';
      answerKeyParts.push(
        wPara(
          wRun(`${qNum}. `, { bold: true, sizeHalfPt: 20 }) +
            wRun(item.answer || '', { sizeHalfPt: 20 }) +
            (aliasNote ? wRun(aliasNote, { italic: true, sizeHalfPt: 19, color: '64748B' }) : ''),
          { spaceBefore: 60, spaceAfter: 40 }
        )
      );
      continue;
    }

    if (item.type === 'matching') {
      bodyParts.push(wPara(wRun(`${qNum}. ${item.prompt || 'Match each term with its correct description.'}`, { bold: true, sizeHalfPt: 22 }), { spaceBefore: 160, spaceAfter: 80, keepNext: true }));
      const pairs = item.pairs || [];
      const shuffledDefs = shuffleArray(pairs.map((p) => p.definition));
      const defLetterMap = new Map();
      shuffledDefs.forEach((d, i) => defLetterMap.set(d, String.fromCharCode(65 + i)));

      bodyParts.push(wPara(wRun('Terms:', { bold: true, sizeHalfPt: 20, color: '0F6277' }), { spaceAfter: 40, indentLeft: 200 }));
      pairs.forEach((p, i) => {
        bodyParts.push(
          wPara(
            wRun(`_____  ${i + 1}. ${p.term}`, { sizeHalfPt: 21 }),
            { spaceAfter: 50, indentLeft: 320 }
          )
        );
      });

      bodyParts.push(wPara(wRun('Choices:', { bold: true, sizeHalfPt: 20, color: '0F6277' }), { spaceBefore: 60, spaceAfter: 40, indentLeft: 200 }));
      shuffledDefs.forEach((def, i) => {
        const letter = String.fromCharCode(65 + i);
        bodyParts.push(
          wPara(
            wRun(`${letter}. `, { bold: true, sizeHalfPt: 21 }) + wRun(def, { sizeHalfPt: 21 }),
            { spaceAfter: 50, indentLeft: 320 }
          )
        );
      });

      const keyPairs = pairs.map((p) => `${p.term} → ${defLetterMap.get(p.definition)}`).join('; ');
      answerKeyParts.push(
        wPara(wRun(`${qNum}. `, { bold: true, sizeHalfPt: 20 }) + wRun(keyPairs, { sizeHalfPt: 20 }), { spaceBefore: 60, spaceAfter: 40 })
      );
    }
  }

  // Optional Answer Key starting on a new page
  if (includeAnswerKey && answerKeyParts.length) {
    bodyParts.push(
      wPara(wRun(`Instructor Answer Key — ${quiz.title || 'Quiz'}`, { bold: true, sizeHalfPt: 28, color: '0F6277' }), {
        pageBreakBefore: true,
        spaceAfter: 140,
        borderBottom: true,
      })
    );
    bodyParts.push(...answerKeyParts);
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${mediaFiles
    .map(
      (m) =>
        `<Relationship Id="${m.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`
    )
    .join('\n  ')}
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const files = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/_rels/document.xml.rels', data: docRelsXml },
    ...mediaFiles.map((m) => ({ name: `word/media/${m.name}`, data: m.data })),
  ];

  return buildZipBlob(
    files,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
}

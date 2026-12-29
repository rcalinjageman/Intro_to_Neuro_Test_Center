/**
 * Native Canvas LMS QTI 1.2 (.zip) Exporter.
 * Imports directly into Canvas via:
 *   Course Settings -> Import Course Content -> QTI .zip file
 *
 * Features:
 * - Renders clean masked PNG figures labeled a, b, c, d... (with Cover Masks applied)
 * - Embeds figures cleanly via $IMS-CC-FILEBASE$/images/... declared in imsmanifest.xml
 * - Exports figures as Canvas `fill_in_multiple_blanks_question` (default) OR `multiple_dropdowns_question`
 * - Populates multiple accepted answers per blank (canonical + aliases + safe misspellings + optional AI misspellings)
 * - Exports MCQ (respecting shuffleOptions), Short Answer (with multiple accepted answers), and Matching
 */

import { generateAcceptedAnswers } from './export-answers.js';
import { renderMaskedFigurePng } from './export-figure.js';
import { resolveAttribution, slugify } from './schema.js';
import { buildZipBlob } from './zip.js';

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escHtml(str) {
  return escXml(str).replace(/\n/g, '<br/>');
}

export async function exportQuizToCanvasQti({
  course,
  quiz,
  resolveImageUrl,
  figureFormat = 'fill_in_multiple_blanks', // 'fill_in_multiple_blanks' | 'multiple_dropdowns'
  quizType = 'practice_quiz',               // 'practice_quiz' | 'assignment'
  groupDuplicates = true,
  includeMisspellings = true,
  aiMisspellingsMap = {},                   // term.toLowerCase() -> string[]
  onProgress = null,
}) {
  const assessmentId = `g_${slugify(quiz.id || quiz.title || 'quiz', 'quiz').replace(/-/g, '_')}_${Date.now().toString(36)}`;
  const metaResourceId = `${assessmentId}_meta`;
  const imageFiles = []; // { filename, path, data }
  const qtiItemsXml = [];
  let totalPoints = 0;

  const items = quiz.items || [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const itemIdent = `${assessmentId}_q${idx + 1}`;
    if (onProgress) onProgress(`Packaging Canvas item ${idx + 1} of ${items.length}…`);

    if (item.type === 'figure') {
      let imgTagHtml = '';
      let callouts = [];

      if (item.image) {
        const imgUrl = await resolveImageUrl(item.image);
        const rendered = await renderMaskedFigurePng(item, imgUrl, { groupDuplicates, maxWidth: 1400 });
        callouts = rendered.callouts;

        const filename = `fig_${idx + 1}_${slugify(item.title || 'figure', 'fig')}.png`;
        const relPath = `images/${filename}`;
        imageFiles.push({ filename, path: relPath, data: rendered.pngBytes });

        imgTagHtml = `<p><img src="$IMS-CC-FILEBASE$/${escXml(relPath)}" alt="${escHtml(item.title || 'Course figure')}" style="max-width:100%;height:auto;border:1px solid #d7e0ea;border-radius:6px;background:#ffffff;"/></p>`;
      }

      if (!callouts.length) continue;

      const attr = resolveAttribution(item.attribution, course?.attributionPresets || []);
      const attrHtml = attr.hasAny
        ? `<p style="font-size:0.85em;color:#5a6b7d;"><em>Figure credit: ${escHtml([attr.figureTitle, attr.citation, attr.license ? `(${attr.license})` : ''].filter(Boolean).join(' — '))}</em></p>`
        : '';

      const blanksHtml = callouts
        .map((c) => `<p><strong>${escHtml(c.letter)}.</strong> [${escHtml(c.letter)}]</p>`)
        .join('\n');

      const promptHtml = [
        `<p><strong>${escHtml(item.title || 'Figure Labeling')}</strong></p>`,
        `<p>${escHtml(item.prompt || 'Identify each lettered structure on the figure.')}</p>`,
        imgTagHtml,
        attrHtml,
        blanksHtml,
      ].join('\n');

      const points = callouts.length; // 1 point per lettered structure
      totalPoints += points;
      const perBlankScore = (100 / callouts.length).toFixed(4);

      if (figureFormat === 'multiple_dropdowns') {
        // Canvas multiple_dropdowns_question: each blank gets dropdown of all structure names
        const uniqueTerms = Array.from(new Set(callouts.map((c) => c.text)));
        const responseLids = [];
        const respConditions = [];

        for (const c of callouts) {
          const respId = `response_${c.letter}`;
          let correctChoiceIdent = '';
          const labelsXml = uniqueTerms
            .map((term, tIdx) => {
              const cid = `${itemIdent}_${c.letter}_opt_${tIdx + 1}`;
              if (term === c.text) correctChoiceIdent = cid;
              return `<response_label ident="${cid}"><material><mattext texttype="text/plain">${escXml(term)}</mattext></material></response_label>`;
            })
            .join('\n');

          responseLids.push(`
          <response_lid ident="${respId}">
            <material><mattext>${escXml(c.letter)}</mattext></material>
            <render_choice>
              ${labelsXml}
            </render_choice>
          </response_lid>`);

          respConditions.push(`
          <respcondition continue="Yes">
            <conditionvar>
              <varequal respident="${respId}">${correctChoiceIdent}</varequal>
            </conditionvar>
            <setvar varname="SCORE" action="Add">${perBlankScore}</setvar>
          </respcondition>`);
        }

        qtiItemsXml.push(
          buildQtiItemShell({
            ident: itemIdent,
            title: item.title || `Figure ${idx + 1}`,
            questionType: 'multiple_dropdowns_question',
            points,
            promptHtml,
            responsesXml: responseLids.join('\n'),
            resprocessingXml: respConditions.join('\n'),
          })
        );
      } else {
        // Default: Canvas fill_in_multiple_blanks_question with aliases + common misspellings
        const responseLids = [];
        const respConditions = [];

        for (const c of callouts) {
          const respId = `response_${c.letter}`;
          const aiList = aiMisspellingsMap[String(c.text || '').toLowerCase().trim()] || [];
          const accepted = generateAcceptedAnswers(c.text, c.aliases || [], {
            includeMisspellings,
            aiMisspellings: aiList,
            maxVariants: 20,
          });

          const choiceIdents = [];
          const labelsXml = accepted
            .map((ans, aIdx) => {
              const cid = `${itemIdent}_${c.letter}_ans_${aIdx + 1}`;
              choiceIdents.push(cid);
              return `<response_label ident="${cid}"><material><mattext texttype="text/plain">${escXml(ans)}</mattext></material></response_label>`;
            })
            .join('\n');

          responseLids.push(`
          <response_lid ident="${respId}">
            <material><mattext>${escXml(c.letter)}</mattext></material>
            <render_choice>
              ${labelsXml}
            </render_choice>
          </response_lid>`);

          const condInner =
            choiceIdents.length === 1
              ? `<varequal respident="${respId}">${choiceIdents[0]}</varequal>`
              : `<or>${choiceIdents.map((cid) => `<varequal respident="${respId}">${cid}</varequal>`).join('')}</or>`;

          respConditions.push(`
          <respcondition continue="Yes">
            <conditionvar>${condInner}</conditionvar>
            <setvar varname="SCORE" action="Add">${perBlankScore}</setvar>
          </respcondition>`);
        }

        qtiItemsXml.push(
          buildQtiItemShell({
            ident: itemIdent,
            title: item.title || `Figure ${idx + 1}`,
            questionType: 'fill_in_multiple_blanks_question',
            points,
            promptHtml,
            responsesXml: responseLids.join('\n'),
            resprocessingXml: respConditions.join('\n'),
          })
        );
      }
      continue;
    }

    if (item.type === 'mcq') {
      const points = 1;
      totalPoints += points;
      const opts = item.options || [];
      const shuffleAttr = item.shuffleOptions !== false ? 'Yes' : 'No';
      const correctOpt = opts.find((o) => o.id === item.correctOptionId) || opts[0];
      const correctIdent = `${itemIdent}_${slugify(correctOpt?.id || 'opt1', 'opt1')}`;

      const labelsXml = opts
        .map((opt) => {
          const oid = `${itemIdent}_${slugify(opt.id, 'opt')}`;
          return `<response_label ident="${oid}"><material><mattext texttype="text/plain">${escXml(opt.text)}</mattext></material></response_label>`;
        })
        .join('\n');

      const responsesXml = `
        <response_lid ident="response1" rcardinality="Single">
          <render_choice shuffle="${shuffleAttr}">
            ${labelsXml}
          </render_choice>
        </response_lid>`;

      const resprocessingXml = `
        <respcondition continue="No">
          <conditionvar>
            <varequal respident="response1">${correctIdent}</varequal>
          </conditionvar>
          <setvar action="Set" varname="SCORE">100</setvar>
        </respcondition>`;

      qtiItemsXml.push(
        buildQtiItemShell({
          ident: itemIdent,
          title: `Question ${idx + 1}`,
          questionType: 'multiple_choice_question',
          points,
          promptHtml: `<p>${escHtml(item.prompt || '')}</p>`,
          responsesXml,
          resprocessingXml,
          generalFeedback: item.explanation || '',
        })
      );
      continue;
    }

    if (item.type === 'short-answer') {
      const points = 1;
      totalPoints += points;
      const aiList = aiMisspellingsMap[String(item.answer || '').toLowerCase().trim()] || [];
      const accepted = generateAcceptedAnswers(item.answer || '', item.aliases || [], {
        includeMisspellings,
        aiMisspellings: aiList,
        maxVariants: 20,
      });

      const responsesXml = `
        <response_str ident="response1" rcardinality="Single">
          <render_fib>
            <response_label ident="answer1" rshuffle="No"/>
          </render_fib>
        </response_str>`;

      const varequals = accepted
        .map((ans) => `<varequal respident="response1" case="No">${escXml(ans)}</varequal>`)
        .join('\n');

      const resprocessingXml = `
        <respcondition continue="No">
          <conditionvar>
            ${accepted.length > 1 ? `<or>${varequals}</or>` : varequals}
          </conditionvar>
          <setvar action="Set" varname="SCORE">100</setvar>
        </respcondition>`;

      qtiItemsXml.push(
        buildQtiItemShell({
          ident: itemIdent,
          title: `Question ${idx + 1}`,
          questionType: 'short_answer_question',
          points,
          promptHtml: `<p>${escHtml(item.prompt || '')}</p>`,
          responsesXml,
          resprocessingXml,
          generalFeedback: item.explanation || '',
        })
      );
      continue;
    }

    if (item.type === 'matching' && Array.isArray(item.pairs) && item.pairs.length) {
      const points = item.pairs.length;
      totalPoints += points;
      const perPair = (100 / item.pairs.length).toFixed(4);
      const defs = item.pairs.map((p, dIdx) => ({
        ident: `${itemIdent}_def_${dIdx + 1}`,
        text: p.definition,
      }));

      const responseLids = [];
      const respConditions = [];

      item.pairs.forEach((p, pIdx) => {
        const respId = `response_${pIdx + 1}`;
        const labelsXml = defs
          .map((d) => `<response_label ident="${d.ident}"><material><mattext texttype="text/plain">${escXml(d.text)}</mattext></material></response_label>`)
          .join('\n');

        responseLids.push(`
          <response_lid ident="${respId}">
            <material><mattext texttype="text/plain">${escXml(p.term)}</mattext></material>
            <render_choice>
              ${labelsXml}
            </render_choice>
          </response_lid>`);

        respConditions.push(`
          <respcondition continue="Yes">
            <conditionvar>
              <varequal respident="${respId}">${defs[pIdx].ident}</varequal>
            </conditionvar>
            <setvar varname="SCORE" action="Add">${perPair}</setvar>
          </respcondition>`);
      });

      qtiItemsXml.push(
        buildQtiItemShell({
          ident: itemIdent,
          title: `Matching ${idx + 1}`,
          questionType: 'matching_question',
          points,
          promptHtml: `<p>${escHtml(item.prompt || 'Match each term with its correct description.')}</p>`,
          responsesXml: responseLids.join('\n'),
          resprocessingXml: respConditions.join('\n'),
          generalFeedback: item.explanation || '',
        })
      );
    }
  }

  const assessmentXml = `<?xml version="1.0" encoding="UTF-8"?>
<questestinterop xmlns="http://www.imsglobal.org/xsd/ims_qtiasiv1p2"
                 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                 xsi:schemaLocation="http://www.imsglobal.org/xsd/ims_qtiasiv1p2 http://www.imsglobal.org/xsd/ims_qtiasiv1p2p1.xsd">
  <assessment ident="${assessmentId}" title="${escXml(quiz.title || 'Course Quiz')}">
    <qtimetadata>
      <qtimetadatafield>
        <fieldlabel>cc_maxattempts</fieldlabel>
        <fieldentry>unlimited</fieldentry>
      </qtimetadatafield>
    </qtimetadata>
    <section ident="root_section">
      ${qtiItemsXml.join('\n      ')}
    </section>
  </assessment>
</questestinterop>`;

  const assessmentMetaXml = `<?xml version="1.0" encoding="UTF-8"?>
<quiz identifier="${assessmentId}" xmlns="http://canvas.instructure.com/xsd/cccv1p0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://canvas.instructure.com/xsd/cccv1p0 https://canvas.instructure.com/xsd/cccv1p0.xsd">
  <title>${escXml(quiz.title || 'Course Quiz')}</title>
  <description>${escXml(quiz.description ? `<p>${escHtml(quiz.description)}</p>` : '')}</description>
  <shuffle_answers>${quiz.shuffleQuestions !== false ? 'true' : 'false'}</shuffle_answers>
  <scoring_policy>keep_highest</scoring_policy>
  <quiz_type>${escXml(quizType)}</quiz_type>
  <points_possible>${totalPoints.toFixed(1)}</points_possible>
  <allowed_attempts>-1</allowed_attempts>
  <show_correct_answers>true</show_correct_answers>
  <one_question_at_a_time>false</one_question_at_a_time>
</quiz>`;

  const imageResourcesXml = imageFiles
    .map(
      (img, i) => `
    <resource identifier="${assessmentId}_img_${i + 1}" type="webcontent" href="${escXml(img.path)}">
      <file href="${escXml(img.path)}"/>
    </resource>`
    )
    .join('');

  const imageDepsXml = imageFiles
    .map((_, i) => `<dependency identifierref="${assessmentId}_img_${i + 1}"/>`)
    .join('\n      ');

  const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="man_${assessmentId}" xmlns="http://www.imsglobal.org/xsd/imsccv1p1/imscp_v1p1" xmlns:lom="http://ltsc.ieee.org/xsd/imsccv1p1/LOM/resource" xmlns:imsmd="http://www.imsglobal.org/xsd/imsmd_v1p2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.imsglobal.org/xsd/imsccv1p1/imscp_v1p1 http://www.imsglobal.org/xsd/imscp_v1p1.xsd">
  <metadata>
    <schema>IMS Content</schema>
    <schemaversion>1.1.3</schemaversion>
  </metadata>
  <organizations/>
  <resources>
    <resource identifier="${assessmentId}" type="imsqti_xmlv1p2">
      <file href="${assessmentId}/${assessmentId}.xml"/>
      <dependency identifierref="${metaResourceId}"/>
      ${imageDepsXml}
    </resource>
    <resource identifier="${metaResourceId}" type="associatedcontent/imscc_xmlv1p1/learning-application-resource" href="${assessmentId}/assessment_meta.xml">
      <file href="${assessmentId}/assessment_meta.xml"/>
    </resource>${imageResourcesXml}
  </resources>
</manifest>`;

  const files = [
    { name: 'imsmanifest.xml', data: manifestXml },
    { name: `${assessmentId}/${assessmentId}.xml`, data: assessmentXml },
    { name: `${assessmentId}/assessment_meta.xml`, data: assessmentMetaXml },
    ...imageFiles.map((img) => ({ name: img.path, data: img.data })),
  ];

  return buildZipBlob(files, 'application/zip');
}

function buildQtiItemShell({
  ident,
  title,
  questionType,
  points,
  promptHtml,
  responsesXml,
  resprocessingXml,
  generalFeedback = '',
}) {
  const feedbackXml = generalFeedback
    ? `<itemfeedback ident="general_fb"><flow_mat><material><mattext texttype="text/html">${escXml(`<p>${escHtml(generalFeedback)}</p>`)}</mattext></material></flow_mat></itemfeedback>`
    : '';

  return `<item ident="${ident}" title="${escXml(title)}">
        <itemmetadata>
          <qtimetadata>
            <qtimetadatafield>
              <fieldlabel>question_type</fieldlabel>
              <fieldentry>${escXml(questionType)}</fieldentry>
            </qtimetadatafield>
            <qtimetadatafield>
              <fieldlabel>points_possible</fieldlabel>
              <fieldentry>${Number(points || 1).toFixed(1)}</fieldentry>
            </qtimetadatafield>
          </qtimetadata>
        </itemmetadata>
        <presentation>
          <material>
            <mattext texttype="text/html">${escXml(promptHtml)}</mattext>
          </material>
          ${responsesXml}
        </presentation>
        <resprocessing>
          <outcomes>
            <decvar maxvalue="100" minvalue="0" varname="SCORE" vartype="Decimal"/>
          </outcomes>
          ${resprocessingXml}
        </resprocessing>
        ${feedbackXml}
      </item>`;
}

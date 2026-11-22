import fs from 'node:fs';
import path from 'node:path';
import {
  callDecisions,
  callGenerateJson,
  fileToDecisionMediaPart,
  fileToGenerateInlinePart,
  loadGeminiApiKey,
} from './lib/gemini-client.mjs';

function parseArgs(argv) {
  const opts = {
    type: null, // publication | patent | demo
    input: null,
    video: null,
    url: '',
    write: false,
    dryRun: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--type' && argv[i + 1]) opts.type = argv[++i];
    else if (a === '--input' && argv[i + 1]) opts.input = argv[++i];
    else if (a === '--video' && argv[i + 1]) opts.video = argv[++i];
    else if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--write') {
      opts.write = true;
      opts.dryRun = false;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
      opts.write = false;
    }
  }
  return opts;
}

function readInputSource(inputArg) {
  if (!inputArg) throw new Error('--input is required for publication/patent mode');
  const abs = path.resolve(inputArg);
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.pdf') {
      return {
        kind: 'pdf',
        part: fileToGenerateInlinePart(abs, 'application/pdf'),
        textForGate: null,
      };
    }
    const text = fs.readFileSync(abs, 'utf8');
    return { kind: 'text', part: { text }, textForGate: text };
  }
  return { kind: 'text', part: { text: inputArg }, textForGate: inputArg };
}

function stripEmDashes(value) {
  if (typeof value === 'string') return value.replace(/\s*\u2014\s*/g, ', ').replace(/&mdash;/gi, ', ');
  if (Array.isArray(value)) return value.map(stripEmDashes);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripEmDashes(v);
    return out;
  }
  return value;
}

async function handlePublication({ apiKey, opts, usageLog }) {
  const src = readInputSource(opts.input);
  const pubPath = path.resolve('src/content/data/publications.json');
  const existing = JSON.parse(fs.readFileSync(pubPath, 'utf8'));
  const nextOrder = existing.reduce((m, r) => Math.max(m, r.order || 0), 0) + 1;
  const nextId = `pub-${String(nextOrder).padStart(2, '0')}`;

  const { data, usage } = await callGenerateJson({
    apiKey,
    model: 'gemini-3.5-flash-lite',
    temperature: 0.1,
    responseSchema: {
      type: 'OBJECT',
      required: ['badge', 'year', 'venue', 'venueHtml', 'titleHtml', 'authorsHtml', 'metaNote', 'links', 'rawSourceSnippet'],
      properties: {
        badge: { type: 'STRING' },
        frontierBadge: { type: 'STRING', nullable: true },
        year: { type: 'INTEGER' },
        venue: { type: 'STRING' },
        venueHtml: { type: 'STRING' },
        titleHtml: { type: 'STRING' },
        authorsHtml: { type: 'STRING' },
        metaNote: { type: 'STRING' },
        rawSourceSnippet: { type: 'STRING' },
        links: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['label', 'url'],
            properties: {
              label: { type: 'STRING' },
              url: { type: 'STRING' },
            },
          },
        },
      },
    },
    systemInstruction: [
      'Extract a structured academic publication record matching the JSON schema.',
      'Rules: Keep the paper title and author names 100% VERBATIM from the source (never paraphrase or rewrite published titles). Bold Minsu Chang / M. Chang in authorsHtml with <strong>...</strong>. Zero em-dashes.',
    ].join('\n'),
    contents: [{ parts: [{ text: 'Extract publication JSON from this source:' }, src.part] }],
  });
  usageLog.push(usage);

  const sourceForGate = src.textForGate || data.rawSourceSnippet || '';
  const decision = await callDecisions({
    apiKey,
    input: `SOURCE:\n${sourceForGate}\n\nEXTRACTED:\n${JSON.stringify(data, null, 2)}`,
    questions: {
      is_frontier_venue: {
        type: 'noul',
        instructions:
          'Is this published at a flagship peer-reviewed robotics/AI conference or Q1 IEEE/Nature/Science journal (e.g., IEEE ICRA, IEEE/RSJ IROS, RSS, CoRL, IEEE T-RO, IEEE TNSRE, RA-L)?',
      },
      citation_verbatim_preserved: {
        type: 'noul',
        instructions:
          'Does extracted titleHtml preserve the exact verbatim published title from SOURCE without paraphrasing or dropping words?',
      },
    },
  });
  usageLog.push(decision.usage);

  const frontier = (decision.answers.is_frontier_venue?.noul ?? 0) >= 0.7;
  const verbatimProb = decision.answers.citation_verbatim_preserved?.noul ?? 1;

  const entry = stripEmDashes({
    id: nextId,
    order: nextOrder,
    frontier,
    badge: data.badge || `PUB ${String(data.year || 2026).slice(-2)}`,
    frontierBadge: frontier ? data.frontierBadge || '★ Flagship Venue' : null,
    year: Number(data.year) || 2026,
    venue: data.venue || '',
    venueHtml: data.venueHtml || data.venue || '',
    titleHtml: data.titleHtml || '',
    authorsHtml: data.authorsHtml || '',
    metaNote: data.metaNote || (frontier ? data.frontierBadge || '' : ''),
    links: Array.isArray(data.links) ? data.links : [],
  });

  if (verbatimProb < 0.75) {
    console.warn(`[WARN] citation_verbatim_preserved=${verbatimProb.toFixed(3)} (< 0.75); verify titleHtml manually.`);
  }
  if (opts.write) {
    existing.push(entry);
    fs.writeFileSync(pubPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    console.log(`Appended ${entry.id} to ${pubPath}`);
  }
  return { entry, gate: { frontier, verbatimProb: Number(verbatimProb.toFixed(3)) } };
}

async function handlePatent({ apiKey, opts, usageLog }) {
  const src = readInputSource(opts.input);
  const patPath = path.resolve('src/content/data/patents.json');
  const existing = JSON.parse(fs.readFileSync(patPath, 'utf8'));
  const nextOrder = existing.reduce((m, r) => Math.max(m, r.order || 0), 0) + 1;
  const nextCode = `P${String(nextOrder).padStart(2, '0')}`;

  const { data, usage } = await callGenerateJson({
    apiKey,
    model: 'gemini-3.5-flash-lite',
    temperature: 0.1,
    responseSchema: {
      type: 'OBJECT',
      required: ['title', 'inventorsHtml', 'patentNumber', 'meta', 'rawSourceSnippet'],
      properties: {
        title: { type: 'STRING' },
        inventorsHtml: { type: 'STRING' },
        patentNumber: { type: 'STRING' },
        meta: { type: 'STRING' },
        url: { type: 'STRING', nullable: true },
        linkLabel: { type: 'STRING', nullable: true },
        rawSourceSnippet: { type: 'STRING' },
      },
    },
    systemInstruction: [
      'Extract a structured patent record matching the JSON schema.',
      'Rules: Keep patent title, numbers, and inventor names verbatim. Bold Minsu CHANG in inventorsHtml with <strong>...</strong>. Zero em-dashes.',
    ].join('\n'),
    contents: [{ parts: [{ text: 'Extract patent JSON from this source:' }, src.part] }],
  });
  usageLog.push(usage);

  const sourceForGate = src.textForGate || data.rawSourceSnippet || '';
  const decision = await callDecisions({
    apiKey,
    input: `SOURCE:\n${sourceForGate}\n\nEXTRACTED:\n${JSON.stringify(data, null, 2)}`,
    questions: {
      jurisdiction: {
        type: 'choice',
        instructions: 'Classify the patent jurisdiction.',
        criteria: {
          US: 'United States Patent or US Patent Application (USPTO)',
          KR: 'Republic of Korea Patent (KIPO / 10-xxxxxxx)',
        },
      },
      status: {
        type: 'choice',
        instructions: 'Classify whether this patent is granted/registered or a pending/published application.',
        criteria: {
          granted: 'Granted or registered patent (e.g., B2, Registered Patent)',
          application: 'Pending or published patent application (e.g., A1, Application No.)',
        },
      },
      citation_verbatim_preserved: {
        type: 'noul',
        instructions: 'Are the patent title and patent number preserved verbatim from SOURCE?',
      },
    },
  });
  usageLog.push(decision.usage);

  const jurisdiction = decision.answers.jurisdiction?.choice || 'US';
  const status = decision.answers.status?.choice || 'application';
  const verbatimProb = decision.answers.citation_verbatim_preserved?.noul ?? 1;

  const validUrl = [opts.url, data.url].find(
    (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())
  );
  const entry = stripEmDashes({
    id: nextCode,
    code: nextCode,
    order: nextOrder,
    jurisdiction,
    status,
    title: data.title || '',
    inventorsHtml: data.inventorsHtml || '',
    patentNumber: data.patentNumber || '',
    meta: data.meta || `${data.patentNumber || ''}`,
    ...(validUrl ? { url: validUrl.trim(), linkLabel: data.linkLabel || 'Google Patents ↗' } : {}),
  });

  if (opts.write) {
    existing.push(entry);
    fs.writeFileSync(patPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    console.log(`Appended ${entry.code} to ${patPath}`);
  }
  return {
    entry,
    gate: {
      jurisdiction,
      status,
      verbatimProb: Number(verbatimProb.toFixed(3)),
    },
  };
}

async function handleDemo({ apiKey, opts, usageLog }) {
  if (!opts.video) throw new Error('--video <path.mp4> is required for --type demo');
  const videoAbs = path.resolve(opts.video);
  const { data, usage } = await callGenerateJson({
    apiKey,
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'medium',
    temperature: 0.2,
    systemInstruction: [
      'Analyze this robotics/AI demo video and output JSON for the M9G portfolio:',
      '{ "title": "...", "alt": "...", "youtubeTimestamps": ["00:00 ...", ...], "descriptions": { "en": "...", "ko": "...", "ja": "...", "zh": "...", "es": "..." } }',
      'Rules: concise engineering prose (1-2 sentences per locale), zero em-dashes, zero clickbait/hype.',
    ].join('\n'),
    contents: [
      {
        parts: [
          { text: `Video URL (optional): ${opts.url || 'N/A'}. Summarize this engineering demo.` },
          fileToGenerateInlinePart(videoAbs, 'video/mp4'),
        ],
      },
    ],
  });
  usageLog.push(usage);
  const cleaned = stripEmDashes(data);

  const decision = await callDecisions({
    apiKey,
    input: [
      { type: 'text', text: `Title: ${cleaned.title}\nEN: ${cleaned.descriptions?.en || ''}` },
      fileToDecisionMediaPart(videoAbs, 'video/mp4'),
    ],
    questions: {
      video_matches_summary: {
        type: 'noul',
        instructions: 'Does the generated title and description accurately match what happens in the video?',
      },
      contains_ai_slop: {
        type: 'noul',
        instructions: 'Does the summary contain marketing puffery or unbacked hype?',
      },
    },
  });
  usageLog.push(decision.usage);

  return {
    entry: { url: opts.url || undefined, ...cleaned },
    gate: {
      videoMatch: Number((decision.answers.video_matches_summary?.noul ?? 1).toFixed(3)),
      slopProb: Number((decision.answers.contains_ai_slop?.noul ?? 0).toFixed(3)),
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!['publication', 'patent', 'demo'].includes(opts.type)) {
    console.error(
      'Usage:\n' +
        '  npm run enrich:archive -- --type publication --input "<citation or file.pdf>" [--dry-run | --write]\n' +
        '  npm run enrich:archive -- --type patent --input "<patent text or file.pdf>" [--dry-run | --write]\n' +
        '  npm run enrich:archive -- --type demo --video <demo.mp4> [--url <youtube-url>] [--dry-run]'
    );
    process.exit(1);
  }
  const apiKey = loadGeminiApiKey();
  const usageLog = [];
  let result;
  if (opts.type === 'publication') result = await handlePublication({ apiKey, opts, usageLog });
  else if (opts.type === 'patent') result = await handlePatent({ apiKey, opts, usageLog });
  else result = await handleDemo({ apiKey, opts, usageLog });

  const totalCost = usageLog.reduce((acc, u) => acc + u.costUsd, 0);
  console.log(
    `[enrich-archive:${opts.type}] calls=${usageLog.length} | est=$${totalCost.toFixed(5)} | gate=${JSON.stringify(result.gate)}`
  );
  console.log(JSON.stringify(result.entry, null, 2));
}

main().catch((err) => {
  console.error('[enrich-archive] ERROR:', err.message);
  process.exit(1);
});

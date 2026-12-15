import fs from 'node:fs';
import path from 'node:path';
import {
  callDecisions,
  callGenerateJson,
  fileToGenerateInlinePart,
  loadGeminiApiKey,
  runPool,
} from './lib/gemini-client.mjs';

const TARGET_LOCALES = ['ko', 'ja', 'zh', 'es'];
const LOCALE_NAMES = {
  ko: 'Korean (warm, clear robotics-mentor tone like planner-edu using natural ~합니다 / ~해 봅니다 phrasing, expanding key acronyms on first mention while preserving exact numbers and identifiers)',
  ja: 'Japanese (warm, clear robotics-mentor Japanese using natural です/ます technical prose while preserving exact numbers and identifiers)',
  zh: 'Simplified Chinese (clear, reader-friendly robotics engineering prose explaining intuition before formulas while preserving exact numbers and identifiers)',
  es: 'Spanish (clear, mentor-like robotics engineering prose explaining intuition before formulas while preserving exact numbers and identifiers)',
};

function parseArgs(argv) {
  const opts = {
    draft: null,
    retranslate: null,
    slug: null,
    reportId: null,
    order: null,
    topic: null,
    video: null,
    thumb: '/screenshots/blog6-fastsim-thumb-nanobanana.png',
    locales: TARGET_LOCALES,
    dryRun: false,
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--draft' && argv[i + 1]) opts.draft = argv[++i];
    else if (a === '--retranslate' && argv[i + 1]) opts.retranslate = argv[++i];
    else if (a === '--slug' && argv[i + 1]) opts.slug = argv[++i];
    else if (a === '--report-id' && argv[i + 1]) opts.reportId = argv[++i];
    else if (a === '--order' && argv[i + 1]) opts.order = Number(argv[++i]);
    else if (a === '--topic' && argv[i + 1]) opts.topic = argv[++i];
    else if (a === '--video' && argv[i + 1]) opts.video = argv[++i];
    else if (a === '--thumb' && argv[i + 1]) opts.thumb = argv[++i];
    else if (a === '--locales' && argv[i + 1]) opts.locales = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
  }
  return opts;
}

function stripEmDashes(value) {
  if (typeof value === 'string') {
    return value.replace(/\s*\u2014\s*/g, ', ').replace(/&mdash;/gi, ', ');
  }
  if (Array.isArray(value)) return value.map(stripEmDashes);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripEmDashes(v);
    return out;
  }
  return value;
}

function stripTags(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBodyI18nMap(bodyHtml) {
  const map = {};
  const re = /<([a-z0-9]+)\b[^>]*\bdata-i18n=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
  for (const m of bodyHtml.matchAll(re)) {
    const key = m[2];
    if (!map[key]) {
      map[key] = stripTags(m[3]);
    }
  }
  return map;
}

async function translateLocaleWithGate({ apiKey, loc, enPayload, reportId, usageLog }) {
  const systemInstruction = [
    `You are a senior robotics researcher and warm technical mentor (planner-edu editorial voice) translating an open-scroll engineering monograph into ${LOCALE_NAMES[loc]}.`,
    'Rules:',
    '1. Return ONLY a valid JSON object with the exact same keys as the input JSON.',
    '2. Preserve EVERY number, dollar cost, percentage, unit, frequency, report ID, model name, file name, and patent/paper citation verbatim.',
    '3. Keep explanations approachable and concrete: explain why a mechanism matters in plain language, keep analogy callouts warm and intuitive, and avoid stiff robotic literalisms.',
    '4. Never use em-dashes or marketing/clickbait filler (no "landmark", "cutting-edge", "seamlessly", "delve", "leverage").',
  ].join('\n');

  const runTranslate = async (extraFeedback = '') => {
    const prompt = extraFeedback
      ? `Revise the translation to fix the following audit feedback:\n${extraFeedback}\n\nSource English JSON:\n${JSON.stringify(enPayload, null, 2)}`
      : `Translate every value in this JSON object into ${LOCALE_NAMES[loc]}:\n\n${JSON.stringify(enPayload, null, 2)}`;
    const { data, usage } = await callGenerateJson({
      apiKey,
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'low',
      temperature: 0.15,
      systemInstruction,
      contents: [{ parts: [{ text: prompt }] }],
    });
    usageLog.push(usage);
    return stripEmDashes(data);
  };

  let translated = await runTranslate();

  const gate = async (candidate) => {
    const text = `Report: ${reportId} | Locale: ${loc}\n\n${Object.keys(enPayload)
      .map((k) => `[${k}]\nEN: ${enPayload[k]}\nTR: ${candidate[k] ?? ''}`)
      .join('\n\n')}`;
    const { answers, usage } = await callDecisions({
      apiKey,
      input: text,
      questions: {
        metrics_preserved: {
          type: 'noul',
          instructions:
            'Do all numerical values, units, percentages, report IDs, and technical identifiers in TR accurately match EN without dropping or inventing numbers?',
        },
        contains_ai_slop: {
          type: 'noul',
          instructions:
            'Does TR introduce marketing puffery or hype language not present in EN?',
        },
      },
    });
    usageLog.push(usage);
    return {
      metricsPreserved: answers.metrics_preserved?.noul ?? 1,
      slopProb: answers.contains_ai_slop?.noul ?? 0,
    };
  };

  let verdict = await gate(translated);
  if (verdict.metricsPreserved < 0.8 || verdict.slopProb >= 0.7) {
    translated = await runTranslate(
      `Previous attempt scored metrics_preserved=${verdict.metricsPreserved.toFixed(2)}, slop=${verdict.slopProb.toFixed(2)}. Ensure every single digit, unit, and code identifier matches EN verbatim with zero invented numbers or hype.`
    );
    verdict = await gate(translated);
  }

  // Enforce strict 1:1 key parity with EN
  const clean = {};
  for (const k of Object.keys(enPayload)) {
    clean[k] = typeof translated[k] === 'string' && translated[k].trim() ? translated[k].trim() : enPayload[k];
  }
  return { loc, dict: clean, verdict };
}

async function synthesizeVideoChapters({ apiKey, videoPath, reportTitle, usageLog }) {
  const { data, usage } = await callGenerateJson({
    apiKey,
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'medium',
    temperature: 0.2,
    systemInstruction:
      'Analyze the technical walkthrough video and return JSON with 4 chapter cards: { "chapters": [{ "time": "00:00 - 00:10", "title": "...", "sub": "..." }] } (4 items, concise technical English, zero em-dashes).',
    contents: [
      {
        parts: [
          { text: `Report title: ${reportTitle}. Extract 4 chronological technical chapter cards.` },
          fileToGenerateInlinePart(videoPath, 'video/mp4'),
        ],
      },
    ],
  });
  usageLog.push(usage);
  return stripEmDashes(data.chapters || []);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const apiKey = loadGeminiApiKey();
  const usageLog = [];

  if (!opts.draft && !opts.retranslate) {
    console.error(
      'Usage:\n' +
        '  npm run author:blog -- --draft <draft.md|html> --slug <slug> --report-id M9G-TR-2026-07 --order 7 [--video <demo.mp4>] [--dry-run] [--out <path>]\n' +
        '  npm run author:blog -- --retranslate src/content/blogs/stamp.json [--locales es,ko] [--dry-run] [--out <path>]'
    );
    process.exit(1);
  }

  if (opts.retranslate) {
    const srcPath = path.resolve(opts.retranslate);
    const post = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
    const enPayload = {
      ...post.i18n.en,
      __hubTitle: post.hubTitle,
      __hubDesc: post.hubDesc,
    };
    const results = await runPool(opts.locales, 4, (loc) =>
      translateLocaleWithGate({
        apiKey,
        loc,
        enPayload,
        reportId: post.reportId,
        usageLog,
      })
    );
    post.hubI18n = post.hubI18n || {
      en: { title: post.hubTitle, desc: post.hubDesc },
      ko: { title: post.hubTitle, desc: post.hubDesc },
      ja: { title: post.hubTitle, desc: post.hubDesc },
      zh: { title: post.hubTitle, desc: post.hubDesc },
      es: { title: post.hubTitle, desc: post.hubDesc },
    };
    for (const r of results) {
      const { __hubTitle, __hubDesc, ...articleKeys } = r.dict;
      post.i18n[r.loc] = articleKeys;
      post.hubI18n[r.loc] = { title: __hubTitle, desc: __hubDesc };
    }
    const totalCost = usageLog.reduce((acc, u) => acc + u.costUsd, 0);
    console.log(
      `[author-blog:retranslate] ${post.reportId} (${post.slug}) locales=${opts.locales.join(',')} | calls=${usageLog.length} | est=$${totalCost.toFixed(5)}`
    );
    for (const r of results) {
      console.log(
        `  [${r.loc}] metrics_preserved=${r.verdict.metricsPreserved.toFixed(3)} slop=${r.verdict.slopProb.toFixed(3)} keys=${Object.keys(r.dict).length - 2}`
      );
    }
    if (!opts.dryRun) {
      const target = path.resolve(opts.out || srcPath);
      fs.writeFileSync(target, JSON.stringify(post, null, 2) + '\n', 'utf8');
      console.log(`Wrote updated blog JSON to ${target}`);
    }
    return;
  }

  // New blog authoring flow from --draft
  if (!opts.slug || !opts.reportId || !opts.order) {
    throw new Error('--draft mode requires --slug, --report-id, and --order');
  }
  const draftRaw = fs.readFileSync(path.resolve(opts.draft), 'utf8');
  const todayIso = new Date().toISOString().slice(0, 10);
  const todayDisplay = `Published ${new Date(`${todayIso}T00:00:00Z`).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })}`;

  // Stage 1: gemini-3.5-flash-lite extracts SEO, OG, JSON-LD, switcher, hub & hero metadata
  const metaResp = await callGenerateJson({
    apiKey,
    model: 'gemini-3.5-flash-lite',
    temperature: 0.15,
    responseSchema: {
      type: 'OBJECT',
      required: [
        'switcherKicker',
        'switcherTitle',
        'cardBadge',
        'cardTypeBadge',
        'cardDurationBadge',
        'pageTitle',
        'metaDescription',
        'ogTitle',
        'ogDescription',
        'seoKeywords',
        'kickerTag',
        'title',
        'ledeHtml',
        'hubTitle',
        'hubDesc',
        'bylineCells',
      ],
      properties: {
        switcherKicker: { type: 'STRING' },
        switcherTitle: { type: 'STRING' },
        cardBadge: { type: 'STRING' },
        cardTypeBadge: { type: 'STRING' },
        cardDurationBadge: { type: 'STRING' },
        pageTitle: { type: 'STRING' },
        metaDescription: { type: 'STRING' },
        ogTitle: { type: 'STRING' },
        ogDescription: { type: 'STRING' },
        seoKeywords: { type: 'STRING' },
        kickerTag: { type: 'STRING' },
        title: { type: 'STRING' },
        ledeHtml: { type: 'STRING' },
        hubTitle: { type: 'STRING' },
        hubDesc: { type: 'STRING' },
        bylineCells: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['label', 'valueHtml'],
            properties: {
              label: { type: 'STRING' },
              valueHtml: { type: 'STRING' },
            },
          },
        },
      },
    },
    systemInstruction: [
      'You are an engineering blog metadata extractor for M9G (Minsu Chang, Ph.D.), following the planner-edu open-scroll monograph voice.',
      'Return strict JSON matching the schema with 4 bylineCells.',
      'Rules: warm, concrete mentor voice explaining why each mechanism matters before listing metrics; expand key acronyms on first mention; zero em-dashes; zero marketing hype.',
    ].join('\n'),
    contents: [
      {
        parts: [
          {
            text: `Slug: ${opts.slug}\nReport ID: ${opts.reportId}\nOrder: ${opts.order}\n\nDraft Content:\n${draftRaw}`,
          },
        ],
      },
    ],
  });
  usageLog.push(metaResp.usage);
  const meta = stripEmDashes(metaResp.data);

  // Stage 1b: Auto-classify topic via gemini-decision-1 unless explicitly pinned
  let topic = opts.topic;
  if (!topic) {
    const topicDecision = await callDecisions({
      apiKey,
      input: `${meta.title}\n${meta.metaDescription}`,
      questions: {
        blog_topic: {
          type: 'choice',
          instructions: 'Classify this M9G technical report into robotics or agents.',
          criteria: {
            robotics: 'Multi-robot TAMP, VLA manipulation, kinematics, Isaac Sim, WebGL robot simulation, or Self-Driving Labs',
            agents: 'Software coding agents, MCP servers, LLM developer tooling, or coding harnesses',
          },
        },
      },
    });
    usageLog.push(topicDecision.usage);
    topic = topicDecision.answers.blog_topic?.choice || 'robotics';
  }

  // Optional Stage 2a: Video chapter synthesis via gemini-4-hydrogen
  let chapters = [];
  if (opts.video) {
    chapters = await synthesizeVideoChapters({
      apiKey,
      videoPath: path.resolve(opts.video),
      reportTitle: meta.title,
      usageLog,
    });
  }

  const bodyHtml = draftRaw.trim().startsWith('<')
    ? draftRaw.trim()
    : `<section><p data-i18n="sec1P1">${stripTags(draftRaw)}</p></section>`;
  const bodyKeys = extractBodyI18nMap(bodyHtml);
  const enI18n = {
    articleTag: meta.kickerTag,
    articleTitle: meta.title,
    articleLede: stripTags(meta.ledeHtml),
    ...bodyKeys,
  };
  chapters.slice(0, 4).forEach((ch, idx) => {
    enI18n[`ts${idx + 1}Title`] = ch.title;
    enI18n[`ts${idx + 1}Sub`] = ch.sub;
  });

  // Stage 2b + 3: Parallel 4-locale Hydrogen translation + gemini-decision-1 gate
  const enPayload = {
    ...enI18n,
    __hubTitle: meta.hubTitle,
    __hubDesc: meta.hubDesc,
  };
  const locResults = await runPool(opts.locales, 4, (loc) =>
    translateLocaleWithGate({
      apiKey,
      loc,
      enPayload,
      reportId: opts.reportId,
      usageLog,
    })
  );

  const i18n = { en: enI18n };
  const hubI18n = { en: { title: meta.hubTitle, desc: meta.hubDesc } };
  for (const loc of TARGET_LOCALES) {
    i18n[loc] = { ...enI18n };
    hubI18n[loc] = { title: meta.hubTitle, desc: meta.hubDesc };
  }
  for (const r of locResults) {
    const { __hubTitle, __hubDesc, ...articleKeys } = r.dict;
    i18n[r.loc] = articleKeys;
    hubI18n[r.loc] = { title: __hubTitle, desc: __hubDesc };
  }

  const canonicalUrl = `https://mincasurong.github.io/blog/${opts.slug}/`;
  const thumbWebp = opts.thumb.replace(/\.(png|jpe?g)$/i, '.webp');
  const ogImage = `https://mincasurong.github.io${opts.thumb}`;

  const blogJson = {
    slug: opts.slug,
    reportId: opts.reportId,
    order: opts.order,
    topic,
    publishedIso: todayIso,
    publishedDisplay: todayDisplay,
    updatedIso: todayIso,
    switcherKicker: meta.switcherKicker,
    switcherTitle: meta.switcherTitle,
    cardBadge: meta.cardBadge,
    cardTypeBadge: meta.cardTypeBadge,
    cardDurationBadge: meta.cardDurationBadge,
    thumbPng: opts.thumb,
    thumbWebp,
    pageTitle: meta.pageTitle,
    metaDescription: meta.metaDescription,
    canonicalUrl,
    ogTitle: meta.ogTitle,
    ogDescription: meta.ogDescription,
    ogImage,
    seoKeywords: meta.seoKeywords,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'TechArticle',
      headline: meta.ogTitle || meta.title,
      identifier: opts.reportId,
      datePublished: todayIso,
      dateModified: todayIso,
      inLanguage: ['en', 'ko', 'ja', 'zh', 'es'],
      image: ogImage,
      author: {
        '@type': 'Person',
        name: 'Minsu Chang',
        honorificSuffix: 'Ph.D.',
        alternateName: ['장민수', 'M9G', 'mincasurong'],
        url: 'https://mincasurong.github.io/',
      },
      publisher: {
        '@type': 'Organization',
        name: 'M9G Research & Systems Engineering',
        url: 'https://mincasurong.github.io/',
      },
    },
    kickerTag: meta.kickerTag,
    kickerMetaHtml: `<span>${todayDisplay}</span>`,
    title: meta.title,
    ledeHtml: meta.ledeHtml,
    bylineCells: Array.isArray(meta.bylineCells) && meta.bylineCells.length === 4
      ? meta.bylineCells
      : [
          { label: 'Author', valueHtml: 'Minsu Chang, Ph.D. (M9G)' },
          { label: 'Report ID', valueHtml: `<code>${opts.reportId}</code>` },
          { label: 'Topic', valueHtml: topic },
          { label: 'Published', valueHtml: todayIso },
        ],
    hubTitleI18nKey: `b${opts.order}Title`,
    hubDescI18nKey: `b${opts.order}Desc`,
    hubTitle: meta.hubTitle,
    hubDesc: meta.hubDesc,
    hubI18n,
    bodyHtml,
    i18n,
  };

  const totalCost = usageLog.reduce((acc, u) => acc + u.costUsd, 0);
  console.log(
    `[author-blog] ${opts.reportId} (${opts.slug}) topic=${topic} | calls=${usageLog.length} | est=$${totalCost.toFixed(5)}`
  );
  for (const r of locResults) {
    console.log(
      `  [${r.loc}] metrics_preserved=${r.verdict.metricsPreserved.toFixed(3)} slop=${r.verdict.slopProb.toFixed(3)}`
    );
  }

  if (opts.dryRun) {
    console.log(JSON.stringify({ slug: blogJson.slug, reportId: blogJson.reportId, topic, metaDescription: blogJson.metaDescription, hubI18n: blogJson.hubI18n }, null, 2));
  } else {
    const outPath = path.resolve(opts.out || `src/content/blogs/${opts.slug}.json`);
    fs.writeFileSync(outPath, JSON.stringify(blogJson, null, 2) + '\n', 'utf8');
    console.log(`Wrote ${outPath}`);
  }
}

main().catch((err) => {
  console.error('[author-blog] ERROR:', err.message);
  process.exit(1);
});

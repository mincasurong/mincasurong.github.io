import fs from 'node:fs';
import path from 'node:path';
import {
  callDecisions,
  fileToDecisionMediaPart,
  loadGeminiApiKey,
  runPool,
} from './lib/gemini-client.mjs';

const LOCALES = ['ko', 'ja', 'zh', 'es'];

function parseArgs(argv) {
  const opts = {
    scope: 'all', // all | i18n | scope | media | videos
    slug: null,
    strict: false,
    json: false,
    concurrency: 4,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--scope' && argv[i + 1]) opts.scope = argv[++i];
    else if (arg === '--slug' && argv[i + 1]) opts.slug = argv[++i];
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]) || 4);
  }
  return opts;
}

function loadBlogPosts(slugFilter) {
  const dir = path.resolve('src/content/blogs');
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files
    .map((f) => ({
      file: `src/content/blogs/${f}`,
      data: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')),
    }))
    .filter((entry) => !slugFilter || entry.data.slug === slugFilter);
}

function buildLocaleSummary(enDict, targetDict) {
  const keys = Object.keys(enDict);
  return keys
    .map((k) => `[${k}]\nEN: ${enDict[k]}\nTR: ${targetDict[k] ?? ''}`)
    .join('\n\n');
}

function extractSaitSectionFromVcard() {
  const vcardPath = path.resolve('src/pages/vcard/index.astro');
  const raw = fs.readFileSync(vcardPath, 'utf8');
  const metaDesc = raw.match(/<meta name="description" content="([^"]+)"/)?.[1] || '';
  const aboutP1Match = raw.match(/<p data-i18n="aboutP1">([\s\S]*?)<\/p>/)?.[1] || '';
  const saitMatch = raw.match(
    /<div class="timeline-org">\s*Samsung Electronics, SAIT[\s\S]*?<\/ul>/
  )?.[0] || '';
  const strip = (html) =>
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  return {
    metaDesc,
    aboutP1: strip(aboutP1Match),
    saitBullets: strip(saitMatch),
  };
}

function extractMediaPairs(posts) {
  const pairs = [];
  for (const { data } of posts) {
    const thumbRel = data.thumbWebp.replace(/^\//, '');
    const thumbAbs = path.resolve('public', thumbRel);
    if (fs.existsSync(thumbAbs)) {
      pairs.push({
        id: `${data.slug}:thumb`,
        kind: 'image',
        filePath: thumbAbs,
        mimeType: 'image/webp',
        caption: `${data.reportId} Thumbnail | Title: ${data.title} | Badge: ${data.cardBadge}`,
      });
    }
    const figRe = /<figure[\s\S]*?<\/figure>/gi;
    let figIdx = 0;
    for (const match of data.bodyHtml.matchAll(figRe)) {
      const figHtml = match[0];
      const src =
        figHtml.match(/srcset="(\/screenshots\/[^"]+\.webp)"/i)?.[1] ||
        figHtml.match(/src="(\/screenshots\/[^"]+\.(?:png|jpg|jpeg|webp))"/i)?.[1];
      const cap =
        figHtml
          .match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i)?.[1]
          ?.replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || '';
      if (src) {
        const abs = path.resolve('public', src.replace(/^\//, ''));
        if (fs.existsSync(abs)) {
          const ext = path.extname(abs).toLowerCase();
          const mimeType =
            ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg';
          pairs.push({
            id: `${data.slug}:fig${++figIdx}`,
            kind: 'image',
            filePath: abs,
            mimeType,
            caption: cap || data.title,
          });
        }
      }
    }
    const videoSrc = data.bodyHtml.match(
      /<source\s+src="(\/screenshots\/videos\/[^"]+\.mp4)"/i
    )?.[1];
    if (videoSrc) {
      const abs = path.resolve('public', videoSrc.replace(/^\//, ''));
      if (fs.existsSync(abs)) {
        const tsSummary = [1, 2, 3, 4]
          .map((n) => {
            const t = data.i18n?.en?.[`ts${n}Title`];
            const s = data.i18n?.en?.[`ts${n}Sub`];
            return t ? `Part ${n}: ${t} (${s || ''})` : '';
          })
          .filter(Boolean)
          .join(' | ');
        pairs.push({
          id: `${data.slug}:video`,
          kind: 'video',
          filePath: abs,
          mimeType: 'video/mp4',
          caption: `${data.reportId} Wrap-up Video | ${data.title} | ${tsSummary}`,
        });
      }
    }
  }
  return pairs;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const apiKey = loadGeminiApiKey();
  const posts = loadBlogPosts(opts.slug);

  const findings = [];
  let totalInputTokens = 0;
  let totalCostUsd = 0;

  const track = (usage) => {
    totalInputTokens += usage.inputTokens;
    totalCostUsd += usage.costUsd;
  };

  // 1. 5-locale metric preservation, translation register & unslop checks
  if (opts.scope === 'all' || opts.scope === 'i18n') {
    const i18nTasks = [];
    for (const { data } of posts) {
      for (const loc of LOCALES) {
        i18nTasks.push({ slug: data.slug, reportId: data.reportId, loc, en: data.i18n.en, tr: data.i18n[loc] });
      }
    }
    await runPool(i18nTasks, opts.concurrency, async (task) => {
      const text = `Report: ${task.reportId} (${task.slug}) | Target Locale: ${task.loc}\n\n${buildLocaleSummary(task.en, task.tr)}`;
      const { answers, usage } = await callDecisions({
        apiKey,
        input: text,
        questions: {
          metrics_preserved: {
            type: 'noul',
            instructions:
              'Do all numerical values, dollar costs, percentages, frequencies, report IDs, and technical identifiers in the TR translations accurately preserve the EN source without dropping or altering numbers?',
          },
          contains_ai_slop: {
            type: 'noul',
            instructions:
              'Does the TR translation introduce marketing hype, clickbait puffery, or empty AI filler not warranted by concrete engineering claims?',
          },
          translation_register: {
            type: 'score',
            instructions:
              'Rate the overall technical translation quality of TR relative to EN for an engineering audience.',
            criteria: [
              'Untranslated English pasted or severely broken',
              'Major technical or factual mistranslations',
              'Awkward literal machine translation',
              'Accurate and clear technical translation',
              'Native, publication-grade engineering prose',
            ],
          },
        },
      });
      track(usage);
      const mp = answers.metrics_preserved?.noul ?? 1;
      const slop = answers.contains_ai_slop?.noul ?? 0;
      const reg = answers.translation_register?.score ?? 4;
      const status =
        mp < 0.6 || slop >= 0.8 || reg < 2.0
          ? 'FAIL'
          : mp < 0.8 || slop >= 0.65 || reg < 2.8
            ? 'WARN'
            : 'PASS';
      findings.push({
        check: 'i18n-parity',
        target: `${task.slug}[${task.loc}]`,
        status,
        metrics: {
          metrics_preserved: Number(mp.toFixed(3)),
          ai_slop_prob: Number(slop.toFixed(3)),
          register_score_0_4: Number(reg.toFixed(2)),
        },
      });
    });
  }

  // 2. SAIT CV Scope & Unslop Check
  if (opts.scope === 'all' || opts.scope === 'scope') {
    const sait = extractSaitSectionFromVcard();
    const { answers, usage } = await callDecisions({
      apiKey,
      input: `META_DESCRIPTION:\n${sait.metaDesc}\n\nABOUT_P1:\n${sait.aboutP1}\n\nSAIT_EXPERIENCE_BULLETS:\n${sait.saitBullets}`,
      questions: {
        sait_scope: {
          type: 'choice',
          instructions:
            'Classify the technical focus of the Samsung Electronics (SAIT) bio and experience bullets.',
          criteria: {
            sdl_automation_only:
              'Strictly Self-Driving Labs (SDLs), flexible/scalable lab and industrial automation, OPPA mobile navigation, SPLiT liquid transfer, JKROS motion planning, and US automation patents, with zero Gemini/hackathon items in the SAIT bullets',
            mixed_with_gemini_or_hackathon:
              'Mixes Gemini models, personal VLA benchmarks, or hackathon awards into the SAIT experience bullets',
            rehab_only: 'Focuses primarily on rehabilitation exoskeletons',
          },
        },
        contains_ai_slop: {
          type: 'noul',
          instructions:
            'Does the SAIT CV copy rely on vague hype or marketing filler instead of concise, concrete engineering keywords and venues?',
        },
      },
    });
    track(usage);
    const scopeChoice = answers.sait_scope?.choice;
    const scopeConf = answers.sait_scope?.confidence ?? 0;
    const slopProb = answers.contains_ai_slop?.noul ?? 0;
    const status =
      (scopeChoice === 'mixed_with_gemini_or_hackathon' && scopeConf >= 0.75) || slopProb >= 0.8
        ? 'FAIL'
        : scopeChoice !== 'sdl_automation_only' || slopProb >= 0.65
          ? 'WARN'
          : 'PASS';
    findings.push({
      check: 'vcard-sait-scope',
      target: 'src/pages/vcard/index.astro',
      status,
      metrics: {
        scope_choice: scopeChoice,
        scope_conf: Number(scopeConf.toFixed(3)),
        ai_slop_prob: Number(slopProb.toFixed(3)),
      },
    });
  }

  // 3. Multimodal Media (Thumbnails, Diagrams, and Wrap-Up Videos)
  if (opts.scope === 'all' || opts.scope === 'media' || opts.scope === 'videos') {
    const mediaPairs = extractMediaPairs(posts).filter((m) =>
      opts.scope === 'videos' ? m.kind === 'video' : opts.scope === 'media' ? m.kind === 'image' : true
    );
    await runPool(mediaPairs, Math.min(opts.concurrency, 3), async (item) => {
      const mediaPart = fileToDecisionMediaPart(item.filePath, item.mimeType);
      const questions = {
        visual_matches_caption: {
          type: 'noul',
          instructions:
            item.kind === 'video'
              ? 'Does this technical walkthrough video visually and audibly match the report title and chapter descriptions?'
              : 'Does this technical thumbnail or architecture diagram match the accompanying caption and report topic?',
        },
      };
      if (item.kind === 'image') {
        questions.figure_legibility = {
          type: 'score',
          instructions:
            'Rate visual legibility, clean layout, and absence of garbled or clipped text in this technical graphic.',
          criteria: [
            'Garbled or unreadable text',
            'Noticeable label corruption or clutter',
            'Acceptable legibility',
            'Clean and legible technical diagram',
            'Crisp, publication-grade graphic',
          ],
        };
      }
      const { answers, usage } = await callDecisions({
        apiKey,
        input: [{ type: 'text', text: item.caption }, mediaPart],
        questions,
      });
      track(usage);
      const matchProb = answers.visual_matches_caption?.noul ?? 1;
      const legScore = answers.figure_legibility?.score;
      const status =
        matchProb < 0.6 || (legScore !== undefined && legScore < 1.0)
          ? 'FAIL'
          : matchProb < 0.78 || (legScore !== undefined && legScore < 2.0)
            ? 'WARN'
            : 'PASS';
      findings.push({
        check: item.kind === 'video' ? 'video-alignment' : 'image-alignment',
        target: item.id,
        status,
        metrics: {
          visual_match: Number(matchProb.toFixed(3)),
          ...(legScore !== undefined ? { legibility_0_4: Number(legScore.toFixed(2)) } : {}),
        },
      });
    });
  }

  const fails = findings.filter((f) => f.status === 'FAIL');
  const warns = findings.filter((f) => f.status === 'WARN');

  const summary = {
    model: 'gemini-decision-1',
    checked: findings.length,
    pass: findings.length - fails.length - warns.length,
    warn: warns.length,
    fail: fails.length,
    totalInputTokens,
    estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
    findings,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `\n[gemini-decision-1 Content Audit] checked=${summary.checked} pass=${summary.pass} warn=${summary.warn} fail=${summary.fail} | tokens=${totalInputTokens.toLocaleString()} (0 output) | est=$${summary.estimatedCostUsd.toFixed(5)}\n`
    );
    for (const f of findings) {
      const mStr = Object.entries(f.metrics)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
      console.log(`  [${f.status}] ${f.check.padEnd(17)} ${f.target.padEnd(28)} ${mStr}`);
    }
  }

  if (fails.length > 0 || (opts.strict && warns.length > 0)) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[audit-content] ERROR:', err.message);
  process.exit(1);
});

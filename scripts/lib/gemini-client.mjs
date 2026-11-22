import fs from 'node:fs';
import path from 'node:path';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const MODEL_RATES_PER_1M = {
  'gemini-decision-1': { input: 0.1, output: 0.0 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  'gemini-4-neon': { input: 3.0, output: 15.0 },
};

export function loadGeminiApiKey() {
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) {
    return process.env.GEMINI_API_KEY.trim();
  }
  const envPath = path.resolve('private/.env');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    const match = raw.match(/^\s*GEMINI_API_KEY\s*=\s*['"]?([^'"\r\n]+)['"]?/m);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }
  throw new Error(
    'GEMINI_API_KEY is required. Export GEMINI_API_KEY or set it in private/.env.'
  );
}

export function estimateCostUsd(model, inputTokens = 0, outputTokens = 0) {
  const rates = MODEL_RATES_PER_1M[model] || { input: 0, output: 0 };
  return (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000;
}

async function fetchWithRetry(url, init, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.ok) return res;
      const bodyText = await res.text();
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === maxAttempts) {
        const err = new Error(`HTTP ${res.status}: ${bodyText.slice(0, 400)}`);
        err.retryable = false;
        throw err;
      }
      const delayMs = 600 * Math.pow(2, attempt - 1);
      await new Promise((r) => setTimeout(r, delayMs));
    } catch (err) {
      lastErr = err;
      if (err.retryable === false || attempt === maxAttempts) throw err;
      const delayMs = 600 * Math.pow(2, attempt - 1);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

export async function callDecisions({
  input,
  questions,
  model = 'gemini-decision-1',
  apiKey = loadGeminiApiKey(),
}) {
  const res = await fetchWithRetry(`${API_BASE}/decisions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({ model, input, questions }),
  });
  const data = await res.json();
  const inputTokens = data?.usage?.total_input_tokens ?? data?.usage?.total_tokens ?? 0;
  return {
    answers: data.answers || {},
    usage: {
      model,
      inputTokens,
      outputTokens: 0,
      costUsd: estimateCostUsd(model, inputTokens, 0),
    },
  };
}

export async function callGenerateJson({
  model,
  contents,
  systemInstruction,
  responseSchema,
  thinkingLevel,
  temperature = 0.2,
  apiKey = loadGeminiApiKey(),
}) {
  const generationConfig = {
    temperature,
    responseMimeType: 'application/json',
  };
  if (responseSchema) {
    generationConfig.responseSchema = responseSchema;
  }
  if (thinkingLevel) {
    generationConfig.thinkingConfig = { thinkingLevel };
  }
  const payload = {
    contents,
    generationConfig,
  };
  if (systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }
  const res = await fetchWithRetry(`${API_BASE}/models/${model}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts
    ?.filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();
  if (!text) {
    throw new Error(`Empty JSON response from ${model}: ${JSON.stringify(data).slice(0, 300)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const fenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    parsed = JSON.parse(fenced);
  }
  const inputTokens = data?.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens =
    (data?.usageMetadata?.candidatesTokenCount ?? 0) +
    (data?.usageMetadata?.thoughtsTokenCount ?? 0);
  return {
    data: parsed,
    usage: {
      model,
      inputTokens,
      outputTokens,
      costUsd: estimateCostUsd(model, inputTokens, outputTokens),
    },
  };
}

export function fileToDecisionMediaPart(filePath, mimeType) {
  const buf = fs.readFileSync(filePath);
  const type = mimeType.startsWith('video/')
    ? 'video'
    : mimeType.startsWith('audio/')
      ? 'audio'
      : 'image';
  return {
    type,
    data: buf.toString('base64'),
    mime_type: mimeType,
  };
}

export function fileToGenerateInlinePart(filePath, mimeType) {
  const buf = fs.readFileSync(filePath);
  return {
    inlineData: {
      mimeType,
      data: buf.toString('base64'),
    },
  };
}

export async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

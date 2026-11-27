import fs from 'node:fs';
import path from 'node:path';

/**
 * Reference USD pricing per 1,000,000 tokens.
 * Users can override any model or exchange rate directly from the dashboard UI.
 */
export const DEFAULT_PRICING = {
  currency: 'CNY',
  usdToCny: 7.25,
  models: {
    'gemini-4-neon-high': { input: 2.0, cacheRead: 0.2, output: 12.0 },
    'gemini-4-neon': { input: 2.0, cacheRead: 0.2, output: 12.0 },
    'gemini-4-carbon-high': { input: 2.5, cacheRead: 0.25, output: 15.0 },
    'gemini-4-hydrogen-tiered-high': { input: 0.5, cacheRead: 0.05, output: 3.0 },
    'gemini-4-pro': { input: 2.0, cacheRead: 0.2, output: 12.0 },
    'gemini-4-flash': { input: 0.5, cacheRead: 0.05, output: 3.0 },
    'gemini-3-pro': { input: 2.0, cacheRead: 0.2, output: 12.0 },
    'gemini-3-flash': { input: 0.5, cacheRead: 0.05, output: 3.0 },
    'gemini-2.5-pro': { input: 1.25, cacheRead: 0.125, output: 10.0 },
    'gemini-2.5-flash': { input: 0.3, cacheRead: 0.03, output: 2.5 },
    'claude-opus-5-5-high': { input: 5.0, cacheRead: 0.5, output: 25.0 },
    'claude-opus': { input: 5.0, cacheRead: 0.5, output: 25.0 },
    'claude-sonnet': { input: 3.0, cacheRead: 0.3, output: 15.0 },
    'gpt-5': { input: 1.25, cacheRead: 0.125, output: 10.0 },
    default: { input: 2.0, cacheRead: 0.2, output: 12.0 },
  },
};

export function loadPricing(dataDir) {
  const file = path.join(dataDir, 'pricing.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      currency: parsed.currency === 'USD' ? 'USD' : 'CNY',
      usdToCny: Number(parsed.usdToCny) > 0 ? Number(parsed.usdToCny) : DEFAULT_PRICING.usdToCny,
      models: {
        ...DEFAULT_PRICING.models,
        ...(parsed.models || {}),
      },
    };
  } catch {
    return {
      currency: DEFAULT_PRICING.currency,
      usdToCny: DEFAULT_PRICING.usdToCny,
      models: { ...DEFAULT_PRICING.models },
    };
  }
}

export function savePricing(dataDir, patch) {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadPricing(dataDir);
  const nextModels = { ...current.models };
  if (patch.models && typeof patch.models === 'object') {
    for (const [m, rate] of Object.entries(patch.models)) {
      if (!m || !rate || typeof rate !== 'object') continue;
      const input = Number(rate.input);
      const cacheRead = Number(rate.cacheRead);
      const output = Number(rate.output);
      if (Number.isFinite(input) && input >= 0 && Number.isFinite(cacheRead) && cacheRead >= 0 && Number.isFinite(output) && output >= 0) {
        nextModels[m] = { input, cacheRead, output };
      }
    }
  }
  const next = {
    currency: patch.currency === 'USD' || patch.currency === 'CNY' ? patch.currency : current.currency,
    usdToCny: Number(patch.usdToCny) > 0 ? Number(patch.usdToCny) : current.usdToCny,
    models: nextModels,
  };
  const file = path.join(dataDir, 'pricing.json');
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

export function resolveModelRate(modelName, pricing) {
  const models = pricing.models || DEFAULT_PRICING.models;
  if (modelName && models[modelName]) return models[modelName];
  const lower = (modelName || '').toLowerCase();
  for (const [key, rate] of Object.entries(models)) {
    if (key !== 'default' && lower.includes(key.toLowerCase())) {
      return rate;
    }
  }
  if (lower.includes('flash') || lower.includes('hydrogen') || lower.includes('lite')) {
    return models['gemini-4-flash'] || { input: 0.5, cacheRead: 0.05, output: 3.0 };
  }
  if (lower.includes('opus')) {
    return models['claude-opus'] || { input: 5.0, cacheRead: 0.5, output: 25.0 };
  }
  if (lower.includes('sonnet')) {
    return models['claude-sonnet'] || { input: 3.0, cacheRead: 0.3, output: 15.0 };
  }
  return models.default || { input: 2.0, cacheRead: 0.2, output: 12.0 };
}

export function computeTurnCostUsd(inputTokens, cacheReadTokens, outputTokens, rate) {
  const inputCost = (inputTokens / 1_000_000) * rate.input;
  const cacheCost = (cacheReadTokens / 1_000_000) * rate.cacheRead;
  const outputCost = (outputTokens / 1_000_000) * rate.output;
  const withoutCacheCost = ((inputTokens + cacheReadTokens) / 1_000_000) * rate.input + outputCost;
  const totalCost = inputCost + cacheCost + outputCost;
  const cacheSavings = Math.max(0, withoutCacheCost - totalCost);
  return {
    inputCostUsd: inputCost,
    cacheCostUsd: cacheCost,
    outputCostUsd: outputCost,
    totalCostUsd: totalCost,
    cacheSavingsUsd: cacheSavings,
  };
}

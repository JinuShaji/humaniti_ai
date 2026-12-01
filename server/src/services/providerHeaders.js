function cleanSecret(val) {
  if (!val) return '';
  return val.toString().trim().replace(/^['"]|['"]$/g, '').trim();
}

/**
 * Extracts optional session AI provider/key/model headers cleanly,
 * auto-detecting OpenAI (sk-*) vs Gemini (AIza*) keys when provider is unset/auto.
 */
export function extractProviderOverrides(req) {
  const provider = cleanSecret(req.headers['x-ai-provider']).toLowerCase();
  const key = cleanSecret(req.headers['x-ai-key']);
  const model = cleanSecret(req.headers['x-ai-model']);

  if (!provider && !key && !model) return {};

  const overrides = {};
  if (provider && provider !== 'auto') overrides.provider = provider;
  if (model) overrides.model = model;

  if (key) {
    const inferredProvider =
      overrides.provider || (key.startsWith('sk-') ? 'openai' : key.startsWith('AIza') ? 'gemini' : '');
    if (inferredProvider) overrides.provider = inferredProvider;

    if (inferredProvider === 'openai') {
      overrides.openaiApiKey = key;
    } else {
      overrides.geminiApiKey = key;
    }
  }

  return overrides;
}

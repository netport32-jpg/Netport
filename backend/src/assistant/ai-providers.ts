import type { AiProvider } from '../database/schema';

export interface ProviderPreset {
  id: AiProvider;
  label: string;
  /** OpenAI-compatible Chat Completions base URL; null = Anthropic's own API. */
  baseUrl: string | null;
  keyHint: string;
  /** Rough shape check so a key pasted into the wrong box is caught before saving. */
  keyPattern: RegExp;
  keysUrl: string;
  /** A sensible starting model; the ISP can load the full list from their account. */
  suggestedModel: string;
}

/**
 * Providers an ISP can bring its own key for. All but Anthropic speak the OpenAI Chat
 * Completions format, so one adapter serves them; base URLs are fixed here (never tenant
 * input), so a key can only ever be sent to its own provider.
 */
export const AI_PROVIDERS: Readonly<Record<AiProvider, ProviderPreset>> = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: null,
    keyHint: 'sk-ant-…',
    keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,200}$/,
    keysUrl: 'https://platform.claude.com/settings/keys',
    suggestedModel: 'claude-sonnet-5-5',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (ChatGPT)',
    baseUrl: 'https://api.openai.com/v1',
    keyHint: 'sk-…',
    keyPattern: /^sk-[A-Za-z0-9_-]{20,300}$/,
    keysUrl: 'https://platform.openai.com/api-keys',
    suggestedModel: 'gpt-5-mini',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyHint: 'AIza…',
    keyPattern: /^[A-Za-z0-9_-]{30,100}$/,
    keysUrl: 'https://aistudio.google.com/apikey',
    suggestedModel: 'gemini-2.5-flash',
  },
  xai: {
    id: 'xai',
    label: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    keyHint: 'xai-…',
    keyPattern: /^xai-[A-Za-z0-9_-]{20,200}$/,
    keysUrl: 'https://console.x.ai',
    suggestedModel: 'grok-4-fast',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    keyHint: 'sk-…',
    keyPattern: /^sk-[A-Za-z0-9_-]{20,200}$/,
    keysUrl: 'https://platform.deepseek.com/api_keys',
    suggestedModel: 'deepseek-chat',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    keyHint: '32 letters and digits',
    keyPattern: /^[A-Za-z0-9]{20,100}$/,
    keysUrl: 'https://console.mistral.ai/api-keys',
    suggestedModel: 'mistral-medium-latest',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (many models, one key)',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyHint: 'sk-or-…',
    keyPattern: /^sk-or-[A-Za-z0-9_-]{20,200}$/,
    keysUrl: 'https://openrouter.ai/keys',
    suggestedModel: 'openai/gpt-5-mini',
  },
};

export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDERS) as AiProvider[];

/** Model names as providers write them ("gpt-5-mini", "models/gemini-2.5-flash", "openai/gpt-5"). */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{1,99}$/;

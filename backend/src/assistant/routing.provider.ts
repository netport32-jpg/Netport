import type Anthropic from '@anthropic-ai/sdk';
import { AI_PROVIDERS } from './ai-providers';
import { OpenAiCompatProvider } from './openai-compat.provider';
import { AgentModelProvider, type AgentRequest } from './provider';

/** Sends each request to the ISP's chosen provider; Anthropic (or the test mock) by default. */
export class RoutingProvider extends AgentModelProvider {
  constructor(
    private readonly anthropic: AgentModelProvider,
    private readonly compat: OpenAiCompatProvider,
  ) {
    super();
  }

  complete(req: AgentRequest): Promise<Anthropic.Beta.BetaMessage> {
    const preset = AI_PROVIDERS[req.provider ?? 'anthropic'];
    if (!preset) throw new Error('Unknown AI provider');
    return preset.baseUrl ? this.compat.complete(preset.baseUrl, req) : this.anthropic.complete(req);
  }
}

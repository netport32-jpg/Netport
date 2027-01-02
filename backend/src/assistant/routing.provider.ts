import type Anthropic from '@anthropic-ai/sdk';
import { AI_PROVIDERS } from './ai-providers';
import { OpenAiCompatProvider } from './openai-compat.provider';
import { AgentModelProvider, type AgentRequest } from './provider';

/** Sends each request to the ISP's chosen provider; Anthropic (or the test mock) by default. */
export class RoutingProvider extends AgentModelProvider {
  constructor(
    private readonly anthropic: AgentModelProvider,
    private readonly compat: OpenAiCompatProvider,
    /** Throws while NetPort has switched all AI off. Every AI call passes here. */
    private readonly assertOn: () => Promise<void> = () => Promise.resolve(),
  ) {
    super();
  }

  async complete(req: AgentRequest): Promise<Anthropic.Beta.BetaMessage> {
    const preset = AI_PROVIDERS[req.provider ?? 'anthropic'];
    if (!preset) throw new Error('Unknown AI provider');
    await this.assertOn();
    return preset.baseUrl ? this.compat.complete(preset.baseUrl, req) : this.anthropic.complete(req);
  }
}

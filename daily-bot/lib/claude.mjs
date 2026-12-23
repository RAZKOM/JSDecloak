import Anthropic from '@anthropic-ai/sdk';
import { SYSTEM } from './brief.mjs';

const text = { type: 'string' };
const list = { type: 'array', items: text };

const DRAFT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: text,
    blurb: text,
    technique: text,
    key: text,
    source: text,
    encode: text,
    solve: text,
    wrongKeys: list,
    hints: list,
    writeup: text,
  },
  required: ['title', 'blurb', 'technique', 'key', 'source', 'encode', 'solve', 'wrongKeys', 'hints', 'writeup'],
};

/** USD per million tokens [input, output], for the cost estimate in the log. December 2026 prices. */
const PRICES = {
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-6': [2, 10],
};

export function estimateCost(message) {
  const price = PRICES[message.model];
  if (!price) return 0;
  return (message.usage.input_tokens * price[0] + message.usage.output_tokens * price[1]) / 1_000_000;
}

/** The answer is the last text block: a fallback model's reply comes after the declined one. */
function readDraft(message) {
  const answer = message.content.findLast((block) => block.type === 'text');
  try {
    return JSON.parse(answer.text);
  } catch {
    return null;
  }
}

export class Claude {
  constructor({ model, effort }) {
    this.client = new Anthropic({ maxRetries: 4 });
    this.model = model;
    this.effort = effort;
  }

  /** Free: confirms the key works and can see the model. */
  async check() {
    const model = await this.client.models.retrieve(this.model);
    return model.display_name;
  }

  /** One draft. `draft` is null when the reply can't be used; `stop` says why. */
  async write(messages) {
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 32_000,
      system: SYSTEM,
      messages,
      output_config: { effort: this.effort, format: { type: 'json_schema', schema: DRAFT_SCHEMA } },
      // Puzzles about ciphers can trip a safety classifier. This retries on the model Anthropic
      // recommends for the category instead of losing the day.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    const message = await stream.finalMessage();
    return {
      draft: message.stop_reason === 'end_turn' ? readDraft(message) : null,
      stop: message.stop_reason,
      content: message.content,
      model: message.model,
      cost: estimateCost(message),
    };
  }
}

/** A sentence a person can act on, for the errors that need one. */
export function explainApiError(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'Claude rejected ANTHROPIC_API_KEY. Create a new key and run setup.sh again.';
  if (e instanceof Anthropic.PermissionDeniedError) return `This API key may not do that: ${e.message}`;
  if (e instanceof Anthropic.NotFoundError) return `The API key can't use this model: ${e.message}`;
  if (e instanceof Anthropic.RateLimitError) return `Claude is rate limiting this key: ${e.message}`;
  if (e instanceof Anthropic.APIConnectionError) return `Could not reach the Claude API: ${e.message}`;
  if (e instanceof Anthropic.APIError) return `Claude API error ${e.status}: ${e.message}`;
  return null;
}

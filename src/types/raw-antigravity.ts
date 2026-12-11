import { z } from "zod";

/**
 * Zod schemas for Antigravity CLI (`agy 1.5+`) `--output-format stream-json` NDJSON lines.
 *
 * Permissive (`.passthrough()`): validate only fields the mapper reads so new
 * upstream fields never break parsing.
 */

export const antigravityEnvelope = z
  .object({
    event: z.string(),
    conversation_id: z.string().optional(),
  })
  .passthrough();

export const antigravityUsage = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    thinking_tokens: z.number().optional(),
    cache_read_tokens: z.number().optional(),
    cache_write_tokens: z.number().optional(),
    total_tokens: z.number().optional(),
  })
  .passthrough();

export const antigravityInit = z
  .object({
    event: z.literal("init"),
    conversation_id: z.string().optional(),
    init: z
      .object({
        model: z.string().optional(),
        cwd: z.string().optional(),
        tools: z.array(z.string()).optional(),
        permission_mode: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const antigravityToolInfo = z
  .object({
    name: z.string().optional(),
    parameters: z.unknown().optional(),
    output: z.unknown().optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

export const antigravityStepUpdate = z
  .object({
    event: z.literal("step_update"),
    conversation_id: z.string().optional(),
    step_update: z
      .object({
        conversation_id: z.string().optional(),
        step_index: z.number().optional(),
        state: z.string().optional(),
        step_type: z.string().optional(),
        text_delta: z.string().optional(),
        thinking_delta: z.string().optional(),
        tool_name: z.string().optional(),
        tool_info: antigravityToolInfo.optional(),
        duration_seconds: z.number().optional(),
        usage: antigravityUsage.optional(),
        error: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const antigravityResult = z
  .object({
    event: z.literal("result"),
    conversation_id: z.string().optional(),
    result: z
      .object({
        conversation_id: z.string().optional(),
        status: z.string().optional(),
        response: z.string().optional(),
        error: z.string().optional(),
        duration_seconds: z.number().optional(),
        num_turns: z.number().optional(),
        usage: antigravityUsage.optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type AntigravityUsage = z.infer<typeof antigravityUsage>;

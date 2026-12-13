import { BedrockRuntimeClient, ConverseCommand, type ToolInputSchema } from '@aws-sdk/client-bedrock-runtime';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { z } from 'zod';

export interface ToolCallRequest<T extends z.ZodType> {
  system: string;
  /** Untrusted document content goes here; the system prompt tells the model to treat it as data. */
  prompt: string;
  tool: { name: string; description: string; schema: T };
}

export type ToolCallResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** The one capability the agents need from a model: answer by calling a single tool with schema-valid input. */
export interface ModelPort {
  callTool<T extends z.ZodType>(request: ToolCallRequest<T>): Promise<ToolCallResult<z.infer<T>>>;
}

const RETRYABLE = new Set(['ThrottlingException', 'ServiceUnavailableException', 'ModelNotReadyException', 'InternalServerException']);

/**
 * Claude on Amazon Bedrock through the Converse API (AWS SDK for JavaScript v3).
 * Current Claude models reject forced tool choice, so the tool is offered with `auto`,
 * the system prompt names it, and the output is validated against the same zod schema.
 */
export class BedrockConverseModel implements ModelPort {
  constructor(
    private readonly modelId: string,
    // HTTP/1.1 is enough for non-streaming Converse (the SDK defaults to HTTP/2 for this client).
    private readonly client = new BedrockRuntimeClient({ requestHandler: new NodeHttpHandler() }),
  ) {}

  async callTool<T extends z.ZodType>({ system, prompt, tool }: ToolCallRequest<T>): Promise<ToolCallResult<z.infer<T>>> {
    const { $schema: _ignored, ...json } = z.toJSONSchema(tool.schema) as Record<string, unknown>;
    let response;
    try {
      response = await this.client.send(new ConverseCommand({
        modelId: this.modelId,
        system: [{ text: `${system}\nAlways answer by calling the ${tool.name} tool exactly once.` }],
        messages: [{ role: 'user', content: [{ text: prompt }] }],
        // Thinking is always on for current Claude models; leave room for it. No temperature: these models reject sampling params.
        inferenceConfig: { maxTokens: 4096 },
        toolConfig: { toolChoice: { auto: {} }, tools: [{ toolSpec: { name: tool.name, description: tool.description, inputSchema: { json } as ToolInputSchema } }] },
      }));
    } catch (error) {
      // Let Step Functions retry transient failures; anything else becomes a failed (fail-safe) agent result.
      if (error instanceof Error && RETRYABLE.has(error.name)) throw error;
      return { ok: false, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
    }

    const call = response.output?.message?.content?.find((block) => block.toolUse?.name === tool.name)?.toolUse;
    if (!call) return { ok: false, error: `model did not call ${tool.name} (stopReason: ${response.stopReason})` };

    const parsed = tool.schema.safeParse(call.input);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: `invalid ${tool.name} input: ${parsed.error.message}` };
  }
}

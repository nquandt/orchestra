import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { parseArgvIntoSchema, parseCommandText, CommandRegistry, SlashCommandRegistry } from "./command-pattern.ts";

describe("parseCommandText", () => {
  test("parses slash command with args", () => {
    expect(parseCommandText("/model gpt-5")).toEqual({
      kind: "ParsedCommand",
      name: "model",
      argv: ["gpt-5"],
    });
  });

  test("parses quoted positional segments", () => {
    expect(parseCommandText('/model "my deployment"')).toEqual({
      kind: "ParsedCommand",
      name: "model",
      argv: ["my deployment"],
    });
  });

  test("returns NotACommand for chat text", () => {
    expect(parseCommandText("hello")).toEqual({ kind: "NotACommand" });
  });
});

describe("parseArgvIntoSchema", () => {
  test("maps positional tokens to a field", () => {
    const schema = z.object({ modelId: z.string().optional() });
    expect(parseArgvIntoSchema(schema, ["gpt-5"], { positionalField: "modelId" })).toEqual({
      modelId: "gpt-5",
    });
  });

  test("combines positional and flag tokens", () => {
    const schema = z.object({
      variant: z.enum(["latest", "simplified", "full"]).optional(),
    });
    expect(parseArgvIntoSchema(schema, ["--variant", "full"])).toEqual({ variant: "full" });
  });
});

describe("CommandRegistry", () => {
  test("runs hierarchical commands", async () => {
    const registry = new CommandRegistry<{ value: string }>();
    registry.register("job", "ping", {
      handler: (ctx) => {
        ctx.value = "pong";
      },
    });

    const ctx = { value: "" };
    expect(await registry.run("job", "ping", ctx, [])).toBe("ok");
    expect(ctx.value).toBe("pong");
  });

  test("dispatches slash-style command text", async () => {
    const registry = new CommandRegistry<{ n: number }>();
    registry.register("job", "list", {
      handler: (ctx) => {
        ctx.n = 1;
      },
    });
    const ctx = { n: 0 };
    expect(await registry.dispatch("/job list", ctx)).toBe("handled");
    expect(ctx.n).toBe(1);
  });
});

describe("SlashCommandRegistry", () => {
  test("dispatches registered commands", async () => {
    const registry = new SlashCommandRegistry<{ value: string }>();
    registry.register({
      name: "ping",
      handler: (ctx) => {
        ctx.value = "pong";
      },
    });

    const ctx = { value: "" };
    expect(await registry.dispatch("/ping", ctx)).toBe("handled");
    expect(ctx.value).toBe("pong");
  });

  test("returns unknown command for missing handlers", async () => {
    const registry = new SlashCommandRegistry<Record<string, never>>();
    const result = await registry.dispatch("/nope", {});
    expect(result).toEqual({
      kind: "error",
      code: "UNKNOWN_COMMAND",
      message: "Unknown command: /nope",
    });
  });
});

import { z } from "zod";

// --- Types ---

export type CommandErrorCode =
  | "NOT_A_COMMAND"
  | "UNKNOWN_COMMAND"
  | "PARSE_ERROR"
  | "INVALID_ARGS"
  | "PERMISSION_DENIED"
  | "HANDLER_ERROR";

export type CommandErrorResult = {
  kind: "error";
  code: CommandErrorCode;
  message: string;
  tokenIndex?: number;
};

export type ParseResult =
  | { kind: "NotACommand" }
  | { kind: "ParseError"; code: "PARSE_ERROR"; message: string; tokenIndex?: number }
  | { kind: "ParsedCommand"; name: string; argv: string[] };

// --- Tokenization (shell-ish) ---

export function tokenizeCommandText(input: string): { tokens: string[]; parseError?: { message: string; tokenIndex: number } } {
  const tokens: string[] = [];
  let i = 0;

  const isWhitespace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";

  while (i < input.length) {
    while (i < input.length && isWhitespace(input[i]!)) i++;
    if (i >= input.length) break;

    const start = i;
    const ch = input[i]!;

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let buf = "";
      let tokenIndex = tokens.length;
      while (i < input.length) {
        const c = input[i]!;
        if (c === quote) {
          i++;
          tokens.push(buf);
          tokenIndex = -1;
          break;
        }
        if (quote === '"' && c === "\\") {
          const next = input[i + 1];
          if (next === undefined) {
            return { tokens, parseError: { message: "Dangling escape", tokenIndex: tokenIndex >= 0 ? tokenIndex : start } };
          }
          buf += next;
          i += 2;
          continue;
        }
        buf += c;
        i++;
      }
      if (i >= input.length && tokens.length === 0) {
        return { tokens, parseError: { message: "Unterminated quoted string", tokenIndex: start } };
      }
      continue;
    }

    let buf = "";
    while (i < input.length && !isWhitespace(input[i]!)) {
      const c = input[i]!;
      if (c === "\\") {
        const next = input[i + 1];
        if (next !== undefined && (next === '"' || next === "'" || next === "\\")) {
          buf += next;
          i += 2;
          continue;
        }
        buf += c;
        i++;
        continue;
      }
      buf += c;
      i++;
    }
    tokens.push(buf);
  }

  return { tokens };
}

export function parseCommandText(input: string): ParseResult {
  const trimmed = input.trim();
  if (!trimmed) return { kind: "NotACommand" };
  if (!trimmed.startsWith("/")) return { kind: "NotACommand" };

  const { tokens, parseError } = tokenizeCommandText(trimmed);
  if (parseError) {
    return { kind: "ParseError", code: "PARSE_ERROR", message: parseError.message, tokenIndex: parseError.tokenIndex };
  }

  if (tokens.length === 0) return { kind: "NotACommand" };

  const first = tokens[0];
  if (!first.startsWith("/")) return { kind: "NotACommand" };

  const name = first.slice(1);
  if (!name) return { kind: "ParseError", code: "PARSE_ERROR", message: "Missing command name", tokenIndex: 0 };

  const argv = tokens.slice(1);
  return { kind: "ParsedCommand", name, argv };
}

// --- Args parsing (flag-style + optional positional) ---

function coercePrimitive(value: string): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value !== "" && !Number.isNaN(Number(value)) && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function parseFlagTokens(tokens: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t.startsWith("--")) {
      const without = t.slice(2);
      const eq = without.indexOf("=");
      if (eq >= 0) {
        const key = without.slice(0, eq);
        const raw = without.slice(eq + 1);
        out[key.replace(/-/g, "_")] = coercePrimitive(raw);
        i++;
        continue;
      }

      const key = without;
      const next = tokens[i + 1];
      if (next && !next.startsWith("-")) {
        out[key.replace(/-/g, "_")] = coercePrimitive(next);
        i += 2;
        continue;
      }

      out[key.replace(/-/g, "_")] = true;
      i++;
      continue;
    }

    throw { kind: "error", code: "PARSE_ERROR" as const, message: `Unexpected positional token: ${t}`, tokenIndex: i };
  }
  return out;
}

function schemaParseError<T>(schema: z.ZodType<T>, raw: Record<string, unknown>): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const issues = res.error.issues.map((iss) => ({ path: iss.path.join("."), message: iss.message }));
    throw {
      kind: "error",
      code: "INVALID_ARGS" as const,
      message: "Invalid args",
      details: issues,
    } as any;
  }
  return res.data;
}

/** Parse argv into a zod schema — flags plus an optional single positional field. */
export function parseArgvIntoSchema<T>(
  schema: z.ZodType<T>,
  tokens: string[],
  options?: { positionalField?: string },
): T {
  const flagStart = tokens.findIndex((t) => t.startsWith("-"));
  const positionalTokens = flagStart < 0 ? tokens : tokens.slice(0, flagStart);
  const flagTokens = flagStart < 0 ? [] : tokens.slice(flagStart);

  const raw: Record<string, unknown> = {};
  if (options?.positionalField) {
    if (positionalTokens.length > 0) {
      raw[options.positionalField] = positionalTokens.join(" ");
    }
  } else if (positionalTokens.length > 0) {
    throw {
      kind: "error",
      code: "PARSE_ERROR" as const,
      message: `Unexpected positional token: ${positionalTokens[0]}`,
      tokenIndex: 0,
    };
  }

  Object.assign(raw, parseFlagTokens(flagTokens));
  return schemaParseError(schema, raw);
}

// --- Flat slash-command registry (TUI slash commands) ---

export type SlashCommandSpec<TCtx, TArgs = void> = {
  name: string;
  aliases?: string[];
  description?: string;
  argsSchema?: z.ZodType<TArgs>;
  positionalField?: string;
  handler: (ctx: TCtx, args: TArgs, raw: string) => Promise<void> | void;
};

export type SlashDispatchResult = "not_a_command" | "handled" | CommandErrorResult;

export class SlashCommandRegistry<TCtx> {
  private specs = new Map<string, SlashCommandSpec<TCtx, unknown>>();
  private aliasToName = new Map<string, string>();

  register<TArgs>(spec: SlashCommandSpec<TCtx, TArgs>): void {
    this.specs.set(spec.name, spec as SlashCommandSpec<TCtx, unknown>);
    for (const alias of spec.aliases ?? []) {
      this.aliasToName.set(alias, spec.name);
    }
  }

  listCommands(): Array<{ name: string; description?: string; aliases?: string[] }> {
    return [...this.specs.values()].map((s) => ({
      name: s.name,
      description: s.description,
      aliases: s.aliases,
    }));
  }

  async dispatch(
    text: string,
    ctx: TCtx,
    options?: { resolveAlias?: (name: string, argv: string[]) => { name: string; argv: string[] } },
  ): Promise<SlashDispatchResult> {
    const parsed = parseCommandText(text);
    if (parsed.kind === "NotACommand") return "not_a_command";
    if (parsed.kind === "ParseError") {
      return { kind: "error", code: "PARSE_ERROR", message: parsed.message, tokenIndex: parsed.tokenIndex };
    }

    const resolved = options?.resolveAlias?.(parsed.name, parsed.argv) ?? {
      name: this.aliasToName.get(parsed.name) ?? parsed.name,
      argv: parsed.argv,
    };
    const spec = this.specs.get(resolved.name);
    if (!spec) {
      return {
        kind: "error",
        code: "UNKNOWN_COMMAND",
        message: `Unknown command: /${parsed.name}`,
      };
    }

    let args: unknown = undefined;
    if (spec.argsSchema) {
      try {
        args = parseArgvIntoSchema(spec.argsSchema, resolved.argv, {
          positionalField: spec.positionalField,
        });
      } catch (e) {
        if (e && typeof e === "object" && "code" in (e as object)) return e as CommandErrorResult;
        return { kind: "error", code: "HANDLER_ERROR", message: (e as Error).message ?? "Invalid args" };
      }
    }

    try {
      await spec.handler(ctx, args as never, text.trim());
      return "handled";
    } catch (e) {
      return { kind: "error", code: "HANDLER_ERROR", message: (e as Error).message ?? "Command failed" };
    }
  }
}

// --- Hierarchical command registry (CLI /job list, agent tool dispatch) ---

export type CommandHandlerResult = "ok" | CommandErrorResult;

export type GroupCommandSpec<TCtx, TArgs = void> = {
  description?: string;
  argsSchema?: z.ZodType<TArgs>;
  positionalField?: string;
  handler: (ctx: TCtx, args: TArgs) => Promise<void> | void;
};

export class CommandRegistry<TCtx> {
  private groups = new Map<string, Map<string, GroupCommandSpec<TCtx, unknown>>>();

  register<TArgs>(group: string, subcommand: string, spec: GroupCommandSpec<TCtx, TArgs>): void {
    if (!this.groups.has(group)) this.groups.set(group, new Map());
    this.groups.get(group)!.set(subcommand, spec as GroupCommandSpec<TCtx, unknown>);
  }

  listCommands(): Array<{ group: string; name: string; description?: string }> {
    const out: Array<{ group: string; name: string; description?: string }> = [];
    for (const [group, subs] of this.groups) {
      for (const [name, spec] of subs) {
        out.push({ group, name, description: spec.description });
      }
    }
    return out;
  }

  async run(
    group: string,
    subcommand: string,
    ctx: TCtx,
    argv: string[],
  ): Promise<CommandHandlerResult | "unknown"> {
    const spec = this.groups.get(group)?.get(subcommand);
    if (!spec) return "unknown";

    let args: unknown = undefined;
    if (spec.argsSchema) {
      try {
        args = parseArgvIntoSchema(spec.argsSchema, argv, {
          positionalField: spec.positionalField,
        });
      } catch (e) {
        if (e && typeof e === "object" && "code" in (e as object)) return e as CommandErrorResult;
        return { kind: "error", code: "HANDLER_ERROR", message: (e as Error).message ?? "Invalid args" };
      }
    } else if (argv.length > 0) {
      return {
        kind: "error",
        code: "PARSE_ERROR",
        message: `Unexpected argument: ${argv[0]}`,
      };
    }

    try {
      await spec.handler(ctx, args as never);
      return "ok";
    } catch (e) {
      return { kind: "error", code: "HANDLER_ERROR", message: (e as Error).message ?? "Command failed" };
    }
  }

  async dispatch(text: string, ctx: TCtx): Promise<SlashDispatchResult> {
    const parsed = parseCommandText(text);
    if (parsed.kind === "NotACommand") return "not_a_command";
    if (parsed.kind === "ParseError") {
      return { kind: "error", code: "PARSE_ERROR", message: parsed.message, tokenIndex: parsed.tokenIndex };
    }

    const [subcommand, ...argv] = parsed.argv;
    if (!subcommand) {
      return {
        kind: "error",
        code: "INVALID_ARGS",
        message: `Missing subcommand for /${parsed.name}`,
      };
    }

    const result = await this.run(parsed.name, subcommand, ctx, argv);
    if (result === "unknown") {
      return {
        kind: "error",
        code: "UNKNOWN_COMMAND",
        message: `Unknown command: /${parsed.name} ${subcommand}`,
      };
    }
    if (result === "ok") return "handled";
    return result;
  }
}

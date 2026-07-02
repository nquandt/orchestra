/**
 * Minimal readline helpers for guided CLI flows (non-bunli interactive input).
 */
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

async function createInterface() {
  return readline.createInterface({ input, output });
}

/** Ask a question; empty input returns defaultValue when provided. */
export async function ask(question: string, defaultValue?: string): Promise<string> {
  const rl = await createInterface();
  try {
    const suffix =
      defaultValue !== undefined && defaultValue !== "" ? ` [${defaultValue}]` : "";
    const answer = (await rl.question(`${question}${suffix}: `)).trim();
    if (!answer && defaultValue !== undefined) return defaultValue;
    return answer;
  } finally {
    rl.close();
  }
}

/** Ask a yes/no question; default when user presses enter. */
export async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const hint = defaultYes ? "Y/n" : "y/N";
  const answer = (await ask(`${question} (${hint})`)).toLowerCase();
  if (!answer) return defaultYes;
  return answer === "y" || answer === "yes";
}

/** Pick one of the listed choices (1-based index). */
export async function choose(question: string, choices: string[], defaultIndex = 0): Promise<number> {
  console.log(question);
  for (let i = 0; i < choices.length; i++) {
    const marker = i === defaultIndex ? "*" : " ";
    console.log(`  ${i + 1}${marker} ${choices[i]}`);
  }
  const raw = await ask(`Choice (1-${choices.length})`, String(defaultIndex + 1));
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n) || n < 1 || n > choices.length) {
    return defaultIndex;
  }
  return n - 1;
}

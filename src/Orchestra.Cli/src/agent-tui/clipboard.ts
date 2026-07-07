import { spawn } from "node:child_process";
import { platform } from "node:os";

export async function copyToClipboard(text: string): Promise<void> {
  const os = platform();
  const cmd = os === "darwin" ? "pbcopy" : os === "win32" ? "clip" : "xclip";
  const args = cmd === "xclip" ? ["-selection", "clipboard"] : [];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    proc.stderr.on("data", (chunk) => {
      err += String(chunk);
    });
    proc.on("error", (e) => reject(e));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.trim() || `${cmd} exited with code ${code ?? "unknown"}`));
    });
    proc.stdin.write(text);
    proc.stdin.end();
  });
}

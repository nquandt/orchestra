/** @jsxImportSource @opentui/react */
import { useEffect } from "react";
import { useKeyboard } from "@bunli/tui";
import { useRuntime } from "@bunli/runtime/app";

/**
 * Full-screen error shown when `--remote` preflight fails. In an interactive
 * terminal bunli only runs `render` (never `handler`), so printing to stderr
 * is invisible — the error must be rendered inside the TUI itself.
 */
export function PreflightErrorScreen({ message }: { message: string }) {
  const runtime = useRuntime();

  useEffect(() => {
    process.exitCode = 2;
  }, []);

  useKeyboard(() => runtime.exit());

  return (
    <box flexDirection="column" style={{ width: "100%", height: "100%", padding: 1 }}>
      <box border flexDirection="column" style={{ padding: 1 }}>
        <text content="✗ Cannot start remote session" />
        <text content="" />
        {message.split("\n").map((line, i) => (
          <text key={i} content={line} />
        ))}
        <text content="" />
        <text content="Fix the issue above and rerun `orca agent tui --remote`. Press any key to exit." />
      </box>
    </box>
  );
}

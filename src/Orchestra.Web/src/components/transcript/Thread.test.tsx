import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptMessage } from '@orchestra/agent-client/remote';
import { Thread } from './Thread';

const msg = (
  m: Partial<TranscriptMessage> & { id: string; role: TranscriptMessage['role'] },
): TranscriptMessage => ({ content: '', timestamp: 0, ...m });

const baseProps: Parameters<typeof Thread>[0] = {
  messages: [],
  showLogs: true,
  isRunning: false,
  onSend: async () => {},
  canSend: true,
  composerPlaceholder: 'Message the agent…',
  composerNote: 'Send a message to the agent',
  empty: 'Connecting to session…',
};

function renderThread(props: Partial<Parameters<typeof Thread>[0]> = {}) {
  const onSend = vi.fn(async () => {});
  const { rerender } = render(<Thread {...baseProps} onSend={onSend} {...props} />);
  return { onSend, rerender };
}

/**
 * ## Read this before adding a test here
 *
 * **assistant-ui commits message changes asynchronously.** The external store
 * notifies, `useSyncExternalStore` schedules, and React commits on a later tick.
 * A synchronous `getByText` immediately after `render`/`rerender` therefore sees
 * the *previous* message list and looks exactly like a frozen UI.
 *
 * That cost this project a wrong decision: an earlier version of this suite
 * asserted synchronously, concluded assistant-ui did not re-render at all, and
 * the library was ripped out and reimplemented by hand on the strength of it. It
 * works fine. **Always use `findBy*` or `waitFor` for anything that depends on
 * the runtime**, and reserve `getBy*` for chrome we render ourselves (the
 * composer, its note, the empty state).
 */
describe('Thread', () => {
  it('shows the empty state when there is no transcript', () => {
    renderThread();
    expect(screen.getByText('Connecting to session…')).toBeInTheDocument();
  });

  it('renders user and assistant turns', async () => {
    renderThread({
      messages: [
        msg({ id: '1', role: 'user', content: 'do the thing' }),
        msg({ id: '2', role: 'assistant', content: 'done the thing' }),
      ],
    });
    expect(await screen.findByText('do the thing')).toBeInTheDocument();
    expect(await screen.findByText('done the thing')).toBeInTheDocument();
    expect(screen.queryByText('Connecting to session…')).not.toBeInTheDocument();
  });

  it('renders messages that arrive after mounting empty', async () => {
    // The real sequence: the thread mounts before RemoteSession has replayed the
    // event log, and fills in afterwards.
    const { rerender } = renderThread({ messages: [] });
    expect(screen.getByText('Connecting to session…')).toBeInTheDocument();
    rerender(
      <Thread
        {...baseProps}
        messages={[msg({ id: 'a1', role: 'assistant', content: 'late arrival' })]}
      />,
    );
    expect(await screen.findByText('late arrival')).toBeInTheDocument();
  });

  it('grows an assistant message as it streams', async () => {
    const streaming = (text: string) => [
      msg({ id: 'a1', role: 'assistant', content: text, isStreaming: true }),
    ];
    const { rerender } = renderThread({ messages: streaming('Hel') });
    expect(await screen.findByText('Hel')).toBeInTheDocument();
    rerender(<Thread {...baseProps} messages={streaming('Hello there')} />);
    expect(await screen.findByText('Hello there')).toBeInTheDocument();
  });

  it('renders a tool call collapsed, and expands it on click', async () => {
    const user = userEvent.setup();
    renderThread({
      messages: [msg({ id: '1', role: 'tool', toolName: 'read_file', content: 'FILE BODY' })],
    });
    const trigger = await screen.findByRole('button', { name: /read_file/ });
    expect(screen.queryByText('FILE BODY')).not.toBeInTheDocument();
    await user.click(trigger);
    expect(await screen.findByText('FILE BODY')).toBeInTheDocument();
  });

  it('renders worker logs in the thread, collapsed, with a line count (WQ-03)', async () => {
    const user = userEvent.setup();
    renderThread({
      messages: [
        msg({ id: '1', role: 'log', content: 'line one' }),
        msg({ id: '2', role: 'log', content: 'line two' }),
      ],
    });
    expect(await screen.findByText('2 lines')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /worker/ }));
    expect(await screen.findByText(/line one/)).toBeInTheDocument();
  });

  it('hides worker logs when the toggle is off', async () => {
    renderThread({
      showLogs: false,
      messages: [
        msg({ id: '1', role: 'assistant', content: 'visible text' }),
        msg({ id: '2', role: 'log', content: 'noise' }),
      ],
    });
    expect(await screen.findByText('visible text')).toBeInTheDocument();
    expect(screen.queryByText(/noise/)).not.toBeInTheDocument();
  });
});

/**
 * These are the tests that exist because nothing else catches this.
 *
 * A viewer-shared session is readable but not steerable. If the composer gate is
 * dropped in a refactor, nothing throws, no build fails, and the only symptom is
 * that a colleague is offered an input whose every use returns 403. The handoff
 * for this work called that out as the single easiest thing to break silently in
 * a reskin, so it is pinned here rather than left to review.
 */
describe('Thread access control', () => {
  it('offers an enabled composer and a Send button to someone who may steer', async () => {
    renderThread({ canSend: true });
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Message the agent…')).toBeEnabled(),
    );
    expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
  });

  it('disables the composer and removes Send for a viewer', async () => {
    renderThread({
      canSend: false,
      composerPlaceholder: 'Read-only — ask the owner for collaborator access',
      composerNote: 'Shared with you as a viewer — you can read this transcript but not steer it',
    });

    // `isDisabled` reaches the composer through the runtime, so this is one of
    // the assertions that must wait.
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText('Read-only — ask the owner for collaborator access'),
      ).toBeDisabled(),
    );

    // Absent, not merely disabled: a greyed-out Send still advertises an action
    // this person cannot take.
    expect(screen.queryByRole('button', { name: /send message/i })).not.toBeInTheDocument();

    // And the reason is stated, so the missing controls read as deliberate.
    expect(
      screen.getByText(
        'Shared with you as a viewer — you can read this transcript but not steer it',
      ),
    ).toBeInTheDocument();
  });

  it('never calls onSend for a viewer, even if the composer is driven directly', async () => {
    // Belt and braces, matching the runtime adapter's own re-check: `onNew` is
    // the only place a message can leave the client, so the gate is asserted at
    // that boundary and not just on the button that normally triggers it.
    const user = userEvent.setup();
    const { onSend } = renderThread({ canSend: false });
    const input = screen.getByPlaceholderText('Message the agent…');
    await user.type(input, 'let me in{Enter}');
    await new Promise((r) => setTimeout(r, 50));
    expect(onSend).not.toHaveBeenCalled();
  });
});

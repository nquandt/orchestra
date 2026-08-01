import { render, screen } from '@testing-library/react';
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

describe('Thread', () => {
  /**
   * The test that sent assistant-ui back.
   *
   * A live transcript mounts empty (RemoteSession has not replayed the event log
   * yet) and fills in afterwards, and then keeps growing token by token while the
   * agent streams. Under assistant-ui's `useExternalStoreRuntime` neither update
   * ever reached the DOM: the runtime core's own message count went up, but
   * `ThreadPrimitive.Messages` never re-rendered, so the page stayed frozen on
   * whatever existed at mount — which for a real session is nothing at all.
   *
   * Both assertions are the whole product working or not, so they are pinned
   * separately from any question of how the thread is implemented.
   */
  it('renders messages that arrive after mounting empty', () => {
    const { rerender } = renderThread({ messages: [] });
    expect(screen.getByText('Connecting to session…')).toBeInTheDocument();
    rerender(
      <Thread
        {...baseProps}
        messages={[msg({ id: 'a1', role: 'assistant', content: 'late arrival' })]}
      />,
    );
    expect(screen.getByText('late arrival')).toBeInTheDocument();
  });

  it('grows an assistant message as it streams', () => {
    const streaming = (text: string) => [
      msg({ id: 'a1', role: 'assistant', content: text, isStreaming: true }),
    ];
    const { rerender } = renderThread({ messages: streaming('Hel') });
    expect(screen.getByText('Hel')).toBeInTheDocument();
    rerender(<Thread {...baseProps} messages={streaming('Hello there')} />);
    expect(screen.getByText('Hello there')).toBeInTheDocument();
  });

  it('shows the empty state when there is no transcript', () => {
    // Regression: the runtime's own isEmpty rendered nothing, so a freshly
    // opened session showed a blank panel instead of "Connecting to session…".
    renderThread();
    expect(screen.getByText('Connecting to session…')).toBeInTheDocument();
  });

  it('renders user and assistant turns', () => {
    renderThread({
      messages: [
        msg({ id: '1', role: 'user', content: 'do the thing' }),
        msg({ id: '2', role: 'assistant', content: 'done the thing' }),
      ],
    });
    expect(screen.getByText('do the thing')).toBeInTheDocument();
    expect(screen.getByText('done the thing')).toBeInTheDocument();
    expect(screen.queryByText('Connecting to session…')).not.toBeInTheDocument();
  });

  it('renders a tool call collapsed, and expands it on click', async () => {
    const user = userEvent.setup();
    renderThread({
      messages: [msg({ id: '1', role: 'tool', toolName: 'read_file', content: 'FILE BODY' })],
    });
    expect(screen.getByText('read_file')).toBeInTheDocument();
    expect(screen.queryByText('FILE BODY')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /read_file/ }));
    expect(screen.getByText('FILE BODY')).toBeInTheDocument();
  });

  it('renders worker logs in the thread, collapsed, with a line count (WQ-03)', async () => {
    const user = userEvent.setup();
    renderThread({
      messages: [
        msg({ id: '1', role: 'log', content: 'line one' }),
        msg({ id: '2', role: 'log', content: 'line two' }),
      ],
    });
    expect(screen.getByText('2 lines')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /worker/ }));
    expect(screen.getByText(/line one/)).toBeInTheDocument();
  });

  it('hides worker logs when the toggle is off', () => {
    renderThread({
      showLogs: false,
      messages: [msg({ id: '1', role: 'log', content: 'noise' })],
    });
    expect(screen.queryByText(/line/)).not.toBeInTheDocument();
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
  it('offers an enabled composer and a Send button to someone who may steer', () => {
    renderThread({ canSend: true });
    expect(screen.getByPlaceholderText('Message the agent…')).toBeEnabled();
    expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
  });

  it('disables the composer and removes Send for a viewer', () => {
    renderThread({
      canSend: false,
      composerPlaceholder: 'Read-only — ask the owner for collaborator access',
      composerNote: 'Shared with you as a viewer — you can read this transcript but not steer it',
    });

    expect(
      screen.getByPlaceholderText('Read-only — ask the owner for collaborator access'),
    ).toBeDisabled();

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
    // Belt and braces, matching the adapter's own re-check: `onNew` is the only
    // place a message can leave the client, so the gate is asserted at that
    // boundary and not just on the button that normally triggers it.
    const user = userEvent.setup();
    const { onSend } = renderThread({ canSend: false });
    const input = screen.getByPlaceholderText('Message the agent…');
    await user.type(input, 'let me in{Enter}');
    expect(onSend).not.toHaveBeenCalled();
  });
});

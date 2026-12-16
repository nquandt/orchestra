import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Avatar } from "../src/components/ui/avatar.tsx";
import { FilterButton } from "../src/components/ui/filter-button.tsx";
import { KeyCap, KeySequence } from "../src/components/ui/key-cap.tsx";
import { Meta } from "../src/components/ui/meta.tsx";
import { SegmentedGroup } from "../src/components/ui/segmented-group.tsx";
import { Status, type StatusState } from "../src/components/ui/status.tsx";
import type { AgentRequest } from "@orchestra/client-core/types.ts";
import { RequestCard } from "../src/components/requests.tsx";
import { Tag } from "../src/components/ui/tag.tsx";
import { Filter } from "lucide-react";

const states: readonly [StatusState, string, string][] = [
  ["needsYou", "Needs you", "text-warn"],
  ["running", "Running", "text-info"],
  ["inReview", "In review", "text-violet"],
  ["done", "Done", "text-ok"],
  ["failed", "Failed", "text-danger"],
  ["ready", "Ready", "text-muted-foreground"],
  ["proposed", "Proposed", "text-faint"],
  ["settled", "Settled", "text-faint"],
];

test("Status renders every v4.4 state glyph and the 14 px glyph-only row form", () => {
  const html = renderToStaticMarkup(
    <div>{states.map(([state]) => <Status key={state} state={state} />)}<Status state="running" glyphOnly /></div>,
  );
  for (const [, label, color] of states) {
    expect(html).toContain(label);
    expect(html).toContain(color);
  }
  expect(html).toContain('role="img" aria-label="Running"');
  expect(html).toContain('width="14" height="14"');
});

test("SegmentedGroup exposes the selected segment, counts, and radio semantics", () => {
  const html = renderToStaticMarkup(
    <SegmentedGroup
      aria-label="Inbox view"
      value="needs"
      onChange={() => {}}
      options={[
        { value: "needs", label: "Needs you", count: 3 },
        { value: "updates", label: "Updates", count: 8 },
        { value: "all", label: "All" },
      ]}
    />,
  );
  expect(html).toContain('role="radiogroup" aria-label="Inbox view"');
  expect(html).toContain('role="radio" aria-checked="true"');
  expect(html).toContain('data-text="Needs you"');
  expect(html).toContain(">3</span>");
  expect(html).toContain(">8</span>");
});

test("FilterButton shows a set value and a separately named clear action", () => {
  const html = renderToStaticMarkup(
    <FilterButton label="State" icon={Filter} value="Needs you" onClear={() => {}}>
      {(close) => <button onClick={close}>Choose state</button>}
    </FilterButton>,
  );
  expect(html).toContain("State: Needs you");
  expect(html).toContain('aria-label="Clear State filter"');
  expect(html).toContain('aria-haspopup="menu"');
});

test("KeyCap and KeySequence render one cap per key with then between steps", () => {
  const html = renderToStaticMarkup(<div><KeyCap>Enter</KeyCap><KeySequence keys={["G", "I"]} /></div>);
  expect(html).toContain("Enter");
  expect(html).toContain("G");
  expect(html).toContain("then");
  expect(html).toContain("I");
});

test("Tag renders label hues as a dot and text", () => {
  const html = renderToStaticMarkup(<div><Tag hue="teal">web</Tag><Tag hue="pink">billing</Tag></div>);
  expect(html).toContain("text-tag-teal");
  expect(html).toContain("text-tag-pink");
  expect(html.match(/rounded-full bg-current/g)).toHaveLength(2);
});

test("Avatar distinguishes circular people from spark agents", () => {
  const html = renderToStaticMarkup(
    <div><Avatar kind="person" initials="AM" label="Alex" /><Avatar kind="agent" label="Release helper" /></div>,
  );
  expect(html).toContain("rounded-full");
  expect(html).toContain("rounded-[5px]");
  expect(html).toContain("AM");
  expect(html).toContain("Release helper");
  expect(html).toContain("fill=\"currentColor\"");
});

test("Meta separates its parts with middle dots", () => {
  const html = renderToStaticMarkup(<Meta parts={["Billing", "PR #218", "Review requested"]} />);
  expect(html).toContain("Billing");
  expect(html).toContain("PR #218");
  expect(html).toContain("Review requested");
  expect(html.match(/aria-hidden="true">·<\/span>/g)).toHaveLength(2);
});

test("the lead question uses the flat warning block and the answer controls", () => {
  const request: AgentRequest = {
    id: "question-1",
    kind: "question",
    title: "Push the release tag?",
    questions: [{ id: "q1", text: "Push the release tag?", options: [], multiSelect: false }],
  };
  const html = renderToStaticMarkup(<RequestCard req={request} presentation="lead" onAnswer={() => {}} />);
  expect(html).toContain("The lead asks you");
  expect(html).toContain("bg-warn-bg");
  expect(html).toContain('placeholder="Your answer"');
  expect(html).toContain("Answer");
  expect(html).toContain("Not now");
  expect(html).not.toContain("bg-violet-bg/60");
});

/**
 * Patch the page of the frame to new HTML, node by node, so that a render keeps the focus, the caret and what a person
 * typed in an input (a full `innerHTML` would lose them).
 */
export function morph(root: Element, html: string): void {
  const template = root.ownerDocument.createElement("template");
  template.innerHTML = html;
  morphChildren(root, template.content);
}

function morphChildren(from: ParentNode, to: ParentNode): void {
  const before = Array.from(from.childNodes);
  const after = Array.from(to.childNodes);
  for (let i = 0; i < after.length; i++) {
    const next = after[i]!;
    const current = before[i];
    if (!current) {
      from.appendChild(next);
      continue;
    }
    if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
      from.replaceChild(next, current);
      continue;
    }
    if (current.nodeType === 3 || current.nodeType === 8) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
      continue;
    }
    if (current instanceof Element && next instanceof Element) {
      syncAttributes(current, next);
      morphChildren(current, next);
    }
  }
  for (let i = after.length; i < before.length; i++) before[i]!.remove();
}

function syncAttributes(current: Element, next: Element): void {
  for (const attr of Array.from(current.attributes)) {
    if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  }
  for (const attr of Array.from(next.attributes)) {
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  }
  // An input that the person is typing in keeps its value.
  if ((current instanceof HTMLInputElement || current instanceof HTMLTextAreaElement) && current.ownerDocument.activeElement !== current) {
    const value = next.getAttribute("value");
    if (value !== null && current.value !== value) current.value = value;
  }
}

import { fromMarkdown } from 'mdast-util-from-markdown';

function walk(node, visit) {
  visit(node);
  if (node.children) for (const child of node.children) walk(child, visit);
}

function range(node) {
  return { start: node.position?.start.offset ?? 0, end: node.position?.end.offset ?? 0 };
}

// Preserve sibling/subsection relationships when pasted content starts too deep.
// The article title owns H1; the body starts at H2 and never skips a level.
function headingLevels(headings) {
  const stack = [];
  return headings.map(node => {
    const original = Math.max(2, node.depth);
    while (stack.length && stack.at(-1).original >= original) stack.pop();
    const depth = Math.min(original, (stack.at(-1)?.depth ?? 1) + 1);
    stack.push({ original, depth });
    return depth;
  });
}

export function remarkBlogHeadings() {
  return tree => {
    const headings = [];
    walk(tree, node => { if (node.type === 'heading') headings.push(node); });
    const levels = headingLevels(headings);
    headings.forEach((node, index) => { node.depth = levels[index]; });
  };
}

export function inspectMarkdown(value) {
  const tree = fromMarkdown(value);
  const definitions = new Map();
  const headings = [];
  const images = [];
  const code = [];
  walk(tree, node => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if (node.type === 'heading') headings.push(node);
    if (node.type === 'code') code.push(range(node));
  });
  walk(tree, node => {
    if (!['image', 'imageReference'].includes(node.type)) return;
    const target = node.type === 'image' ? node : definitions.get(node.identifier);
    if (!target) return;
    images.push({ ...range(node), alt: node.alt || '', url: target.url, title: target.title || '' });
  });
  const levels = headingLevels(headings);
  return {
    images,
    code,
    headings: headings.map((node, index) => ({
      ...range(node), depth: node.depth, renderedDepth: levels[index],
      contentStart: node.children[0]?.position?.start.offset ?? node.position.end.offset,
      contentEnd: node.children.at(-1)?.position?.end.offset ?? node.position.end.offset,
    })),
  };
}

export function headingContext(value, selection, inspected = inspectMarkdown(value)) {
  const current = inspected.headings.find(heading => selection.start >= heading.start && selection.start <= heading.end);
  const previous = inspected.headings.filter(heading => heading.end < (current?.start ?? selection.start)).at(-1);
  const inCode = inspected.code.some(code => selection.start >= code.start && selection.start <= code.end);
  return { current, inCode, maxDepth: Math.min(6, (previous?.renderedDepth ?? 1) + 1) };
}

export function changeHeading(value, selection, requestedDepth) {
  const context = headingContext(value, selection);
  if (context.inCode) return { value, selection, message: 'Move the cursor outside the code block to change a heading.' };
  const depth = requestedDepth === 0 ? 0 : Math.min(context.maxDepth, Math.max(2, requestedDepth));
  let start, end, content;
  if (context.current) {
    ({ start, end } = context.current);
    content = value.slice(context.current.contentStart, context.current.contentEnd);
  } else {
    start = selection.start === 0 ? 0 : value.lastIndexOf('\n', selection.start - 1) + 1;
    const newline = value.indexOf('\n', selection.start);
    end = newline < 0 ? value.length : newline;
    content = value.slice(start, end).trim();
    // Lists and quotes have their own structure; avoid corrupting their markers.
    if (/^(?:>|[-+*]\s|\d+[.)]\s)/.test(content)) return { value, selection, message: 'Use a separate paragraph for this heading, outside the list or quote.' };
  }
  const prefix = depth ? `${'#'.repeat(depth)} ` : '';
  const replacement = prefix + (content || (depth ? 'Heading text' : 'Paragraph text'));
  return {
    value: value.slice(0, start) + replacement + value.slice(end),
    selection: { start: start + prefix.length, end: start + replacement.length },
    message: requestedDepth !== depth ? `Applied H${depth} to keep the heading hierarchy in order.` : '',
  };
}

export function imageMarkdown({ alt, url, title = '' }) {
  const label = alt.replace(/([\\[\]])/g, '\\$1').replace(/\r?\n/g, ' ');
  const target = url.replace(/</g, '%3C').replace(/>/g, '%3E');
  const caption = title ? ` "${title.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"` : '';
  return `![${label}](<${target}>${caption})`;
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { changeHeading, headingContext, imageMarkdown, inspectMarkdown, remarkBlogHeadings } from '../src/cms/markdownTools.mjs';

function headingDepths(tree) {
  const depths = [];
  function walk(node) {
    if (node.type === 'heading') depths.push(node.depth);
    for (const child of node.children || []) walk(child);
  }
  walk(tree);
  return depths;
}

test('published body reserves H1 for the title and preserves siblings while removing heading-level gaps', () => {
  const tree = fromMarkdown('# Pasted title\n\n#### Topic\n\n#### Another topic\n\n##### Detail\n\n## New section\n\n###### Nested detail');
  remarkBlogHeadings()(tree);
  assert.deepEqual(headingDepths(tree), [2, 3, 3, 4, 2, 3]);
  const siblings = fromMarkdown('### First section\n\n### Second section\n\n#### Child');
  remarkBlogHeadings()(siblings);
  assert.deepEqual(headingDepths(siblings), [2, 2, 3]);
  const code = fromMarkdown('```md\n# Code is not a heading\n```\n\n## Actual section');
  remarkBlogHeadings()(code);
  assert.deepEqual(headingDepths(code), [2]);
  assert.equal(code.children[0].value, '# Code is not a heading');
});

test('heading selector edits ATX/setext headings without stacking markers or losing inline formatting', () => {
  const source = '## Parent\n\n### **Existing heading** ###\n\nBody';
  const cursor = source.indexOf('Existing');
  const changed = changeHeading(source, { start: cursor, end: cursor }, 2);
  assert.equal(changed.value, '## Parent\n\n## **Existing heading**\n\nBody');
  assert.equal(changed.value.slice(changed.selection.start, changed.selection.end), '**Existing heading**');
  const setext = '## Parent\n\nExisting heading\n----------------\n\nBody';
  const setextCursor = setext.indexOf('Existing');
  assert.equal(changeHeading(setext, { start: setextCursor, end: setextCursor }, 3).value, '## Parent\n\n### Existing heading\n\nBody');
  assert.equal(changeHeading(setext, { start: setextCursor, end: setextCursor }, 0).value, '## Parent\n\nExisting heading\n\nBody');
});

test('heading edits protect code blocks and enforce the next available depth', () => {
  const source = '```md\n# Example\n```\n\nA paragraph';
  const cursor = source.indexOf('Example');
  assert.equal(headingContext(source, { start: cursor, end: cursor }).inCode, true);
  assert.equal(changeHeading(source, { start: cursor, end: cursor }, 2).value, source);
  const first = changeHeading('First section', { start: 2, end: 2 }, 6);
  assert.equal(first.value, '## First section');
  assert.match(first.message, /H2/);
  const nested = '## Section\n\nSubsection';
  const start = nested.indexOf('Subsection');
  assert.equal(changeHeading(nested, { start, end: start }, 6).value, '## Section\n\n### Subsection');
});

test('image inspection supports escaped alt text, parenthesized URLs and reference images but ignores code', () => {
  const source = '![A \\[chart\\]](<https://example.test/a(b).png> "A title")\n\n![Second image][shared]\n\n![Third image][shared]\n\n[shared]: <https://example.test/reference.png> "Reference title"\n\n```md\n![Not an image](/code.png)\n```';
  const { images } = inspectMarkdown(source);
  assert.equal(images.length, 3);
  assert.equal(images[0].alt, 'A [chart]');
  assert.equal(images[0].url, 'https://example.test/a(b).png');
  assert.equal(images[0].title, 'A title');
  assert.equal(images[1].url, 'https://example.test/reference.png');
  assert.equal(images[1].title, 'Reference title');
  const replacement = imageMarkdown({ ...images[1], alt: 'Updated [chart] \\ detail' });
  const updated = source.slice(0, images[1].start) + replacement + source.slice(images[1].end);
  const after = inspectMarkdown(updated).images;
  assert.equal(after[1].alt, 'Updated [chart] \\ detail');
  assert.equal(after[1].title, 'Reference title');
  assert.equal(after[2].alt, 'Third image');
  assert.equal(after[2].url, images[2].url);
  assert.ok(updated.includes('[shared]: <https://example.test/reference.png>'));
});

test('image serialization round-trips edited alt, empty decorative alt, titles and safe Markdown destinations', () => {
  const image = { alt: 'A [chart] \\ "quoted"', url: 'https://example.test/a(b).png?size=2&mode=dark', title: 'A "quoted" title' };
  const inspected = inspectMarkdown(imageMarkdown(image)).images[0];
  assert.equal(inspected.alt, image.alt);
  assert.equal(inspected.url, image.url);
  assert.equal(inspected.title, image.title);
  assert.equal(inspectMarkdown(imageMarkdown({ alt: '', url: '/decorative.png' })).images[0].alt, '');
  assert.equal(inspectMarkdown(imageMarkdown({ alt: 'angle', url: '/a<b>.png' })).images[0].url, '/a%3Cb%3E.png');
});

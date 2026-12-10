import type { Root } from 'mdast';

export type MarkdownRange = { start: number; end: number };
export type MarkdownImage = MarkdownRange & { alt: string; url: string; title: string };
export type MarkdownHeading = MarkdownRange & { depth: number; renderedDepth: number; contentStart: number; contentEnd: number };
export type MarkdownInspection = { images: MarkdownImage[]; headings: MarkdownHeading[]; code: MarkdownRange[] };
export function remarkBlogHeadings(): (tree: Root) => void;
export function inspectMarkdown(value: string): MarkdownInspection;
export function headingContext(value: string, selection: MarkdownRange, inspected?: MarkdownInspection): { current?: MarkdownHeading; inCode: boolean; maxDepth: number };
export function changeHeading(value: string, selection: MarkdownRange, requestedDepth: number): { value: string; selection: MarkdownRange; message: string };
export function imageMarkdown(image: Pick<MarkdownImage, 'alt' | 'url'> & { title?: string }): string;

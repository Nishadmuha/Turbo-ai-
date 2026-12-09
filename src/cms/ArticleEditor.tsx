import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

type Selection = { start: number; end: number };
const controlClass = "rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-sm text-slate-200 hover:border-blue-400 hover:bg-white/5 disabled:opacity-40";

function linkDestination(value: string) {
  const url = value.trim();
  if (!url || /[\s\\]/.test(url) || [...url].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return null;
  if (/^(\/(?!\/)|#)/.test(url)) return url;
  try {
    const parsed = new URL(url);
    if (!["https:", "http:", "mailto:"].includes(parsed.protocol)) return null;
    if (["https:", "http:"].includes(parsed.protocol) && (!parsed.hostname || parsed.username || parsed.password)) return null;
    return url;
  } catch { return null; }
}

export function ArticleEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const editorId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const linkUrlInput = useRef<HTMLInputElement>(null);
  const selection = useRef<Selection>({ start: 0, end: 0 });
  const [linkSelection, setLinkSelection] = useState<Selection | null>(null);
  const [linkText, setLinkText] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState("");

  useEffect(() => { if (linkSelection) linkUrlInput.current?.focus(); }, [linkSelection]);

  function rememberSelection() {
    if (textarea.current) selection.current = { start: textarea.current.selectionStart, end: textarea.current.selectionEnd };
  }
  function focusSelection(range: Selection) {
    selection.current = range;
    window.requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(range.start, range.end); });
  }
  function replace(range: Selection, text: string, selectedStart = text.length, selectedEnd = selectedStart) {
    const start = Math.min(range.start, value.length);
    const end = Math.min(Math.max(range.end, start), value.length);
    onChange(value.slice(0, start) + text + value.slice(end));
    focusSelection({ start: start + selectedStart, end: start + selectedEnd });
  }
  function wrap(marker: string, placeholder: string) {
    const range = selection.current;
    const text = value.slice(range.start, range.end) || placeholder;
    replace(range, `${marker}${text}${marker}`, marker.length, marker.length + text.length);
  }
  function prefixLines(prefix: string) {
    const range = selection.current;
    const start = range.start === 0 ? 0 : value.lastIndexOf("\n", range.start - 1) + 1;
    const nextBreak = value.indexOf("\n", range.end);
    const end = nextBreak < 0 ? value.length : nextBreak;
    const text = value.slice(start, end) || "Your text";
    const replacement = text.split("\n").map(line => `${prefix}${line}`).join("\n");
    replace({ start, end }, replacement, prefix.length, replacement.length);
  }
  function openLink() {
    const range = { ...selection.current };
    setLinkSelection(range);
    setLinkText(value.slice(range.start, range.end));
    setLinkUrl("");
    setLinkError("");
  }
  function closeLink() {
    if (linkSelection) focusSelection(linkSelection);
    setLinkSelection(null);
    setLinkError("");
  }
  function insertLink() {
    const destination = linkDestination(linkUrl);
    if (!destination) { setLinkError("Enter a valid https://, http://, mailto:, /page, or #section link."); return; }
    if (!linkText.trim()) { setLinkError("Enter the text readers should click."); return; }
    if (!linkSelection) return;
    const label = linkText.trim().replace(/([\\[\]])/g, "\\$1").replace(/\r?\n/g, " ");
    // Angle brackets preserve destinations containing parentheses in Markdown.
    const target = destination.replace(/</g, "%3C").replace(/>/g, "%3E");
    replace(linkSelection, `[${label}](<${target}>)`);
    setLinkSelection(null);
    setLinkError("");
  }
  function shortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (linkSelection) return;
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (!["k", "b", "i"].includes(key)) return;
    event.preventDefault();
    rememberSelection();
    if (key === "k") openLink();
    else wrap(key === "b" ? "**" : "*", key === "b" ? "bold text" : "italic text");
  }

  return <div className="space-y-3">
    <div role="group" aria-label="Article formatting" className="flex flex-wrap gap-2">
      <button type="button" className={`${controlClass} font-bold`} disabled={Boolean(linkSelection)} title="Bold (Ctrl/Cmd+B)" onClick={() => wrap("**", "bold text")}>Bold</button>
      <button type="button" className={`${controlClass} italic`} disabled={Boolean(linkSelection)} title="Italic (Ctrl/Cmd+I)" onClick={() => wrap("*", "italic text")}>Italic</button>
      <button type="button" className={controlClass} disabled={Boolean(linkSelection)} onClick={() => prefixLines("## ")}>Heading</button>
      <button type="button" className={controlClass} disabled={Boolean(linkSelection)} onClick={() => prefixLines("- ")}>Bullet list</button>
      <button type="button" className={controlClass} disabled={Boolean(linkSelection)} aria-expanded={Boolean(linkSelection)} aria-controls={`${editorId}-link`} title="Insert link (Ctrl/Cmd+K)" onClick={openLink}>Insert link</button>
    </div>
    {linkSelection && <fieldset id={`${editorId}-link`} className="space-y-3 rounded-lg border border-blue-400/40 bg-[#07111f] p-4" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); closeLink(); }
      else if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); insertLink(); }
    }}>
      <legend className="px-1 text-sm font-semibold text-blue-200">Insert a link</legend>
      <label className="block text-sm text-slate-200">Link text<input value={linkText} onChange={event => setLinkText(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-white" /></label>
      <label className="block text-sm text-slate-200">Link URL<input ref={linkUrlInput} value={linkUrl} onChange={event => setLinkUrl(event.target.value)} placeholder="https://example.com/page" inputMode="url" autoComplete="off" aria-describedby={`${editorId}-link-help`} className="mt-1 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-white" /></label>
      <p id={`${editorId}-link-help`} className="text-xs text-slate-400">Use a full website URL, /page, #section, or mailto: link.</p>
      {linkError && <p role="alert" className="text-sm text-rose-300">{linkError}</p>}
      <div className="flex flex-wrap gap-3"><button type="button" onClick={insertLink} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500">Add link</button><button type="button" onClick={closeLink} className={controlClass}>Cancel link</button></div>
    </fieldset>}
    <label className="block text-sm font-medium text-slate-200">Article (Markdown)
      <textarea ref={textarea} value={value} readOnly={Boolean(linkSelection)} rows={14} onChange={event => { onChange(event.target.value); rememberSelection(); }} onSelect={rememberSelection} onBlur={rememberSelection} onKeyDown={shortcut} aria-describedby={`${editorId}-help`} className="mt-1 block min-h-72 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-3 text-white outline-none focus:border-blue-400 read-only:opacity-70" />
    </label>
    <p id={`${editorId}-help`} className="text-xs text-slate-400">Select article text, then choose Insert link or a formatting button. Markdown is supported; raw HTML is not rendered.</p>
  </div>;
}

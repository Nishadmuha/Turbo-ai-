import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { mediaUrl, uploadMedia } from "./api";
import type { CmsMedia } from "./types";
import { changeHeading, headingContext, imageMarkdown, inspectMarkdown, type MarkdownImage, type MarkdownRange } from "./markdownTools.mjs";

type Selection = MarkdownRange;
const controlClass = "rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-sm text-slate-200 hover:border-blue-400 hover:bg-white/5 disabled:opacity-40";
const inputClass = "mt-1 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-white disabled:opacity-50";

function safeCharacters(value: string) {
  return Boolean(value) && !/[\s\\]/.test(value) && ![...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}
function linkDestination(value: string) {
  const url = value.trim();
  if (!safeCharacters(url)) return null;
  if (/^(\/(?!\/)|#)/.test(url)) return url;
  try {
    const parsed = new URL(url);
    if (!["https:", "http:", "mailto:"].includes(parsed.protocol)) return null;
    if (["https:", "http:"].includes(parsed.protocol) && (!parsed.hostname || parsed.username || parsed.password)) return null;
    return url;
  } catch { return null; }
}
function imageDestination(value: string) {
  const url = value.trim();
  if (!safeCharacters(url) || url.startsWith("//") || url.startsWith("#")) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  const destination = linkDestination(url);
  return destination && /^https?:\/\//i.test(destination) ? destination : null;
}

export function ArticleEditor({ value, onChange, disabled = false, onBusyChange, media = [], onMediaUploaded }: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  media?: CmsMedia[];
  onMediaUploaded?: (item: CmsMedia) => void;
}) {
  const editorId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const linkUrlInput = useRef<HTMLInputElement>(null);
  const imageUrlInput = useRef<HTMLInputElement>(null);
  const imageFileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const selection = useRef<Selection>({ start: 0, end: 0 });
  const [cursor, setCursor] = useState<Selection>(selection.current);
  const [headingMessage, setHeadingMessage] = useState("");
  const [linkSelection, setLinkSelection] = useState<Selection | null>(null);
  const [linkText, setLinkText] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState("");
  const [imageSelection, setImageSelection] = useState<Selection | null>(null);
  const [editingImage, setEditingImage] = useState(false);
  const [imageUrl, setImageUrl] = useState("");
  const [imageAlt, setImageAlt] = useState("");
  const [imageTitle, setImageTitle] = useState("");
  const [decorative, setDecorative] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState("");
  const [imageMessage, setImageMessage] = useState("");
  const inspected = useMemo(() => inspectMarkdown(value), [value]);
  const heading = headingContext(value, cursor, inspected);
  const panelOpen = Boolean(linkSelection || imageSelection);
  const controlsDisabled = disabled || panelOpen;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (linkSelection) linkUrlInput.current?.focus(); }, [linkSelection]);
  useEffect(() => { if (imageSelection) imageUrlInput.current?.focus(); }, [imageSelection]);

  function rememberSelection() {
    if (textarea.current) {
      const next = { start: textarea.current.selectionStart, end: textarea.current.selectionEnd };
      selection.current = next;
      setCursor(current => current.start === next.start && current.end === next.end ? current : next);
    }
  }
  function focusSelection(range: Selection) {
    selection.current = range;
    setCursor(range);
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
  function setHeading(depth: number) {
    const result = changeHeading(value, selection.current, depth);
    onChange(result.value);
    setHeadingMessage(result.message);
    focusSelection(result.selection);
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
    const target = destination.replace(/</g, "%3C").replace(/>/g, "%3E");
    replace(linkSelection, `[${label}](<${target}>)`);
    setLinkSelection(null);
    setLinkError("");
  }
  function openImage(image?: MarkdownImage) {
    const range = image ? { start: image.start, end: image.end } : { ...selection.current };
    setImageSelection(range);
    setEditingImage(Boolean(image));
    setImageUrl(image?.url || ""); setImageAlt(image?.alt || ""); setImageTitle(image?.title || "");
    setDecorative(Boolean(image && !image.alt));
    setImageFile(null); setImageError(""); setImageMessage("");
  }
  function closeImage() {
    if (imageBusy) return;
    if (imageSelection) focusSelection(imageSelection);
    setImageSelection(null); setImageError("");
  }
  function applyImage() {
    if (imageBusy || disabled) return;
    const destination = imageDestination(imageUrl);
    if (!destination) { setImageError("Enter an image URL using https://, http://, or a site-relative path."); return; }
    if (!decorative && !imageAlt.trim()) { setImageError("Add image alt text, or mark the image as decorative."); return; }
    if (!imageSelection) return;
    const markdown = imageMarkdown({ alt: decorative ? "" : imageAlt.trim(), url: destination, title: imageTitle });
    replace(imageSelection, markdown);
    setImageSelection(null); setImageError("");
  }
  async function uploadImage() {
    if (imageBusy || disabled) return;
    setImageError(""); setImageMessage("");
    if (!imageFile) { setImageError("Choose an image file to upload."); return; }
    if (!decorative && !imageAlt.trim()) { setImageError("Add image alt text before uploading."); return; }
    setImageBusy(true); onBusyChange?.(true);
    try {
      const item = await uploadMedia(imageFile, decorative ? "Decorative article image" : imageAlt.trim(), "Blog");
      if (!mounted.current) return;
      onMediaUploaded?.(item);
      setImageUrl(mediaUrl(item.path)); setImageFile(null);
      if (imageFileInput.current) imageFileInput.current.value = "";
      setImageMessage("Image uploaded. Insert or update it below, then save the post.");
    } catch (failure) {
      if (mounted.current) setImageError((failure as Error).message || "The image could not be uploaded.");
    } finally {
      if (mounted.current) { setImageBusy(false); onBusyChange?.(false); }
    }
  }
  function shortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (panelOpen || disabled || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (!["k", "b", "i"].includes(key)) return;
    event.preventDefault(); rememberSelection();
    if (key === "k") openLink();
    else wrap(key === "b" ? "**" : "*", key === "b" ? "bold text" : "italic text");
  }

  return <div className="space-y-3">
    <p className="text-xs text-slate-300">The blog title is H1. Use H2 for sections and H3–H6 for nested subsections. Levels become available after their parent heading; the preview also fixes skipped levels in pasted content.</p>
    <div role="group" aria-label="Article formatting" className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 max-w-full text-xs text-slate-300">Heading level<select aria-label="Heading level" value={heading.current?.depth ?? 0} disabled={controlsDisabled || heading.inCode} onChange={event => setHeading(Number(event.target.value))} className={`mt-1 block max-w-full ${controlClass}`}>
        <option value={0}>Paragraph</option><option value={1} disabled>H1 — blog title only</option>
        {[2, 3, 4, 5, 6].map(level => <option key={level} value={level} disabled={level > heading.maxDepth}>{`H${level}${level > heading.maxDepth ? " — add a parent heading first" : ""}`}</option>)}
      </select></label>
      <button type="button" className={`${controlClass} font-bold`} disabled={controlsDisabled} title="Bold (Ctrl/Cmd+B)" onClick={() => wrap("**", "bold text")}>Bold</button>
      <button type="button" className={`${controlClass} italic`} disabled={controlsDisabled} title="Italic (Ctrl/Cmd+I)" onClick={() => wrap("*", "italic text")}>Italic</button>
      <button type="button" className={controlClass} disabled={controlsDisabled || heading.inCode} onClick={() => prefixLines("- ")}>Bullet list</button>
      <button type="button" className={controlClass} disabled={controlsDisabled} aria-expanded={Boolean(linkSelection)} aria-controls={`${editorId}-link`} title="Insert link (Ctrl/Cmd+K)" onClick={openLink}>Insert link</button>
      <button type="button" className={controlClass} disabled={controlsDisabled || heading.inCode} aria-expanded={Boolean(imageSelection)} aria-controls={`${editorId}-image`} onClick={() => openImage(inspected.images.find(image => selection.current.start >= image.start && selection.current.start <= image.end))}>Insert image</button>
    </div>
    {heading.inCode && <p className="text-xs text-slate-400">Move the cursor outside the code block to use heading or image controls.</p>}
    {headingMessage && <p role="status" className="text-xs text-blue-200">{headingMessage}</p>}
    {inspected.images.length > 0 && <label className="block text-sm text-slate-200">Edit content image alt text<select aria-label="Choose content image to edit" value="" disabled={controlsDisabled} onChange={event => { const image = inspected.images.find(item => item.start === Number(event.target.value)); if (image) openImage(image); }} className={inputClass}>
      <option value="">Choose an image in this article…</option>{inspected.images.map((image, index) => <option key={image.start} value={image.start}>{`Image ${index + 1}: ${image.alt || "Decorative image"}`}</option>)}
    </select></label>}
    {linkSelection && <fieldset disabled={disabled} id={`${editorId}-link`} className="space-y-3 rounded-lg border border-blue-400/40 bg-[#07111f] p-4" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); closeLink(); }
      else if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); insertLink(); }
    }}>
      <legend className="px-1 text-sm font-semibold text-blue-200">Insert a link</legend>
      <label className="block text-sm text-slate-200">Link text<input value={linkText} onChange={event => setLinkText(event.target.value)} className={inputClass} /></label>
      <label className="block text-sm text-slate-200">Link URL<input ref={linkUrlInput} value={linkUrl} onChange={event => setLinkUrl(event.target.value)} placeholder="https://example.com/page" inputMode="url" autoComplete="off" aria-describedby={`${editorId}-link-help`} className={inputClass} /></label>
      <p id={`${editorId}-link-help`} className="text-xs text-slate-400">Use a full website URL, /page, #section, or mailto: link.</p>
      {linkError && <p role="alert" className="text-sm text-rose-300">{linkError}</p>}
      <div className="flex flex-wrap gap-3"><button type="button" onClick={insertLink} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500">Add link</button><button type="button" onClick={closeLink} className={controlClass}>Cancel link</button></div>
    </fieldset>}
    {imageSelection && <fieldset disabled={disabled || imageBusy} id={`${editorId}-image`} className="space-y-3 rounded-lg border border-blue-400/40 bg-[#07111f] p-4" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); closeImage(); }
      else if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type !== "file") { event.preventDefault(); applyImage(); }
    }}>
      <legend className="px-1 text-sm font-semibold text-blue-200">{editingImage ? "Edit article image" : "Add an article image"}</legend>
      <label className="block text-sm text-slate-200">Content image URL<input ref={imageUrlInput} value={imageUrl} onChange={event => setImageUrl(event.target.value)} placeholder="https://example.com/image.jpg" className={inputClass} /></label>
      {media.length > 0 && <label className="block text-sm text-slate-200">Uploaded images<select aria-label="Choose uploaded content image" value={media.some(item => mediaUrl(item.path) === imageUrl) ? imageUrl : ""} onChange={event => {
        const selected = media.find(item => mediaUrl(item.path) === event.target.value);
        if (selected) { setImageUrl(mediaUrl(selected.path)); setImageAlt(selected.alt); setDecorative(!selected.alt); }
      }} className={inputClass}><option value="">Choose uploaded image…</option>{media.map(item => <option key={item.id} value={mediaUrl(item.path)}>{item.name}</option>)}</select></label>}
      <label className="block text-sm text-slate-200">Content image alt text<input value={imageAlt} disabled={decorative} maxLength={500} onChange={event => setImageAlt(event.target.value)} placeholder="Describe what the image communicates" className={inputClass} /></label>
      <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={decorative} onChange={event => setDecorative(event.target.checked)} />Decorative image (no alt text)</label>
      <p className="text-xs text-slate-400">Alt text describes this image to readers using assistive technology. Editing it here affects this image in this article.</p>
      <label className="block text-sm text-slate-200">Upload content image<input ref={imageFileInput} type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif" onChange={event => { setImageFile(event.target.files?.[0] ?? null); setImageError(""); }} className="mt-2 block w-full min-w-0 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-slate-700 file:px-3 file:py-2 file:text-white" /></label>
      <p className="text-xs text-slate-400">PNG, JPEG, WebP, AVIF, or GIF. Maximum 4 MB.</p>
      <button type="button" disabled={!imageFile} onClick={uploadImage} className={controlClass}>{imageBusy ? "Uploading image…" : "Upload content image file"}</button>
      {imageBusy && <p role="status" className="text-sm text-blue-200">Uploading image. Keep the editor open until it finishes.</p>}
      {imageMessage && <p role="status" className="text-sm text-emerald-300">{imageMessage}</p>}
      {imageError && <p role="alert" className="text-sm text-rose-300">{imageError}</p>}
      {imageDestination(imageUrl) && <img src={imageUrl} alt={decorative ? "" : imageAlt} className="max-h-40 w-full rounded-lg object-contain" />}
      <div className="flex flex-wrap gap-3"><button type="button" onClick={applyImage} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500">{editingImage ? "Update image" : "Insert image into article"}</button><button type="button" onClick={closeImage} className={controlClass}>Cancel image</button></div>
    </fieldset>}
    <label className="block text-sm font-medium text-slate-200">Article (Markdown)
      <textarea ref={textarea} value={value} readOnly={disabled || panelOpen} rows={14} onChange={event => { onChange(event.target.value); rememberSelection(); }} onSelect={rememberSelection} onBlur={rememberSelection} onKeyDown={shortcut} aria-describedby={`${editorId}-help`} className="mt-1 block min-h-72 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-3 text-white outline-none focus:border-blue-400 read-only:opacity-70" />
    </label>
    <p id={`${editorId}-help`} className="text-xs text-slate-400">Place the cursor in a heading to change its level. Select text to add a link, or use Insert image and Edit content image alt text. Markdown is supported; raw HTML is not rendered.</p>
  </div>;
}

import { useEffect, useId, useRef, useState } from "react";
import { mediaUrl, uploadMedia } from "./api";
import type { CmsMedia } from "./types";

export function ImagePicker({ field, value, altValue = "", onAltChange, media, mediaLoading, mediaError, disabled, onChange, onUploaded, onBusyChange, onReload }: {
  field: "hero_image" | "og_image";
  value: string;
  altValue?: string;
  onAltChange?: (value: string) => void;
  media: CmsMedia[];
  mediaLoading: boolean;
  mediaError: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onUploaded: (item: CmsMedia) => void;
  onBusyChange: (busy: boolean) => void;
  onReload: () => void;
}) {
  const featured = field === "hero_image";
  const label = featured ? "Featured image" : "Open Graph image";
  const inputId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [failedPreview, setFailedPreview] = useState("");
  const selected = media.find(item => mediaUrl(item.path) === value);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function upload() {
    if (busy || disabled) return;
    setError(""); setMessage("");
    if (!file) { setError("Choose an image file to upload."); return; }
    const description = featured ? altValue.trim() : alt.trim();
    if (!description) { setError("Add image alt text before uploading."); return; }
    setBusy(true); onBusyChange(true);
    try {
      const item = await uploadMedia(file, description, featured ? "Blog" : "Open Graph");
      if (!mounted.current) return;
      onUploaded(item);
      setFile(null); setAlt(""); setFailedPreview("");
      if (fileInput.current) fileInput.current.value = "";
      setMessage("Image uploaded and selected. Save the post to keep this selection.");
    } catch (failure) {
      if (mounted.current) setError((failure as Error).message || "The image could not be uploaded. Please try again.");
    } finally {
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }

  return <div className="space-y-3 rounded-lg border border-white/10 p-4" aria-busy={busy}>
    <label className="block text-sm font-medium text-slate-200">{`${label} URL`}
      <input value={value} disabled={busy || disabled} onChange={event => { onChange(event.target.value); setFailedPreview(""); setMessage(""); }} placeholder="Upload below or paste an image URL" className="mt-1 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2.5 text-white outline-none focus:border-blue-400 disabled:opacity-50" />
    </label>
    <select aria-label={`Choose ${field.replace("_", " ")}`} disabled={busy || disabled || mediaLoading || media.length === 0} value={selected ? value : ""} onChange={event => { onChange(event.target.value); setFailedPreview(""); setMessage(""); }} className="w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-sm disabled:opacity-60">
      <option value="">{mediaLoading ? "Loading uploaded images…" : media.length ? "Choose uploaded image…" : "No uploaded images yet"}</option>
      {media.map(item => <option key={item.id} value={mediaUrl(item.path)}>{item.name}</option>)}
    </select>
    {mediaError && <p role="alert" className="text-sm text-rose-300">{mediaError} <button type="button" disabled={busy || disabled || mediaLoading} onClick={onReload} className="underline">Retry image library</button></p>}
    {featured && <label className="block text-sm text-slate-200">Featured image alt text<input value={altValue} disabled={busy || disabled} maxLength={500} onChange={event => onAltChange?.(event.target.value)} placeholder="Describe what this image shows" className="mt-1 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-white" /><span className="mt-1 block text-xs text-slate-400">Used on the published image. Edit it here and save the post. If blank, the article title is used.</span></label>}
    <div className="space-y-3 border-t border-white/10 pt-3">
      <label className="block text-sm text-slate-200">{featured ? "Upload featured image" : "Upload social image"}<input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif" disabled={busy || disabled} onChange={event => { setFile(event.target.files?.[0] ?? null); setError(""); setMessage(""); }} aria-describedby={`${inputId}-help`} className="mt-2 block w-full min-w-0 text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-700 file:px-3 file:py-2 file:text-white" /></label>
      <p id={`${inputId}-help`} className="text-xs text-slate-400">PNG, JPEG, WebP, AVIF, or GIF. Maximum 4 MB.</p>
      {!featured && <label className="block text-sm text-slate-200">Social image description<input value={alt} disabled={busy || disabled} maxLength={500} onChange={event => setAlt(event.target.value)} placeholder="Describe the image for your media library" className="mt-1 w-full rounded-lg border border-slate-600 bg-[#0c1729] px-3 py-2 text-white" /></label>}
      <button type="button" disabled={busy || disabled || !file} onClick={upload} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500 disabled:opacity-50">{busy ? "Uploading image…" : featured ? "Upload & select image" : "Upload & select social image"}</button>
      {busy && <p role="status" className="text-sm text-blue-200">Uploading your image. Keep this page open until it finishes.</p>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {message && <p role="status" className="text-sm text-emerald-300">{message}</p>}
    </div>
    {value && /^(https?:\/\/|\/(?!\/))/.test(value) && <div>
      <img src={value} alt={altValue || selected?.alt || `Selected ${label.toLowerCase()} preview`} onError={() => setFailedPreview(value)} onLoad={() => setFailedPreview("")} className="max-h-52 w-full rounded-lg object-cover" />
      {failedPreview === value && <p role="alert" className="mt-2 text-sm text-amber-200">The image could not be displayed. Check that the URL points directly to an accessible image.</p>}
    </div>}
  </div>;
}

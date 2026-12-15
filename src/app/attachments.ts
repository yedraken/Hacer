// Client-side image compression and lazy attachment stub helpers.

export const LAZY_STUB_PREFIX = '__hacer_lazy__:';

export const isLazyStub = (content: string | null | undefined): boolean =>
  typeof content === 'string' && content.startsWith(LAZY_STUB_PREFIX);

export const isAttachmentPath = (path: string): boolean => {
  const l = path.toLowerCase();
  return l.startsWith('/_attachments/') && l.endsWith('.b64');
};

export interface PreparedAttachment {
  name: string;
  dataUrl: string;
  originalBytes: number;
  finalBytes: number;
  compressed: boolean;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('Read failed'));
    r.readAsDataURL(blob);
  });
}

function estimateDataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf(',');
  if (idx < 0) return dataUrl.length;
  return Math.floor(((dataUrl.length - idx - 1) * 3) / 4);
}

/**
 * Compresses raster images (JPEG/PNG/WebP) to fit within maxDim (default 1600px) using Canvas,
 * keeping GIFs, SVGs, and PDFs intact. Gracefully falls back when Canvas is unavailable.
 */
export async function prepareAttachmentFile(
  file: File,
  opts: { maxDim?: number; quality?: number; maxImageBytes?: number; maxPdfBytes?: number } = {},
): Promise<PreparedAttachment> {
  const maxDim = opts.maxDim ?? 1600;
  const quality = opts.quality ?? 0.82;
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const maxBytes = isPdf ? (opts.maxPdfBytes ?? 5_000_000) : (opts.maxImageBytes ?? 20_000_000);
  if (file.size > maxBytes) {
    throw new Error(isPdf ? 'PDFs up to 5 MB.' : 'Images up to 20 MB.');
  }

  const rawDataUrl = await readAsDataUrl(file);
  const compressibleImage =
    !isPdf &&
    file.type.startsWith('image/') &&
    !['image/gif', 'image/svg+xml'].includes(file.type) &&
    typeof document !== 'undefined';

  if (!compressibleImage) {
    return { name: file.name, dataUrl: rawDataUrl, originalBytes: file.size, finalBytes: file.size, compressed: false };
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = rawDataUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { name: file.name, dataUrl: rawDataUrl, originalBytes: file.size, finalBytes: file.size, compressed: false };
    ctx.drawImage(img, 0, 0, w, h);

    // Prefer WebP when supported, fall back to JPEG.
    let out = canvas.toDataURL('image/webp', quality);
    let ext = '.webp';
    if (!out.startsWith('data:image/webp')) {
      out = canvas.toDataURL('image/jpeg', quality);
      ext = '.jpg';
    }
    const finalBytes = estimateDataUrlBytes(out);
    if (finalBytes < file.size * 0.92) {
      const base = file.name.replace(/\.[^.]+$/, '');
      return { name: `${base}${ext}`, dataUrl: out, originalBytes: file.size, finalBytes, compressed: true };
    }
  } catch {
    /* keep original */
  }
  return { name: file.name, dataUrl: rawDataUrl, originalBytes: file.size, finalBytes: file.size, compressed: false };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

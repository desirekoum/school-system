const MAX_BYTES = 450 * 1024; // the API accepts 500 KB

const dataUrlBytes = (url) => Math.ceil(((url.length - url.indexOf(',') - 1) * 3) / 4);

/** Image file → PNG data URL, scaled down (never up) until it is small enough. PNG keeps a transparent background. */
export async function fileToLogo(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    for (const side of [600, 400, 300]) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const out = canvas.toDataURL('image/png');
      if (dataUrlBytes(out) <= MAX_BYTES) return out;
    }
    throw new Error('Image too large');
  } finally {
    URL.revokeObjectURL(url);
  }
}

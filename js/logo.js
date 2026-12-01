/*
 * logo.js: business logo processing, shared by Settings and the first-run welcome (moved out of views/settings.js,
 * unchanged). logoUtil.process(file) → { dataUrl, format: 'PNG' | 'JPEG', width, height }, ready for jsPDF.addImage.
 */
(function () {
  'use strict';

  const LOGO_MAX_W = 400;      // plenty for the PDF's logo box
  const LOGO_MAX_SIDE = 600;   // very tall images are capped too
  const LOGO_MAX_BYTES = 200 * 1024;
  const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

  /** Decoded size of a base64 data URL, in bytes. */
  const logoBytes = (dataUrl) => Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);

  /** Draw img scaled by `scale` and encode it as format ('PNG' | 'JPEG'). */
  function draw(img, scale, format) {
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const c2d = canvas.getContext('2d');
    // A canvas starts fully transparent; only JPEG (no alpha) gets a white backing.
    if (format === 'JPEG') { c2d.fillStyle = '#fff'; c2d.fillRect(0, 0, width, height); }
    c2d.imageSmoothingQuality = 'high';
    c2d.drawImage(img, 0, 0, width, height);
    const dataUrl = format === 'JPEG' ? canvas.toDataURL('image/jpeg', 0.88) : canvas.toDataURL('image/png');
    return { dataUrl, format, width, height };
  }

  /**
   * Read a PNG/JPG/WebP file, shrink it to at most LOGO_MAX_W wide and LOGO_MAX_SIDE tall (never
   * enlarge) and to about 200 KB at most, and return { dataUrl, format, width, height } ready for jsPDF.addImage.
   * JPEG stays JPEG (smaller). PNG and WebP become PNG, which keeps transparency
   * and is a format jsPDF can embed.
   */
  async function processLogo(file) {
    if (!LOGO_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPG or WebP image.');
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('Could not read that image. Try a PNG or JPG.'));
        i.src = url;
      });
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('Could not read that image. Try a PNG or JPG.');
      const format = file.type === 'image/jpeg' ? 'JPEG' : 'PNG';
      // Fit inside LOGO_MAX_W wide and LOGO_MAX_SIDE tall (never enlarge), then shrink further until the
      // stored image is about LOGO_MAX_BYTES or less. A big photo PNG may fall back to JPEG to get there.
      let scale = Math.min(1, LOGO_MAX_W / img.naturalWidth, LOGO_MAX_SIDE / img.naturalHeight);
      let out = draw(img, scale, format);
      while (logoBytes(out.dataUrl) > LOGO_MAX_BYTES && out.width > 32) {
        scale *= 0.8;
        out = draw(img, scale, format);
      }
      if (logoBytes(out.dataUrl) > LOGO_MAX_BYTES) out = draw(img, scale, 'JPEG');
      if (logoBytes(out.dataUrl) > LOGO_MAX_BYTES) throw new Error('That image is too detailed to use as a logo. Try a simpler PNG or JPG.');
      return out;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  window.logoUtil = Object.freeze({ TYPES: LOGO_TYPES, process: processLogo });
})();

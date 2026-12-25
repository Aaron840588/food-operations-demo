import { PROOF_MAX_BYTES, PROOF_MAX_DIMENSION, dataUrlByteLength, fitWithin } from "./timesheetEntry";

export class ProofImageError extends Error {}

const QUALITY_STEPS = [0.82, 0.7, 0.58, 0.46];

async function decodeImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      // "from-image" applies the camera's EXIF rotation so portrait shots stay upright.
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // Fall back to an <img> element below (older WebViews).
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/**
 * Shrinks a phone camera photo to at most 1600px on its longest side and
 * re-encodes it as JPEG, lowering the quality until it fits the server's
 * proof size limit. Returns a data URL ready for `proof_image_data`.
 */
export async function compressProofImage(file: File): Promise<{ dataUrl: string; type: "image/jpeg" }> {
  let decoded: Awaited<ReturnType<typeof decodeImage>>;
  try {
    decoded = await decodeImage(file);
  } catch {
    throw new ProofImageError("This photo could not be opened. Take a new photo or choose a JPG, PNG, or WEBP image.");
  }

  try {
    let { width, height } = fitWithin(decoded.width, decoded.height, PROOF_MAX_DIMENSION);
    if (!width || !height) throw new ProofImageError("This photo is empty. Please choose another one.");

    // Up to two passes: full size, then 75% size if even low quality is too large.
    for (let pass = 0; pass < 2; pass += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new ProofImageError("This device could not prepare the photo. Please try again.");
      // White background so transparent PNGs do not turn black as JPEG.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      context.drawImage(decoded.source, 0, 0, width, height);

      for (const quality of QUALITY_STEPS) {
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        if (dataUrl.startsWith("data:image/jpeg") && dataUrlByteLength(dataUrl) <= PROOF_MAX_BYTES) {
          return { dataUrl, type: "image/jpeg" };
        }
      }

      ({ width, height } = fitWithin(width, height, Math.round(Math.max(width, height) * 0.75)));
    }

    throw new ProofImageError("This photo is still too large after resizing. Please take a new photo.");
  } finally {
    decoded.release();
  }
}

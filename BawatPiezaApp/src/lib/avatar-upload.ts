import type { ImagePickerAsset } from 'expo-image-picker';
import { supabase } from './supabase';

const MIME_TYPES_BY_EXTENSION: Record<string, string> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  webp: 'image/webp',
};

const EXTENSIONS_BY_MIME_TYPE: Record<string, string> = Object.fromEntries(
  Object.entries(MIME_TYPES_BY_EXTENSION).map(([extension, mimeType]) => [mimeType, extension]),
);

function detectImageFileType(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', extension: 'png' };
  }
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return { mimeType: 'image/gif', extension: 'gif' };
  }
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') {
    return { mimeType: 'image/webp', extension: 'webp' };
  }
  if (header.startsWith('BM')) return { mimeType: 'image/bmp', extension: 'bmp' };
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a)
  ) {
    return { mimeType: 'image/tiff', extension: 'tiff' };
  }
  if (header.slice(4, 8) === 'ftyp') {
    const brand = header.slice(8, 12);
    if (brand === 'avif' || brand === 'avis') return { mimeType: 'image/avif', extension: 'avif' };
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') {
      return { mimeType: 'image/heic', extension: 'heic' };
    }
    if (brand === 'mif1' || brand === 'msf1') return { mimeType: 'image/heif', extension: 'heif' };
  }
  return null;
}

function getImageFileType(asset: ImagePickerAsset, bytes: Uint8Array) {
  const detectedType = detectImageFileType(bytes);
  if (detectedType) return detectedType;

  const mimeType = asset.mimeType?.toLowerCase().split(';')[0];
  const extensions = [asset.fileName, asset.uri]
    .filter((source): source is string => Boolean(source))
    .map((source) => source.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase())
    .filter((extension): extension is string => Boolean(extension));

  if (mimeType?.startsWith('image/')) {
    const knownExtension = EXTENSIONS_BY_MIME_TYPE[mimeType];
    if (knownExtension) return { mimeType, extension: knownExtension };

    const extension = extensions.find((candidate) => MIME_TYPES_BY_EXTENSION[candidate]);
    if (extension) return { mimeType, extension };
  }

  const extension = extensions.find((candidate) => MIME_TYPES_BY_EXTENSION[candidate]);
  const inferredMimeType = extension ? MIME_TYPES_BY_EXTENSION[extension] : undefined;
  if (!extension || !inferredMimeType) {
    throw new Error('Could not identify this image format. Please choose a supported image file.');
  }
  return { mimeType: inferredMimeType, extension };
}

export async function uploadAvatarImage(userId: string, asset: ImagePickerAsset): Promise<string> {
  const response = await fetch(asset.uri);
  const fileBytes = new Uint8Array(await response.arrayBuffer());
  if (fileBytes.length === 0) {
    throw new Error('The selected image is empty. Please choose another photo.');
  }
  const { mimeType, extension } = getImageFileType(asset, fileBytes);

  const path = `${userId}/avatar.${extension}`;
  const { error } = await supabase.storage
    .from('avatars')
    .upload(path, fileBytes, { contentType: mimeType, upsert: true });
  if (error) throw error;

  const { data } = supabase.storage.from('avatars').getPublicUrl(path);
  return `${data.publicUrl}?t=${Date.now()}`;
}

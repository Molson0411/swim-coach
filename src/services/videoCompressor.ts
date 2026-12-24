export const MAX_SELECTABLE_VIDEO_BYTES = 1536 * 1024 * 1024; // 1.5 GB local selection ceiling
export const MAX_DIRECT_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB backend Signed URL ceiling
export const AUTO_COMPRESS_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MB auto-compression threshold

const VIDEO_EXTENSION_REGEX = /\.(mp4|mov|webm|m4v)$/i;
const MOV_EXTENSION_REGEX = /\.mov$/i;

export interface VideoFileDescriptor {
  name: string;
  type: string;
  size: number;
}

export interface CompressVideoOptions {
  file: File;
  maxLongEdge?: number;
  maxShortEdge?: number;
  targetFps?: number;
  targetBitrate?: number;
  onProgress?: (pct: number, stage: string) => void;
  signal?: AbortSignal;
}

export interface CompressedVideoResult {
  file: File;
  wasCompressed: boolean;
  engine: 'none' | 'mediabunny-webcodecs' | 'mediarecorder-fallback';
  originalBytes: number;
  compressedBytes: number;
  savedPct: number;
}

export function isSupportedVideoFile(file: VideoFileDescriptor): boolean {
  return file.type.startsWith('video/') || VIDEO_EXTENSION_REGEX.test(file.name);
}

export function shouldCompressVideo(file: VideoFileDescriptor): boolean {
  return (
    file.size > AUTO_COMPRESS_THRESHOLD_BYTES
    || file.type === 'video/quicktime'
    || MOV_EXTENSION_REGEX.test(file.name)
  );
}

export function formatFileSizeMB(bytes: number): string {
  const safeBytes = Math.max(0, bytes);
  return `${(safeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function buildCompressedFileName(originalName: string, mimeType: string): string {
  const trimmed = originalName.trim() || 'swim-video';
  const dotIdx = trimmed.lastIndexOf('.');
  const stem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = mimeType.toLowerCase().includes('webm') ? '.webm' : '.mp4';
  const cleanStem = stem.replace(/-720p$/i, '');
  return `${cleanStem}-720p${ext}`;
}

/**
 * Computes even-aligned target pixel dimensions within maxLongEdge x maxShortEdge
 * while preserving landscape/portrait orientation and avoiding upscaling smaller videos.
 */
export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxLongEdge = 1280,
  maxShortEdge = 720
): { width: number; height: number } {
  const safeW = Number.isFinite(srcWidth) && srcWidth > 0 ? srcWidth : maxLongEdge;
  const safeH = Number.isFinite(srcHeight) && srcHeight > 0 ? srcHeight : maxShortEdge;
  const isLandscape = safeW >= safeH;
  const boundW = isLandscape ? maxLongEdge : maxShortEdge;
  const boundH = isLandscape ? maxShortEdge : maxLongEdge;

  const scale = Math.min(1, boundW / safeW, boundH / safeH);
  const toEven = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);

  return {
    width: toEven(safeW),
    height: toEven(safeH),
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('影片壓縮已取消。', 'AbortError');
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && (error.name === 'AbortError' || error.name === 'ConversionCanceledError'))
  );
}

async function compressWithMediabunny(options: CompressVideoOptions): Promise<CompressedVideoResult> {
  const {
    file,
    maxLongEdge = 1280,
    maxShortEdge = 720,
    targetFps = 30,
    targetBitrate = 3_500_000,
    onProgress,
    signal,
  } = options;

  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
    throw new Error('WebCodecs API unavailable in this browser.');
  }

  throwIfAborted(signal);
  onProgress?.(2, '正在解析影片軌與視訊編碼...');

  const mb = await import('mediabunny');
  const input = new mb.Input({
    source: new mb.BlobSource(file),
    formats: mb.ALL_FORMATS,
  });

  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error('影片中找不到可用的視訊軌。');
    }

    const srcWidth = await videoTrack.getDisplayWidth();
    const srcHeight = await videoTrack.getDisplayHeight();
    const { width, height } = computeTargetDimensions(srcWidth, srcHeight, maxLongEdge, maxShortEdge);

    const createConversion = async (discardAudio: boolean) => {
      const target = new mb.BufferTarget();
      const output = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target,
      });
      const conversion = await mb.Conversion.init({
        input,
        output,
        tracks: 'primary',
        showWarnings: false,
        video: {
          width,
          height,
          fit: 'contain',
          codec: 'avc',
          frameRate: targetFps,
          bitrate: targetBitrate,
          forceTranscode: true,
        },
        audio: discardAudio
          ? { discard: true }
          : { codec: 'aac', bitrate: 128_000 },
      });
      return { conversion, target };
    };

    let setup = await createConversion(false);
    if (!setup.conversion.isValid) {
      // Common for iPhone MOV spatial/APAC audio or browsers without AAC AudioEncoder
      setup = await createConversion(true);
    }

    if (!setup.conversion.isValid) {
      throw new Error('WebCodecs 無法轉碼此影片軌道配置。');
    }

    const { conversion, target } = setup;
    const onAbort = () => {
      void conversion.cancel();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    conversion.onProgress = (progress: number) => {
      const pct = Math.min(99, Math.max(3, Math.round(progress * 100)));
      onProgress?.(pct, `WebCodecs 硬體加速壓縮 720p MP4 中 (${pct}%)...`);
    };

    try {
      await conversion.execute();
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }

    throwIfAborted(signal);

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('壓縮輸出為空緩衝區。');
    }

    const outFile = new File(
      [buffer],
      buildCompressedFileName(file.name, 'video/mp4'),
      { type: 'video/mp4', lastModified: Date.now() }
    );

    const savedPct = file.size > 0
      ? Math.max(0, Math.round((1 - outFile.size / file.size) * 100))
      : 0;

    onProgress?.(100, '720p MP4 壓縮完成');
    return {
      file: outFile,
      wasCompressed: true,
      engine: 'mediabunny-webcodecs',
      originalBytes: file.size,
      compressedBytes: outFile.size,
      savedPct,
    };
  } finally {
    input.dispose();
  }
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

async function compressWithMediaRecorderFallback(options: CompressVideoOptions): Promise<CompressedVideoResult> {
  const {
    file,
    maxLongEdge = 1280,
    maxShortEdge = 720,
    targetFps = 30,
    targetBitrate = 3_500_000,
    onProgress,
    signal,
  } = options;

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('此瀏覽器不支援背景轉檔錄製。');
  }

  throwIfAborted(signal);
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  let rafId = 0;
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;

  try {
    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => resolve();
      const onError = () => reject(new Error('瀏覽器無法解碼此影片格式。'));
      video.addEventListener('loadedmetadata', onLoaded, { once: true });
      video.addEventListener('error', onError, { once: true });
    });

    throwIfAborted(signal);

    const { width, height } = computeTargetDimensions(
      video.videoWidth || maxLongEdge,
      video.videoHeight || maxShortEdge,
      maxLongEdge,
      maxShortEdge
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('無法建立 Canvas 2D 轉檔環境。');
    }

    const mimeType = pickRecorderMimeType();
    stream = canvas.captureStream(targetFps);
    recorder = new MediaRecorder(
      stream,
      mimeType
        ? { mimeType, videoBitsPerSecond: targetBitrate }
        : { videoBitsPerSecond: targetBitrate }
    );

    const chunks: BlobPart[] = [];
    const stoppedPromise = new Promise<void>((resolve, reject) => {
      recorder!.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder!.onstop = () => resolve();
      recorder!.onerror = () => reject(new Error('MediaRecorder 轉檔失敗。'));
    });

    const onAbort = () => {
      video.pause();
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    onProgress?.(5, '相容模式轉檔為 720p 中...');
    recorder.start(500);
    await video.play();

    await new Promise<void>((resolve, reject) => {
      const drawFrame = () => {
        if (signal?.aborted) {
          reject(new DOMException('影片壓縮已取消。', 'AbortError'));
          return;
        }
        ctx.drawImage(video, 0, 0, width, height);
        const pct = Math.min(99, Math.max(5, Math.round((video.currentTime / duration) * 100)));
        onProgress?.(pct, `相容模式轉檔 720p 中 (${pct}%)...`);

        if (video.ended || video.paused) {
          resolve();
          return;
        }
        rafId = requestAnimationFrame(drawFrame);
      };
      video.addEventListener('ended', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('轉檔播放失敗。')), { once: true });
      rafId = requestAnimationFrame(drawFrame);
    });

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await stoppedPromise;
    signal?.removeEventListener('abort', onAbort);
    throwIfAborted(signal);

    const finalType = mimeType.split(';')[0] || 'video/webm';
    const blob = new Blob(chunks, { type: finalType });
    if (blob.size === 0) {
      throw new Error('相容模式轉檔輸出為空檔案。');
    }

    const outFile = new File(
      [blob],
      buildCompressedFileName(file.name, finalType),
      { type: finalType, lastModified: Date.now() }
    );
    const savedPct = file.size > 0
      ? Math.max(0, Math.round((1 - outFile.size / file.size) * 100))
      : 0;

    onProgress?.(100, '720p 轉檔完成');
    return {
      file: outFile,
      wasCompressed: true,
      engine: 'mediarecorder-fallback',
      originalBytes: file.size,
      compressedBytes: outFile.size,
      savedPct,
    };
  } finally {
    if (rafId) cancelAnimationFrame(rafId);
    stream?.getTracks().forEach((track) => track.stop());
    video.pause();
    video.src = '';
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

export async function compressVideoForUpload(
  options: CompressVideoOptions
): Promise<CompressedVideoResult> {
  const { file } = options;

  if (!shouldCompressVideo(file)) {
    return {
      file,
      wasCompressed: false,
      engine: 'none',
      originalBytes: file.size,
      compressedBytes: file.size,
      savedPct: 0,
    };
  }

  try {
    return await compressWithMediabunny(options);
  } catch (primaryError) {
    if (isAbortError(primaryError) || options.signal?.aborted) {
      throw primaryError;
    }
    console.warn('[VideoCompressor] WebCodecs/mediabunny fallback to MediaRecorder:', primaryError);
    return compressWithMediaRecorderFallback(options);
  }
}

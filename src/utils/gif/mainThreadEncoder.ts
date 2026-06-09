import { GIFEncoder, type FrameOptions } from './GIFEncoder';

export interface GifFrame {
  imageData: ImageData;
  delay: number;
  deltaRect?: { x: number; y: number; width: number; height: number };
  disposalMethod?: number;
}

export interface EncodeOptions {
  repeat?: number;
  quality?: number;
  dither?: boolean;
  transparent?: string | number | null;
  onProgress?: (progress: { current: number; total: number; percent: number }) => void;
}

export function encodeGifMainThread(
  frames: GifFrame[],
  options: EncodeOptions = {}
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      if (frames.length === 0) {
        reject(new Error('没有可编码的帧'));
        return;
      }

      const fullFrame = frames.find(f => !f.deltaRect) || frames[0];
      const width = fullFrame.deltaRect ? fullFrame.imageData.width : fullFrame.imageData.width;
      const height = fullFrame.deltaRect ? fullFrame.imageData.height : fullFrame.imageData.height;
      const actualWidth = fullFrame.deltaRect ? fullFrame.deltaRect.x + fullFrame.deltaRect.width : fullFrame.imageData.width;
      const actualHeight = fullFrame.deltaRect ? fullFrame.deltaRect.y + fullFrame.deltaRect.height : fullFrame.imageData.height;
      const _ = { width, height };

      let globalWidth = 0;
      let globalHeight = 0;
      for (const f of frames) {
        if (f.deltaRect) {
          globalWidth = Math.max(globalWidth, f.deltaRect.x + f.deltaRect.width);
          globalHeight = Math.max(globalHeight, f.deltaRect.y + f.deltaRect.height);
        } else {
          globalWidth = Math.max(globalWidth, f.imageData.width);
          globalHeight = Math.max(globalHeight, f.imageData.height);
        }
      }
      if (globalWidth === 0) globalWidth = actualWidth;
      if (globalHeight === 0) globalHeight = actualHeight;

      const encoder = new GIFEncoder(globalWidth, globalHeight);
      encoder.writeHeader();
      encoder.setRepeat(options.repeat ?? 0);
      encoder.setQuality(options.quality ?? 10);
      encoder.setDither(options.dither ?? false);
      if (options.transparent !== undefined) {
        encoder.setTransparent(options.transparent);
      }

      const processNextFrame = (index: number) => {
        if (index >= frames.length) {
          encoder.finish();
          const stream = encoder.stream();

          let totalLength = 0;
          for (let p = 0; p < stream.pages.length; p++) {
            if (p === stream.page) {
              totalLength += stream.cursor;
            } else {
              totalLength += 4096;
            }
          }

          const result = new Uint8Array(totalLength);
          let offset = 0;
          for (let p = 0; p < stream.pages.length; p++) {
            const pageLen = p === stream.page ? stream.cursor : 4096;
            result.set(stream.pages[p].subarray(0, pageLen), offset);
            offset += pageLen;
          }

          resolve(new Blob([result], { type: 'image/gif' }));
          return;
        }

        try {
          const frame = frames[index];
          encoder.setDelay(frame.delay);

          if (frame.disposalMethod !== undefined) {
            encoder.setDispose(frame.disposalMethod);
          }

          const frameOptions: FrameOptions = {};
          if (frame.deltaRect) {
            frameOptions.offsetX = frame.deltaRect.x;
            frameOptions.offsetY = frame.deltaRect.y;
            frameOptions.frameWidth = frame.deltaRect.width;
            frameOptions.frameHeight = frame.deltaRect.height;
          }

          encoder.addFrame(frame.imageData.data, frameOptions);

          if (options.onProgress) {
            options.onProgress({
              current: index + 1,
              total: frames.length,
              percent: Math.round(((index + 1) / frames.length) * 100),
            });
          }

          setTimeout(() => processNextFrame(index + 1), 0);
        } catch (err) {
          reject(err);
        }
      };

      processNextFrame(0);
    } catch (err) {
      reject(err);
    }
  });
}

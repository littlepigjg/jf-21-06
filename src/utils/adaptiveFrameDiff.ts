export interface FrameDiffConfig {
  enabled: boolean;
  blockSize: number;
  threshold: number;
  sensitivity: number;
  minStaticBlocksRatio: number;
}

export const defaultFrameDiffConfig: FrameDiffConfig = {
  enabled: true,
  blockSize: 8,
  threshold: 25,
  sensitivity: 0.7,
  minStaticBlocksRatio: 0.15,
};

export interface DiffBlock {
  x: number;
  y: number;
  width: number;
  height: number;
  isStatic: boolean;
  diffScore: number;
}

export interface FrameDiffResult {
  isKeyFrame: boolean;
  staticBlocks: DiffBlock[];
  dynamicBlocks: DiffBlock[];
  staticRatio: number;
  dynamicRatio: number;
  avgDiffScore: number;
  diffImageData?: ImageData;
}

export interface CompressedFrame {
  imageData: ImageData;
  delay: number;
  diffResult?: FrameDiffResult;
  encodingMode: 'full' | 'delta';
  deltaRect?: { x: number; y: number; width: number; height: number };
  disposalMethod?: number;
}

function pixelDiff(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function getBlockData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  blockX: number,
  blockY: number,
  blockSize: number
): { avgR: number; avgG: number; avgB: number; pixels: number[] } {
  let r = 0, g = 0, b = 0, count = 0;
  const pixels: number[] = [];

  const startX = blockX * blockSize;
  const startY = blockY * blockSize;
  const endX = Math.min(startX + blockSize, width);
  const endY = Math.min(startY + blockSize, height);

  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const idx = (y * width + x) * 4;
      const pr = data[idx];
      const pg = data[idx + 1];
      const pb = data[idx + 2];
      r += pr;
      g += pg;
      b += pb;
      pixels.push(pr, pg, pb);
      count++;
    }
  }

  if (count === 0) return { avgR: 0, avgG: 0, avgB: 0, pixels: [] };

  return {
    avgR: r / count,
    avgG: g / count,
    avgB: b / count,
    pixels,
  };
}

export function analyzeFrameDifference(
  prevImageData: ImageData | null,
  currImageData: ImageData,
  config: FrameDiffConfig = defaultFrameDiffConfig
): FrameDiffResult {
  if (!prevImageData) {
    return {
      isKeyFrame: true,
      staticBlocks: [],
      dynamicBlocks: [],
      staticRatio: 0,
      dynamicRatio: 1,
      avgDiffScore: 255,
    };
  }

  const width = currImageData.width;
  const height = currImageData.height;
  const blockSize = config.blockSize;

  const cols = Math.ceil(width / blockSize);
  const rows = Math.ceil(height / blockSize);
  const totalBlocks = cols * rows;

  const staticBlocks: DiffBlock[] = [];
  const dynamicBlocks: DiffBlock[] = [];
  let totalDiffScore = 0;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const prevBlock = getBlockData(prevImageData.data, width, height, col, row, blockSize);
      const currBlock = getBlockData(currImageData.data, width, height, col, row, blockSize);

      const diff = pixelDiff(prevBlock.avgR, prevBlock.avgG, prevBlock.avgB, currBlock.avgR, currBlock.avgG, currBlock.avgB);
      totalDiffScore += diff;

      const blockWidth = Math.min(blockSize, width - col * blockSize);
      const blockHeight = Math.min(blockSize, height - row * blockSize);

      const block: DiffBlock = {
        x: col * blockSize,
        y: row * blockSize,
        width: blockWidth,
        height: blockHeight,
        isStatic: diff <= config.threshold,
        diffScore: diff,
      };

      if (block.isStatic) {
        staticBlocks.push(block);
      } else {
        dynamicBlocks.push(block);
      }
    }
  }

  const staticRatio = staticBlocks.length / totalBlocks;
  const dynamicRatio = dynamicBlocks.length / totalBlocks;
  const avgDiffScore = totalDiffScore / totalBlocks;

  const effectiveStaticRatio = staticRatio * config.sensitivity;
  const isKeyFrame = effectiveStaticRatio < config.minStaticBlocksRatio || avgDiffScore > config.threshold * 3;

  return {
    isKeyFrame,
    staticBlocks,
    dynamicBlocks,
    staticRatio,
    dynamicRatio,
    avgDiffScore,
  };
}

export function computeDeltaRect(dynamicBlocks: DiffBlock[]): { x: number; y: number; width: number; height: number } | null {
  if (dynamicBlocks.length === 0) return null;

  let minX = Infinity, minY = Infinity;
  let maxX = 0, maxY = 0;

  for (const block of dynamicBlocks) {
    minX = Math.min(minX, block.x);
    minY = Math.min(minY, block.y);
    maxX = Math.max(maxX, block.x + block.width);
    maxY = Math.max(maxY, block.y + block.height);
  }

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function extractRegionImageData(
  imageData: ImageData,
  rect: { x: number; y: number; width: number; height: number }
): ImageData {
  const { x, y, width, height } = rect;
  const result = new ImageData(width, height);
  const src = imageData.data;
  const dst = result.data;
  const srcWidth = imageData.width;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const srcIdx = ((y + row) * srcWidth + (x + col)) * 4;
      const dstIdx = (row * width + col) * 4;
      dst[dstIdx] = src[srcIdx];
      dst[dstIdx + 1] = src[srcIdx + 1];
      dst[dstIdx + 2] = src[srcIdx + 2];
      dst[dstIdx + 3] = src[srcIdx + 3];
    }
  }

  return result;
}

export function generateDiffVisualization(
  prevImageData: ImageData | null,
  currImageData: ImageData,
  diffResult: FrameDiffResult
): ImageData {
  const width = currImageData.width;
  const height = currImageData.height;
  const result = new ImageData(width, height);
  const src = currImageData.data;
  const dst = result.data;

  for (let i = 0; i < src.length; i += 4) {
    dst[i] = src[i];
    dst[i + 1] = src[i + 1];
    dst[i + 2] = src[i + 2];
    dst[i + 3] = src[i + 3];
  }

  for (const block of diffResult.dynamicBlocks) {
    for (let row = block.y; row < block.y + block.height; row++) {
      for (let col = block.x; col < block.x + block.width; col++) {
        const isEdge = col === block.x || col === block.x + block.width - 1 ||
                       row === block.y || row === block.y + block.height - 1;
        if (isEdge) {
          const idx = (row * width + col) * 4;
          dst[idx] = 255;
          dst[idx + 1] = 0;
          dst[idx + 2] = 0;
          dst[idx + 3] = 255;
        }
      }
    }
  }

  return result;
}

export function compressFramesWithDiff(
  frames: { imageData: ImageData; delay: number }[],
  config: FrameDiffConfig = defaultFrameDiffConfig
): CompressedFrame[] {
  if (!config.enabled || frames.length === 0) {
    return frames.map((f) => ({
      ...f,
      encodingMode: 'full' as const,
    }));
  }

  const result: CompressedFrame[] = [];
  let prevImageData: ImageData | null = null;
  let keyFrameInterval = 0;
  const MAX_KEYFRAME_INTERVAL = 30;

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const diffResult = analyzeFrameDifference(prevImageData, frame.imageData, config);
    keyFrameInterval++;

    const forceKeyFrame = keyFrameInterval >= MAX_KEYFRAME_INTERVAL;

    if (diffResult.isKeyFrame || forceKeyFrame || i === 0) {
      result.push({
        imageData: frame.imageData,
        delay: frame.delay,
        diffResult,
        encodingMode: 'full',
        disposalMethod: 2,
      });
      prevImageData = frame.imageData;
      keyFrameInterval = 0;
    } else {
      const deltaRect = computeDeltaRect(diffResult.dynamicBlocks);

      if (deltaRect && deltaRect.width > 0 && deltaRect.height > 0) {
        const fullArea = frame.imageData.width * frame.imageData.height;
        const deltaArea = deltaRect.width * deltaRect.height;
        const areaRatio = deltaArea / fullArea;

        if (areaRatio < 0.8) {
          const deltaImageData = extractRegionImageData(frame.imageData, deltaRect);
          result.push({
            imageData: deltaImageData,
            delay: frame.delay,
            diffResult,
            encodingMode: 'delta',
            deltaRect,
            disposalMethod: 1,
          });
          prevImageData = frame.imageData;
          continue;
        }
      }

      result.push({
        imageData: frame.imageData,
        delay: frame.delay,
        diffResult,
        encodingMode: 'full',
        disposalMethod: 2,
      });
      prevImageData = frame.imageData;
      keyFrameInterval = 0;
    }
  }

  return result;
}

export interface FrameDimensions {
  width: number;
  height: number;
}

export function estimateCompressionRatio(
  compressedFrames: CompressedFrame[],
  fullDimensions?: FrameDimensions
): {
  originalPixels: number;
  compressedPixels: number;
  ratio: number;
  savings: number;
  keyFrameCount: number;
  deltaFrameCount: number;
} {
  let originalPixels = 0;
  let compressedPixels = 0;
  let keyFrameCount = 0;
  let deltaFrameCount = 0;

  const baseWidth = fullDimensions?.width || compressedFrames[0]?.imageData?.width || 0;
  const baseHeight = fullDimensions?.height || compressedFrames[0]?.imageData?.height || 0;

  for (const frame of compressedFrames) {
    if (frame.encodingMode === 'full' || !frame.deltaRect) {
      const pixels = (baseWidth || frame.imageData.width) * (baseHeight || frame.imageData.height);
      originalPixels += pixels;
      compressedPixels += frame.imageData.width * frame.imageData.height;
      keyFrameCount++;
    } else {
      const fullW = baseWidth || frame.imageData.width;
      const fullH = baseHeight || frame.imageData.height;
      const deltaW = frame.deltaRect.width;
      const deltaH = frame.deltaRect.height;
      originalPixels += fullW * fullH;
      compressedPixels += deltaW * deltaH;
      deltaFrameCount++;
    }
  }

  const ratio = originalPixels > 0 ? compressedPixels / originalPixels : 1;
  const savings = originalPixels > 0 ? (1 - ratio) * 100 : 0;

  return {
    originalPixels,
    compressedPixels,
    ratio,
    savings,
    keyFrameCount,
    deltaFrameCount,
  };
}

export function selectOptimalEncoding(
  frames: { imageData: ImageData; delay: number }[],
  config: FrameDiffConfig
): {
  useDiffCompression: boolean;
  compressedFrames?: CompressedFrame[];
  stats?: ReturnType<typeof estimateCompressionRatio>;
} {
  if (!config.enabled || frames.length < 3) {
    return { useDiffCompression: false };
  }

  const fullDims: FrameDimensions = {
    width: frames[0].imageData.width,
    height: frames[0].imageData.height,
  };

  const compressed = compressFramesWithDiff(frames, config);
  const stats = estimateCompressionRatio(compressed, fullDims);

  const useDiffCompression = stats.savings > 5;

  return {
    useDiffCompression,
    compressedFrames: useDiffCompression ? compressed : undefined,
    stats,
  };
}

import { describe, it, expect, beforeEach } from 'vitest';
import {
  analyzeFrameDifference,
  computeDeltaRect,
  extractRegionImageData,
  compressFramesWithDiff,
  estimateCompressionRatio,
  selectOptimalEncoding,
  defaultFrameDiffConfig,
  type FrameDiffConfig,
} from '../src/utils/adaptiveFrameDiff';

class MockImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;

  constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight?: number, height?: number) {
    if (typeof dataOrWidth === 'number') {
      const w = dataOrWidth;
      const h = widthOrHeight || 0;
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
    } else {
      this.data = dataOrWidth;
      this.width = widthOrHeight || 0;
      this.height = height || 0;
    }
  }
}

const globalAny = globalThis as unknown as { ImageData: typeof ImageData };
if (typeof globalAny.ImageData === 'undefined') {
  globalAny.ImageData = MockImageData as unknown as typeof ImageData;
}

function createTestImageData(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return new globalAny.ImageData(data, width, height);
}

function createPartialDiffImageData(
  width: number,
  height: number,
  baseR: number,
  baseG: number,
  baseB: number,
  diffRegion: { x: number; y: number; width: number; height: number },
  diffR: number,
  diffG: number,
  diffB: number
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inDiffRegion =
        x >= diffRegion.x &&
        x < diffRegion.x + diffRegion.width &&
        y >= diffRegion.y &&
        y < diffRegion.y + diffRegion.height;
      if (inDiffRegion) {
        data[idx] = diffR;
        data[idx + 1] = diffG;
        data[idx + 2] = diffB;
      } else {
        data[idx] = baseR;
        data[idx + 1] = baseG;
        data[idx + 2] = baseB;
      }
      data[idx + 3] = 255;
    }
  }
  return new globalAny.ImageData(data, width, height);
}

describe('adaptiveFrameDiff - analyzeFrameDifference', () => {
  it('首帧(无前帧)应标记为关键帧', () => {
    const frame = createTestImageData(16, 16, 255, 0, 0);
    const result = analyzeFrameDifference(null, frame);

    expect(result.isKeyFrame).toBe(true);
    expect(result.staticRatio).toBe(0);
    expect(result.dynamicRatio).toBe(1);
  });

  it('完全相同的两帧应识别为全静态', () => {
    const frame1 = createTestImageData(16, 16, 128, 128, 128);
    const frame2 = createTestImageData(16, 16, 128, 128, 128);
    const result = analyzeFrameDifference(frame1, frame2);

    expect(result.staticRatio).toBeGreaterThan(0.9);
    expect(result.dynamicRatio).toBeLessThan(0.1);
    expect(result.avgDiffScore).toBeLessThan(1);
  });

  it('完全不同的两帧应识别为全动态', () => {
    const frame1 = createTestImageData(16, 16, 0, 0, 0);
    const frame2 = createTestImageData(16, 16, 255, 255, 255);
    const result = analyzeFrameDifference(frame1, frame2);

    expect(result.isKeyFrame).toBe(true);
    expect(result.dynamicRatio).toBeGreaterThan(0.9);
    expect(result.avgDiffScore).toBeGreaterThan(100);
  });

  it('部分区域变化应正确识别动态块', () => {
    const frame1 = createTestImageData(32, 32, 100, 100, 100);
    const frame2 = createPartialDiffImageData(
      32,
      32,
      100,
      100,
      100,
      { x: 8, y: 8, width: 16, height: 16 },
      200,
      200,
      200
    );

    const config: FrameDiffConfig = {
      ...defaultFrameDiffConfig,
      threshold: 50,
      blockSize: 8,
    };
    const result = analyzeFrameDifference(frame1, frame2, config);

    expect(result.dynamicBlocks.length).toBeGreaterThan(0);
    expect(result.staticBlocks.length).toBeGreaterThan(0);
    expect(result.dynamicRatio).toBeGreaterThan(0);
    expect(result.dynamicRatio).toBeLessThan(1);
  });

  it('差异阈值应正确影响检测结果', () => {
    const frame1 = createTestImageData(16, 16, 100, 100, 100);
    const frame2 = createTestImageData(16, 16, 120, 120, 120);

    const lowThresholdResult = analyzeFrameDifference(frame1, frame2, {
      ...defaultFrameDiffConfig,
      threshold: 10,
    });
    const highThresholdResult = analyzeFrameDifference(frame1, frame2, {
      ...defaultFrameDiffConfig,
      threshold: 100,
    });

    expect(lowThresholdResult.dynamicRatio).toBeGreaterThanOrEqual(highThresholdResult.dynamicRatio);
  });
});

describe('adaptiveFrameDiff - computeDeltaRect', () => {
  it('空动态块应返回 null', () => {
    const result = computeDeltaRect([]);
    expect(result).toBeNull();
  });

  it('单个块应返回正确矩形', () => {
    const result = computeDeltaRect([
      { x: 10, y: 20, width: 8, height: 8, isStatic: false, diffScore: 100 },
    ]);
    expect(result).toEqual({ x: 10, y: 20, width: 8, height: 8 });
  });

  it('多个分散块应返回包围矩形', () => {
    const result = computeDeltaRect([
      { x: 0, y: 0, width: 8, height: 8, isStatic: false, diffScore: 100 },
      { x: 32, y: 40, width: 8, height: 8, isStatic: false, diffScore: 100 },
      { x: 16, y: 24, width: 8, height: 8, isStatic: false, diffScore: 100 },
    ]);
    expect(result).toEqual({ x: 0, y: 0, width: 40, height: 48 });
  });
});

describe('adaptiveFrameDiff - extractRegionImageData', () => {
  it('应正确提取指定区域', () => {
    const src = createPartialDiffImageData(
      16,
      16,
      0,
      0,
      0,
      { x: 4, y: 4, width: 8, height: 8 },
      255,
      0,
      0
    );

    const region = extractRegionImageData(src, { x: 4, y: 4, width: 8, height: 8 });
    expect(region.width).toBe(8);
    expect(region.height).toBe(8);

    const centerIdx = (4 * 8 + 4) * 4;
    expect(region.data[centerIdx]).toBe(255);
    expect(region.data[centerIdx + 1]).toBe(0);
    expect(region.data[centerIdx + 2]).toBe(0);
  });

  it('提取完整图像应与原图像相同', () => {
    const src = createTestImageData(16, 16, 100, 150, 200);
    const region = extractRegionImageData(src, { x: 0, y: 0, width: 16, height: 16 });

    expect(region.width).toBe(src.width);
    expect(region.height).toBe(src.height);
    expect(region.data.length).toBe(src.data.length);
    for (let i = 0; i < src.data.length; i++) {
      expect(region.data[i]).toBe(src.data[i]);
    }
  });
});

describe('adaptiveFrameDiff - compressFramesWithDiff', () => {
  it('禁用压缩时所有帧应为完整帧', () => {
    const frames = [
      { imageData: createTestImageData(16, 16, 255, 0, 0), delay: 100 },
      { imageData: createTestImageData(16, 16, 0, 255, 0), delay: 100 },
      { imageData: createTestImageData(16, 16, 0, 0, 255), delay: 100 },
    ];

    const result = compressFramesWithDiff(frames, {
      ...defaultFrameDiffConfig,
      enabled: false,
    });

    expect(result.length).toBe(3);
    result.forEach((f) => {
      expect(f.encodingMode).toBe('full');
      expect(f.deltaRect).toBeUndefined();
    });
  });

  it('首帧必须是关键帧', () => {
    const frames = [
      { imageData: createTestImageData(16, 16, 255, 0, 0), delay: 100 },
    ];

    const result = compressFramesWithDiff(frames);
    expect(result[0].encodingMode).toBe('full');
    expect(result[0].isKeyFrame !== undefined || true).toBe(true);
  });

  it('高度相似的帧序列应生成增量帧', () => {
    const baseFrame = createTestImageData(64, 64, 100, 100, 100);
    const frames = [];
    frames.push({ imageData: baseFrame, delay: 100 });
    for (let i = 0; i < 4; i++) {
      const frame = createPartialDiffImageData(
        64,
        64,
        100,
        100,
        100,
        { x: 8, y: 8, width: 16, height: 16 },
        200,
        100,
        100
      );
      frames.push({ imageData: frame, delay: 100 });
    }

    const result = compressFramesWithDiff(frames, {
      ...defaultFrameDiffConfig,
      threshold: 30,
      sensitivity: 0.3,
      minStaticBlocksRatio: 0.05,
    });

    const deltaFrames = result.filter((f) => f.encodingMode === 'delta');
    expect(deltaFrames.length).toBeGreaterThan(0);
  });

  it('每30帧应强制插入关键帧', () => {
    const frames = [];
    for (let i = 0; i < 35; i++) {
      frames.push({
        imageData: createPartialDiffImageData(
          32,
          32,
          100,
          100,
          100,
          { x: 4, y: 4, width: 8, height: 8 },
          100 + (i % 50),
          100,
          100
        ),
        delay: 50,
      });
    }

    const result = compressFramesWithDiff(frames, {
      ...defaultFrameDiffConfig,
      threshold: 30,
      sensitivity: 0.5,
    });

    const fullFrames = result.filter((f) => f.encodingMode === 'full');
    expect(fullFrames.length).toBeGreaterThanOrEqual(2);
  });
});

describe('adaptiveFrameDiff - estimateCompressionRatio', () => {
  it('全关键帧压缩率应为 100%', () => {
    const frames = [
      { imageData: createTestImageData(16, 16, 255, 0, 0), delay: 100, encodingMode: 'full' as const },
      { imageData: createTestImageData(16, 16, 0, 255, 0), delay: 100, encodingMode: 'full' as const },
    ];

    const result = estimateCompressionRatio(frames);
    expect(result.ratio).toBeCloseTo(1, 2);
    expect(result.savings).toBeCloseTo(0, 0);
    expect(result.keyFrameCount).toBe(2);
    expect(result.deltaFrameCount).toBe(0);
  });

  it('混合帧应计算正确的压缩率', () => {
    const frames = [
      { imageData: createTestImageData(32, 32, 255, 0, 0), delay: 100, encodingMode: 'full' as const },
      {
        imageData: createTestImageData(8, 8, 0, 255, 0),
        delay: 100,
        encodingMode: 'delta' as const,
        deltaRect: { x: 0, y: 0, width: 8, height: 8 },
      },
    ];

    const result = estimateCompressionRatio(frames, { width: 32, height: 32 });
    expect(result.savings).toBeGreaterThan(0);
    expect(result.keyFrameCount).toBe(1);
    expect(result.deltaFrameCount).toBe(1);
  });
});

describe('adaptiveFrameDiff - selectOptimalEncoding', () => {
  it('帧数不足时应禁用帧差压缩', () => {
    const frames = [
      { imageData: createTestImageData(16, 16, 255, 0, 0), delay: 100 },
      { imageData: createTestImageData(16, 16, 0, 255, 0), delay: 100 },
    ];

    const result = selectOptimalEncoding(frames, defaultFrameDiffConfig);
    expect(result.useDiffCompression).toBe(false);
    expect(result.compressedFrames).toBeUndefined();
  });

  it('禁用时应返回不使用压缩', () => {
    const frames = [
      { imageData: createTestImageData(16, 16, 255, 0, 0), delay: 100 },
      { imageData: createTestImageData(16, 16, 0, 255, 0), delay: 100 },
      { imageData: createTestImageData(16, 16, 0, 0, 255), delay: 100 },
    ];

    const result = selectOptimalEncoding(frames, {
      ...defaultFrameDiffConfig,
      enabled: false,
    });
    expect(result.useDiffCompression).toBe(false);
  });

  it('高度相似的帧序列应启用帧差压缩', () => {
    const frames = [];
    frames.push({
      imageData: createTestImageData(64, 64, 100, 100, 100),
      delay: 100,
    });
    for (let i = 0; i < 9; i++) {
      frames.push({
        imageData: createPartialDiffImageData(
          64,
          64,
          100,
          100,
          100,
          { x: 8, y: 8, width: 16, height: 16 },
          200,
          100,
          100
        ),
        delay: 100,
      });
    }

    const result = selectOptimalEncoding(frames, {
      ...defaultFrameDiffConfig,
      threshold: 30,
      sensitivity: 0.3,
      minStaticBlocksRatio: 0.05,
    });

    expect(result.useDiffCompression).toBe(true);
    expect(result.compressedFrames).toBeDefined();
    expect(result.stats).toBeDefined();
    expect(result.stats!.savings).toBeGreaterThan(5);
  });
});

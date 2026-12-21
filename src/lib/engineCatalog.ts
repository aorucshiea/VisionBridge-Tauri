/**
 * Curated GGUF models for the built-in llama.cpp engine.
 *
 * Files are fetched from ModelScope first (fast from mainland China), then
 * hf-mirror.com, then huggingface.co — the Rust downloader walks the list in
 * order until one source succeeds.
 */
export interface EngineCatalogModel {
  id: string
  name: string
  kind: 'vision' | 'text'
  /** Short quantisation tag shown next to the size. */
  quant: string
  size: number
  filename: string
  urls: string[]
  mmproj?: { filename: string; size: number; urls: string[] }
  recommended?: boolean
  desc: { zh: string; en: string }
}

const MODELSCOPE = 'https://www.modelscope.cn/models'
const MIRROR = 'https://hf-mirror.com'
const HF = 'https://huggingface.co'

function urlsOf(repo: string, file: string): string[] {
  return [
    `${MODELSCOPE}/${repo}/resolve/master/${file}`,
    `${MIRROR}/${repo}/resolve/main/${file}`,
    `${HF}/${repo}/resolve/main/${file}`,
  ]
}

const MiB = 1024 * 1024

export const ENGINE_CATALOG: EngineCatalogModel[] = [
  {
    id: 'qwen2.5-vl-3b-q4',
    name: 'Qwen2.5-VL-3B-Instruct',
    kind: 'vision',
    quant: 'Q4_K_M',
    size: Math.round(1840.5 * MiB),
    filename: 'Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf',
    urls: urlsOf('lmstudio-community/Qwen2.5-VL-3B-Instruct-GGUF', 'Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf'),
    mmproj: {
      filename: 'mmproj-model-f16.gguf',
      size: Math.round(1276.4 * MiB),
      urls: urlsOf('lmstudio-community/Qwen2.5-VL-3B-Instruct-GGUF', 'mmproj-model-f16.gguf'),
    },
    recommended: true,
    desc: {
      zh: '截图翻译、看图解释的首选，兼顾速度与识别准确度（约 3.1 GB，含视觉投影）',
      en: 'Best all-rounder for screenshot translation and image explanations (~3.1 GB incl. vision projector)',
    },
  },
  {
    id: 'qwen3-vl-4b-q4',
    name: 'Qwen3-VL-4B-Instruct',
    kind: 'vision',
    quant: 'Q4_K_M',
    size: Math.round(2381.6 * MiB),
    filename: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
    urls: urlsOf('Qwen/Qwen3-VL-4B-Instruct-GGUF', 'Qwen3VL-4B-Instruct-Q4_K_M.gguf'),
    mmproj: {
      filename: 'mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf',
      size: Math.round(432.9 * MiB),
      urls: urlsOf('Qwen/Qwen3-VL-4B-Instruct-GGUF', 'mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf'),
    },
    desc: {
      zh: '更新一代视觉理解，画面细节与文字识别更强（约 2.8 GB，含视觉投影）',
      en: 'Newer vision model with stronger detail and text reading (~2.8 GB incl. vision projector)',
    },
  },
  {
    id: 'qwen2.5-vl-7b-q4',
    name: 'Qwen2.5-VL-7B-Instruct',
    kind: 'vision',
    quant: 'Q4_K_M',
    size: Math.round(4466.1 * MiB),
    filename: 'Qwen2.5-VL-7B-Instruct-Q4_K_M.gguf',
    urls: urlsOf('lmstudio-community/Qwen2.5-VL-7B-Instruct-GGUF', 'Qwen2.5-VL-7B-Instruct-Q4_K_M.gguf'),
    mmproj: {
      filename: 'mmproj-model-f16.gguf',
      size: Math.round(1291.4 * MiB),
      urls: urlsOf('lmstudio-community/Qwen2.5-VL-7B-Instruct-GGUF', 'mmproj-model-f16.gguf'),
    },
    desc: {
      zh: '质量优先：复杂图表、长文截图更稳（约 5.7 GB，含视觉投影，内存建议 16 GB+）',
      en: 'Quality first: steadier on complex charts and long screenshots (~5.7 GB incl. projector, 16 GB+ RAM suggested)',
    },
  },
  {
    id: 'qwen2.5-1.5b-q4',
    name: 'Qwen2.5-1.5B-Instruct',
    kind: 'text',
    quant: 'Q4_K_M',
    size: Math.round(1065.6 * MiB),
    filename: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    urls: urlsOf('Qwen/Qwen2.5-1.5B-Instruct-GGUF', 'qwen2.5-1.5b-instruct-q4_k_m.gguf'),
    recommended: true,
    desc: {
      zh: '轻量文字模型：给小V 实时陪伴、纯文字翻译用，启动快占用低（约 1.0 GB）',
      en: 'Lightweight text model for XiaoV companion and text-only translation (~1.0 GB)',
    },
  },
  {
    id: 'qwen2.5-3b-q4',
    name: 'Qwen2.5-3B-Instruct',
    kind: 'text',
    quant: 'Q4_K_M',
    size: Math.round(2007.4 * MiB),
    filename: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    urls: urlsOf('Qwen/Qwen2.5-3B-Instruct-GGUF', 'qwen2.5-3b-instruct-q4_k_m.gguf'),
    desc: {
      zh: '文字对话更聪明一些，适合小V 深度聊天与整理手记（约 1.9 GB）',
      en: 'Smarter text chat for deeper XiaoV conversations and note keeping (~1.9 GB)',
    },
  },
]

export function formatBytes(bytes: number | undefined | null): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`
}
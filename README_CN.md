# NASA 每日一图画廊

[English](README.md) | **简体中文**

一个全屏、可缩放的 NASA **每日天文一图（Astronomy Picture of the Day，APOD）** 画廊。收录 2021 年至今的两千多张每日图片，支持按年份筛选，并可在高分辨率原图上流畅地平移与缩放浏览，界面提供简体中文 / English 双语切换。

![NASA 每日一图画廊 — 中文界面](screenshots/screenshot_cn.png)

> 英文界面截图见 [README.md](README.md)。

## 功能特性

- **深度缩放查看器** — 基于 OpenSeadragon：支持滚轮 / 双指缩放、拖拽平移、双击放大到指定位置（再次双击回到适配视图）；缩放范围从「适配屏幕」到 200%（原生像素的 2 倍），并可一键切换到 **1:1** 原始尺寸。
- **原始分辨率** — 每张图片直接加载 NASA 的原始图片地址（优先 `hdurl`），无需把大图打进仓库，也能查看全尺寸细节。
- **年份时间轴** — 在「所有时间」与各个年份（2021–2026）之间切换，并实时显示每个年份的作品数量。
- **缩略图胶片条** — 展示当前筛选结果的全部缩略图；通过 `IntersectionObserver` 懒加载（最多 4 个并发请求），滚动远离后自动卸载。
- **流畅浏览** — 上一张 / 下一张按钮、方向键、触屏左右滑动切换，并预加载相邻作品。全分辨率图片下载期间先展示模糊背景预览，再淡入正片。
- **双语界面** — 根据浏览器语言自动判断中文 / 英文，手动切换结果保存在 `localStorage`，每张作品的标题与说明均提供中文翻译。
- **可分享的深链接** — 每张作品都有 `#/YYYY-MM-DD` 形式的锚点地址；打开链接会自动选中对应年份。
- **沉浸式浏览** — 放大查看时，界面会在空闲一段时间后自动隐藏，移动鼠标或键盘聚焦时重新出现。
- **无障碍与响应式** — 控件支持键盘操作，带有 ARIA 标签与实时播报，支持 `prefers-reduced-motion`，并适配桌面与移动端布局。

## 技术栈

| 层次 | 选型 |
| --- | --- |
| 语言 | TypeScript（严格模式） |
| 构建工具 | Vite 8（`base: './'`，ES2022 目标） |
| 图片查看器 | OpenSeadragon 6 |
| 字体 | Manrope Variable、Noto Serif SC（来自 `@fontsource`） |
| 数据处理脚本 | Python 3（`requests`、`Pillow`） |
| 翻译 | Google Translate 公共接口（`translate.googleapis.com`） |

## 项目结构

```
.
├── index.html                  # 应用外壳与静态界面文案
├── src/
│   ├── main.ts                 # 画廊状态、国际化、时间轴、胶片条、快捷键
│   ├── viewer.ts               # OpenSeadragon 封装（PhotoViewer）
│   ├── style.css               # 布局、主题与动画
│   └── types.ts                # 清单与作品数据类型
├── public/
│   ├── manifest.json           # 站点信息 + 日期索引（已提交）
│   ├── details/<年份>/<日期>.json           # 每张作品的完整元数据（生成）
│   ├── thumbnails/<年份>/<日期>.webp        # 512 px 背景缩略图（生成）
│   └── thumbnails-small/<年份>/<日期>.webp  # 192 px 胶片条缩略图（生成）
├── nasa_apod/
│   ├── download.py             # 从 NASA 下载 APOD JSON 与高清原图
│   └── transform.py            # 生成清单、详情、缩略图与翻译
├── nginx.conf.example          # 子路径部署的 Nginx 配置示例
└── screenshots/                # README 截图
```

## 快速开始

### 环境要求

- **Node.js** `^20.19.0` 或 `>=22.12.0`（Vite 8 的要求）
- **npm**
- **Python 3.9+**，并安装 `requests` 与 `Pillow` — 仅数据生成脚本需要

### 安装并本地运行

```bash
npm install
npm run dev
```

Vite 会输出本地访问地址（通常为 `http://localhost:5173`）。

### 构建

```bash
npm run build     # tsc --noEmit && vite build → dist/
npm run preview   # 本地预览生产构建
```

由于 Vite 配置了 `base: './'`，`dist/` 中的内容既可以部署在域名根目录，也可以部署在任意子路径下。

> **注意：** [`.gitignore`](.gitignore) 已忽略 `public/details/`、`public/thumbnails/`、`public/thumbnails-small/` 以及 `nasa_apod/<年份>/` 下的原始下载文件。全新克隆的仓库中只有 `public/manifest.json`，需要运行下方的数据生成脚本重新生成画廊所需的资源。

## 数据生成流程

仓库不包含图片二进制文件：元数据、缩略图与翻译均由两个 Python 脚本从 NASA APOD 接口生成。

### 1. 下载 APOD 数据与原图

```bash
python -m pip install requests pillow
python nasa_apod/download.py -d nasa_apod -s 2026-12-01 -e 2026-12-21
```

脚本会对日期范围内的每一天：

1. 请求 `https://science.nasa.gov/wp-json/wp/v2/apod-basic/<YYMMDD>` 的 APOD 记录，并保存为 `<目录>/<年份>/<YYYY-MM-DD>.json`。
2. 下载原始图片（`hdurl`，不存在时回退到 `url`）到 `<目录>/<年份>/<YYYY-MM-DD>_<原文件名>`。
3. 跳过以下日期：接口无数据、非图片内容（`media_type != image`）、本地已存在，或超出 APOD 档案范围（早于 1995-06-16 或晚于今天）。
4. 使用线程池并行下载（默认并发数为 `min(8, 天数)`）。

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `-s`, `--start YYYY-MM-DD` | 起始日期 | 结束日期前 7 天 |
| `-e`, `--end YYYY-MM-DD` | 结束日期 | 今天 |
| `-p`, `--parallel N` | 并发线程数 | `min(8, 天数)` |
| `-d`, `--directory DIR` | 输出根目录 | `.` |
| `-v`, `--verbose` | 输出调试日志 | 关闭 |

> `transform.py` 默认从 `nasa_apod/` 读取源 JSON，因此请传入 `-d nasa_apod`（或在 `nasa_apod/` 目录内运行 `download.py`），以保证两个脚本的数据目录一致。

### 2. 生成清单、详情、缩略图与翻译

```bash
python nasa_apod/transform.py
```

脚本会：

- 扫描 `nasa_apod/` 下的 APOD JSON 文件，只保留拥有可读取本地图片的日期。
- 写入轻量的 **`public/manifest.json`**（站点信息 + `[{ "date": "YYYY-MM-DD" }]`，按日期倒序）。
- 为每张作品写入详情文件 **`public/details/<年份>/<日期>.json`**，并清理过期文件。
- 生成 WebP 缩略图（已存在的会跳过）：
  - `public/thumbnails/<年份>/<日期>.webp` — 长边 512 px，质量 82（背景图）。
  - `public/thumbnails-small/<年份>/<日期>.webp` — 长边 192 px，质量 75（胶片条）。
- 仅在 `zh` 字段为空时，通过 Google Translate 将英文 `title` 与 `explanation` 翻译为简体中文；重复运行时保留已有的中文译文。

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `-s`, `--source DIR` | APOD JSON 源目录 | `nasa_apod/` |
| `-m`, `--manifest PATH` | 输出的清单路径 | `public/manifest.json` |
| `-t`, `--thumbnails DIR` | 大缩略图输出目录 | `public/thumbnails/` |
| `--small-thumbnails DIR` | 小缩略图输出目录 | `public/thumbnails-small/` |
| `-d`, `--details DIR` | 详情 JSON 输出目录 | `public/details/` |
| `-v`, `--verbose` | 输出调试日志 | 关闭 |

### 数据格式

`public/manifest.json` 只保存日期索引，完整文案按需加载：

```json
{
  "site": {
    "title": { "zh": "NASA 每日一图", "en": "NASA APOD" },
    "author": "Clark Jian"
  },
  "pictures": [
    { "date": "2026-12-21" },
    { "date": "2026-12-20" }
  ]
}
```

`public/details/2026/2026-12-21.json`：

```json
{
  "date": "2026-12-21",
  "title": { "zh": "NGC 1365：大棒旋星系", "en": "NGC 1365: The Great Barred Spiral Galaxy" },
  "explanation": { "zh": "……", "en": "…" },
  "url": "https://…/original-image.jpg",
  "permalink": "https://…/apod-page",
  "credit": "Image Credit & Copyright: …",
  "authors": ["…"]
}
```

其中 `url` 指向 NASA 的原始图片，由查看器直接打开；`permalink` 指向 NASA APOD 页面。

## 使用方式

| 操作 | 方式 |
| --- | --- |
| 放大 / 缩小 | 鼠标滚轮、双指捏合、`+` / `-` 键，或工具栏按钮 |
| 平移 | 拖拽 |
| 双击 / 双击触摸 | 放大到该位置；已放大时回到适配视图 |
| 适配屏幕 | `0` 键或适配按钮 |
| 原始尺寸（1:1） | `1` 键或 `1:1` 按钮 |
| 上一张 / 下一张 | `←` / `→` 键、两侧箭头按钮，或触屏左右滑动 |
| 跳转到指定作品 | 点击胶片条中的缩略图 |
| 按年份筛选 | 点击时间轴中的年份（或「所有时间」） |
| 全屏 | `F` 键 |
| 固定 / 取消固定界面 | `I` 键（放大时阻止界面自动隐藏） |
| 切换语言 | 右上角的 `EN` / `中文` |

## 配置说明

- **时间轴年份** — 修改 `src/main.ts` 中的 `TIMELINE_YEARS`（默认 `[2026, 2025, 2024, 2023, 2022, 2021]`）。
- **站点标题 / 作者** — 修改 `public/manifest.json` 中的 `site`（缺失时回退到 `src/main.ts` 中的默认值）。
- **界面文案** — `src/main.ts` 中的 `UI` 字典包含全部中文与英文界面文案。
- **缩略图尺寸** — `nasa_apod/transform.py` 中的 `THUMBNAIL_LONG_EDGE` / `THUMBNAIL_QUALITY` 以及 `SMALL_THUMBNAIL_LONG_EDGE` / `SMALL_THUMBNAIL_QUALITY`。
- **最大缩放倍数** — `src/viewer.ts` 中的 `MAX_ZOOM_PIXEL_RATIO = 2`。

## 部署

1. 执行 `npm run build`。
2. 将 `dist/` 中的全部内容上传到网站目录。站点使用相对路径与 hash 路由，可部署在 `/` 或任意子路径（例如 `/astro/`）下。
3. 可参考 [`nginx.conf.example`](nginx.conf.example) 中的子路径 Nginx 配置及缓存策略：
   - `thumbnails/`、`thumbnails-small/`、`assets/` → `Cache-Control: public, max-age=31536000, immutable`
   - `details/`、`manifest.json` → `Cache-Control: no-cache`

不需要额外的服务端重写规则：作品切换完全通过 `#/日期` 锚点完成。

## 说明与免责声明

- APOD 的图片、标题与说明版权归 NASA 及原作者所有，查看器中会展示每张作品的 `credit` 与 `authors` 信息。
- 中文翻译由程序自动生成，可能存在不准确之处。
- 查看器运行时需要联网访问 NASA 的图片地址。

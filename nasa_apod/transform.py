import argparse
import glob
import html
import json
import logging
import os
import re
import sys
import time
import warnings
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Optional

import requests
from PIL import Image, ImageOps

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
DEFAULT_SOURCE_DIR = SCRIPT_DIR
DEFAULT_MANIFEST_PATH = os.path.join(PROJECT_ROOT, "public", "manifest.json")
DEFAULT_THUMBNAIL_DIR = os.path.join(PROJECT_ROOT, "public", "thumbnails")
DEFAULT_SMALL_THUMBNAIL_DIR = os.path.join(PROJECT_ROOT, "public", "thumbnails-small")
DEFAULT_DETAILS_DIR = os.path.join(PROJECT_ROOT, "public", "details")

LOG = logging.getLogger(__name__)

THUMBNAIL_LONG_EDGE = 512
THUMBNAIL_QUALITY = 82
SMALL_THUMBNAIL_LONG_EDGE = 192
SMALL_THUMBNAIL_QUALITY = 75
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}

GOOGLE_TRANSLATE_URL = "https://translate.googleapis.com/translate_a/t"
TRANSLATE_SOURCE_LANG = "en"
TRANSLATE_TARGET_LANG = "zh-CN"
TRANSLATE_TIMEOUT = 30
TRANSLATE_WORKERS = 6
TRANSLATE_MAX_ITEMS = 20
TRANSLATE_MAX_CHARS = 3500
TRANSLATE_MAX_RETRIES = 3
TRANSLATE_RETRY_DELAY = 1.5
TRANSLATE_PROGRESS_EVERY = 50

_BR_RE = re.compile(r"<\s*br\s*/?\s*>", re.IGNORECASE)
_BLOCK_END_RE = re.compile(r"</\s*(?:p|div|li|h[1-6])\s*>", re.IGNORECASE)
_TAG_RE = re.compile(r"<[^>]+>")
_BOLD_RE = re.compile(r"<b\b[^>]*>.*?</b>", re.IGNORECASE | re.DOTALL)
_EXPLANATION_PREFIX_RE = re.compile(r"^\s*Explanation\s*[:：]\s*", re.IGNORECASE)
_AUTHORS_LABEL_RE = re.compile(
    r"Authors\s*(?:&amp;|&|and)\s*editors\s*:", re.IGNORECASE
)
_AUTHORS_END_RE = re.compile(r"<\s*(?:br|p|b)\b", re.IGNORECASE)
_FALLBACK_SPLIT_RE = re.compile(r"\s*(?:,|;|&|\band\b)\s*", re.IGNORECASE)
_DOMAIN_RE = re.compile(
    r"^(?:https?://|www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:[/:?#]\S*)?$"
)
_SKIP_AUTHOR_WORDS = {
    "copyright",
    "credit",
    "image credit",
    "video credit",
    "text",
    "music",
    "source",
    "license",
}


def _html_to_text(value, keep_newlines: bool = False) -> str:
    if not value:
        return ""
    text = re.sub(r"\s+", " ", str(value))
    text = _BR_RE.sub("\n", text)
    text = _BLOCK_END_RE.sub("\n", text)
    text = _TAG_RE.sub("", text)
    text = html.unescape(text).replace("\xa0", " ")
    lines = [re.sub(r"[ \t\r\f\v]+", " ", line).strip() for line in text.split("\n")]
    lines = [line for line in lines if line]
    return "\n".join(lines) if keep_newlines else " ".join(lines)


def _clean_explanation(value) -> str:
    text = _html_to_text(value, keep_newlines=True)
    while True:
        stripped = _EXPLANATION_PREFIX_RE.sub("", text, count=1).strip()
        if stripped == text:
            break
        text = stripped
    return text


def _anchor_names_outside_parentheses(credit_html: str) -> list:
    html_without_labels = _BOLD_RE.sub(" ", credit_html or "")
    tokens = re.split(r"(<[^>]+>)", html_without_labels)
    names = []
    depth = 0
    in_anchor = False
    anchor_depth = 0
    anchor_parts = []
    for token in tokens:
        if not token:
            continue
        if token.startswith("<"):
            if re.match(r"<a\b", token, re.IGNORECASE):
                in_anchor = True
                anchor_depth = depth
                anchor_parts = []
            elif re.match(r"</a\s*>", token, re.IGNORECASE):
                if in_anchor and anchor_depth == 0:
                    name = _html_to_text("".join(anchor_parts))
                    if (
                        name
                        and name.lower() not in _SKIP_AUTHOR_WORDS
                        and not _DOMAIN_RE.match(name)
                        and name not in names
                    ):
                        names.append(name)
                in_anchor = False
            continue
        if in_anchor:
            anchor_parts.append(token)
        for char in token:
            if char in "(（":
                depth += 1
            elif char in ")）":
                depth = max(0, depth - 1)
    return names


def _extract_authors(basic_html: str) -> list:
    if not basic_html:
        return []
    match = _AUTHORS_LABEL_RE.search(basic_html)
    if not match:
        return []
    rest = basic_html[match.end() :]
    rest = re.sub(r"^\s*</b\s*>", " ", rest, count=1, flags=re.IGNORECASE)
    end = _AUTHORS_END_RE.search(rest)
    if end:
        rest = rest[: end.start()]

    authors = _anchor_names_outside_parentheses(rest)
    if authors:
        return authors

    text = _html_to_text(rest)
    text = re.sub(r"\([^)]*\)", " ", text)
    for part in _FALLBACK_SPLIT_RE.split(text):
        name = part.strip(" .;,")
        if name and name.lower() not in _SKIP_AUTHOR_WORDS and name not in authors:
            authors.append(name)
    return authors


MANAGED_FIELDS = {
    "date",
    "title",
    "explanation",
    "url",
    "permalink",
    "credit",
    "authors",
}
DROPPED_FIELDS = {"post_id", "media_type", "file"}


def _existing_zh(previous: Optional[dict], field: str) -> str:
    if not isinstance(previous, dict):
        return ""
    value = previous.get(field)
    if isinstance(value, dict):
        zh = value.get("zh")
        return zh.strip() if isinstance(zh, str) else ""
    if isinstance(value, str):
        return value.strip()
    return ""


def build_picture(data: dict, previous: Optional[dict]) -> dict:
    date = str(data.get("date", "")).strip()
    title_en = _html_to_text(data.get("title"))
    explanation_en = _clean_explanation(data.get("explanation"))

    credit_html = data.get("credit") or data.get("copyright") or ""
    credit_text = _html_to_text(credit_html)
    if not credit_text:
        credit_text = _html_to_text(data.get("copyright"))

    image_url = data.get("hdurl") or data.get("url") or ""
    permalink = data.get("permalink") or data.get("url") or ""

    entry = {}
    if isinstance(previous, dict):
        for key, value in previous.items():
            if key not in MANAGED_FIELDS and key not in DROPPED_FIELDS:
                entry[key] = value

    entry.update(
        {
            "date": date,
            "title": {
                "zh": _existing_zh(previous, "title"),
                "en": title_en,
            },
            "explanation": {
                "zh": _existing_zh(previous, "explanation"),
                "en": explanation_en,
            },
            "url": image_url,
            "permalink": permalink,
            "credit": credit_text,
            "authors": _extract_authors(data.get("basic_html") or ""),
        }
    )
    return entry


def _load_manifest(path: str) -> dict:
    if not os.path.isfile(path):
        LOG.warning("未找到 manifest.json，将新建: %s", path)
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError) as exc:
        raise ValueError(f"读取 manifest.json 失败: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("manifest.json 顶层必须是 JSON 对象")
    return data


def _write_json(path: str, data) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp_path = path + ".part"
    with open(tmp_path, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    os.replace(tmp_path, path)


def _save_manifest(path: str, data: dict) -> None:
    _write_json(path, data)


def _scan_json_files(source_dir: str) -> list:
    paths = []
    if not os.path.isdir(source_dir):
        return paths
    for root, dirs, files in os.walk(source_dir):
        dirs.sort()
        for name in sorted(files):
            if name.lower().endswith(".json"):
                paths.append(os.path.join(root, name))
    return paths


def _load_json_file(path: str) -> Optional[dict]:
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError) as exc:
        LOG.warning("读取失败，跳过 %s: %s", path, exc)
        return None
    if not isinstance(data, dict):
        LOG.warning("内容不是 JSON 对象，跳过: %s", path)
        return None
    return data


def _date_from_filename(path: str) -> str:
    stem = os.path.splitext(os.path.basename(path))[0]
    return stem if re.fullmatch(r"\d{4}-\d{2}-\d{2}", stem) else ""


def _is_readable_image(path: str) -> bool:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            with Image.open(path) as img:
                img.size
        return True
    except Exception:
        return False


def _find_local_image(source_dir: str, date_str: str) -> Optional[str]:
    pattern = os.path.join(source_dir, "*", f"{date_str}_*")
    for path in sorted(glob.glob(pattern)):
        if not os.path.isfile(path) or path.endswith(".part"):
            continue
        name = os.path.basename(path).lower()
        if name.endswith("_news-thumbnail.png"):
            continue
        if os.path.splitext(name)[1] not in IMAGE_EXTENSIONS:
            continue
        if not _is_readable_image(path):
            LOG.warning("跳过无法读取的图片文件: %s", path)
            continue
        return path
    return None


def _thumbnail_path(thumb_dir: str, date_str: str) -> str:
    year = date_str[:4] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_str) else ""
    return os.path.join(thumb_dir, year, f"{date_str}.webp")


def _generate_thumbnail(
    source_path: str,
    target_path: str,
    long_edge: int = THUMBNAIL_LONG_EDGE,
    quality: int = THUMBNAIL_QUALITY,
) -> None:
    with Image.open(source_path) as img:
        if img.format == "JPEG":
            img.draft("RGB", (long_edge * 2, long_edge * 2))
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA") or (
            img.mode == "P" and "transparency" in img.info
        ):
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (0, 0, 0))
            background.paste(rgba, mask=rgba.split()[-1])
            img = background
        else:
            img = img.convert("RGB")
        img.thumbnail(
            (long_edge, long_edge), Image.Resampling.LANCZOS
        )
        tmp_path = target_path + ".part"
        try:
            img.save(tmp_path, format="WEBP", quality=quality, method=4)
            os.replace(tmp_path, target_path)
        except Exception:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
            raise


def generate_thumbnails(
    source_dir: str,
    thumb_dir: str,
    dates: list,
    long_edge: int = THUMBNAIL_LONG_EDGE,
    quality: int = THUMBNAIL_QUALITY,
) -> dict:
    os.makedirs(thumb_dir, exist_ok=True)
    stats = {"generated": 0, "exists": 0, "no_source": 0, "failed": 0}
    for date_str in dates:
        target_path = _thumbnail_path(thumb_dir, date_str)
        if os.path.isfile(target_path) and os.path.getsize(target_path) > 0:
            stats["exists"] += 1
            continue
        source_path = _find_local_image(source_dir, date_str)
        if not source_path:
            stats["no_source"] += 1
            LOG.debug("[%s] 未找到本地原图，跳过缩略图", date_str)
            continue
        try:
            os.makedirs(os.path.dirname(os.path.abspath(target_path)), exist_ok=True)
            _generate_thumbnail(source_path, target_path, long_edge, quality)
        except Exception as exc:
            stats["failed"] += 1
            LOG.warning("[%s] 生成缩略图失败 (%s): %s", date_str, source_path, exc)
            continue
        stats["generated"] += 1
        LOG.debug("[%s] 缩略图已生成: %s", date_str, target_path)
    return stats


def write_details(pictures: list, details_dir: str) -> dict:
    """Write one JSON per picture under details/<year>/<date>.json and prune stale files."""
    os.makedirs(details_dir, exist_ok=True)
    dates = set()
    written = 0
    for picture in pictures:
        date = str(picture.get("date") or "").strip()
        if not date:
            continue
        dates.add(date)
        target_path = os.path.join(details_dir, date[:4], f"{date}.json")
        _write_json(target_path, picture)
        written += 1

    removed = 0
    for path in glob.glob(os.path.join(details_dir, "*", "*.json")):
        stem = os.path.splitext(os.path.basename(path))[0]
        if stem not in dates:
            try:
                os.remove(path)
                removed += 1
            except OSError as exc:
                LOG.warning("删除旧详情失败 %s: %s", path, exc)
    return {"written": written, "removed": removed}


def _parse_translation_response(data, expected_count: int) -> Optional[list]:
    if not isinstance(data, list) or len(data) != expected_count:
        return None
    results = []
    for item in data:
        if isinstance(item, str):
            results.append(item)
        elif isinstance(item, list) and all(
            isinstance(part, list) and part and isinstance(part[0], str)
            for part in item
        ):
            results.append("".join(part[0] for part in item))
        else:
            return None
    return results


def _request_translations(texts: list) -> Optional[list]:
    params = {
        "client": "gtx",
        "sl": TRANSLATE_SOURCE_LANG,
        "tl": TRANSLATE_TARGET_LANG,
        "q": texts,
    }
    last_error = None
    for attempt in range(1, TRANSLATE_MAX_RETRIES + 1):
        try:
            response = requests.get(
                GOOGLE_TRANSLATE_URL,
                params=params,
                timeout=TRANSLATE_TIMEOUT,
                headers={
                    "User-Agent": "Mozilla/5.0 (compatible; NASA-APOD-Translator/1.0)"
                },
            )
            if response.status_code == 200:
                parsed = _parse_translation_response(response.json(), len(texts))
                if parsed is not None:
                    return parsed
                last_error = "响应格式异常"
            else:
                last_error = f"HTTP {response.status_code}"
        except (requests.RequestException, ValueError) as exc:
            last_error = str(exc)
        if attempt < TRANSLATE_MAX_RETRIES:
            time.sleep(TRANSLATE_RETRY_DELAY * attempt)
    LOG.debug("翻译请求失败（%d 条文本，%s）", len(texts), last_error)
    return None


def _translate_batch(batch: list) -> list:
    texts = [task[2] for task in batch]
    translated = _request_translations(texts)
    if translated is not None:
        return translated
    if len(texts) == 1:
        return [None]
    LOG.warning("批量翻译失败，改为逐条重试（%d 条）", len(texts))
    results = []
    for text in texts:
        single = _request_translations([text])
        results.append(single[0] if single else None)
    return results


def _build_translation_batches(tasks: list) -> list:
    batches = []
    current = []
    current_chars = 0
    for task in tasks:
        length = len(task[2])
        if current and (
            len(current) >= TRANSLATE_MAX_ITEMS
            or current_chars + length > TRANSLATE_MAX_CHARS
        ):
            batches.append(current)
            current = []
            current_chars = 0
        current.append(task)
        current_chars += length
    if current:
        batches.append(current)
    return batches


def translate_pictures(pictures: list) -> dict:
    tasks = []
    for picture in pictures:
        if not isinstance(picture, dict):
            continue
        for field in ("title", "explanation"):
            value = picture.get(field)
            if not isinstance(value, dict):
                continue
            zh = value.get("zh")
            en = value.get("en")
            if isinstance(zh, str) and zh.strip():
                continue
            if not isinstance(en, str) or not en.strip():
                continue
            tasks.append((picture, field, en))

    stats = {"translated": 0, "failed": 0}
    if not tasks:
        LOG.info("翻译：没有需要翻译的文本")
        return stats

    batches = _build_translation_batches(tasks)
    LOG.info(
        "开始批量翻译：%d 条文本，分 %d 批，并发 %d",
        len(tasks),
        len(batches),
        min(TRANSLATE_WORKERS, len(batches)),
    )
    with ThreadPoolExecutor(max_workers=min(TRANSLATE_WORKERS, len(batches))) as executor:
        futures = {
            executor.submit(_translate_batch, batch): batch for batch in batches
        }
        done_batches = 0
        for future in as_completed(futures):
            batch = futures[future]
            done_batches += 1
            try:
                results = future.result()
            except Exception as exc:
                LOG.warning("翻译批次异常: %s", exc)
                results = [None] * len(batch)
            for (picture, field, _), text in zip(batch, results):
                if isinstance(text, str) and text.strip():
                    picture[field]["zh"] = text.strip()
                    stats["translated"] += 1
                else:
                    stats["failed"] += 1
            if done_batches % TRANSLATE_PROGRESS_EVERY == 0 or done_batches == len(batches):
                LOG.info(
                    "翻译进度：%d/%d 批（成功 %d / 失败 %d）",
                    done_batches,
                    len(batches),
                    stats["translated"],
                    stats["failed"],
                )
    return stats


def _load_previous_pictures(manifest: dict, details_dir: str) -> tuple:
    """Collect previous localized copy from an old full manifest or existing details."""
    previous = {}
    manifest_dates = set()
    old_pictures = manifest.get("pictures")
    if isinstance(old_pictures, list):
        for item in old_pictures:
            if (
                isinstance(item, dict)
                and isinstance(item.get("date"), str)
                and item["date"].strip()
            ):
                date = item["date"].strip()
                if date in manifest_dates:
                    LOG.warning("manifest 中日期重复，保留后者: %s", date)
                manifest_dates.add(date)
                if isinstance(item.get("title"), dict) or isinstance(
                    item.get("explanation"), dict
                ):
                    previous[date] = item
            else:
                LOG.warning("manifest 中存在缺少 date 的条目，已忽略")

    if os.path.isdir(details_dir):
        for path in glob.glob(os.path.join(details_dir, "*", "*.json")):
            try:
                with open(path, "r", encoding="utf-8") as fp:
                    detail = json.load(fp)
            except (OSError, ValueError) as exc:
                LOG.warning("读取详情失败，跳过 %s: %s", path, exc)
                continue
            if not isinstance(detail, dict):
                continue
            date = str(detail.get("date") or "").strip()
            if date:
                previous.setdefault(date, detail)
    return previous, manifest_dates


def transform(
    source_dir: str,
    manifest_path: str,
    thumb_dir: str,
    small_thumb_dir: Optional[str] = None,
    details_dir: Optional[str] = None,
) -> int:
    if not os.path.isdir(source_dir):
        LOG.error("源目录不存在: %s", source_dir)
        return 1

    if small_thumb_dir is None:
        small_thumb_dir = os.path.join(
            os.path.dirname(os.path.abspath(thumb_dir)), "thumbnails-small"
        )
    if details_dir is None:
        details_dir = os.path.join(
            os.path.dirname(os.path.abspath(manifest_path)), "details"
        )

    try:
        manifest = _load_manifest(manifest_path)
    except ValueError as exc:
        LOG.error("%s", exc)
        return 1

    previous_pictures, existing_dates = _load_previous_pictures(manifest, details_dir)

    json_files = _scan_json_files(source_dir)
    if not json_files:
        LOG.warning("未在 %s 中找到 JSON 文件", source_dir)

    pictures_by_date = {}
    disk_dates = set()
    skipped = 0
    for path in json_files:
        data = _load_json_file(path)
        if data is None:
            skipped += 1
            continue
        date = str(data.get("date") or "").strip()
        if not date:
            date = _date_from_filename(path)
        if not date:
            LOG.warning("缺少 date 字段，跳过: %s", path)
            skipped += 1
            continue
        if date in disk_dates:
            LOG.warning("日期重复，后者覆盖前者: %s (%s)", date, path)
        disk_dates.add(date)
        previous = pictures_by_date.get(date) or previous_pictures.get(date)
        pictures_by_date[date] = build_picture(data, previous)

    missing_image_dates = []
    for date in sorted(pictures_by_date.keys(), reverse=True):
        if not _find_local_image(source_dir, date):
            missing_image_dates.append(date)
            del pictures_by_date[date]

    valid_dates = set(pictures_by_date)
    removed_dates = sorted(existing_dates - valid_dates, reverse=True)
    sorted_dates = sorted(pictures_by_date.keys(), reverse=True)
    pictures = [pictures_by_date[date] for date in sorted_dates]
    translate_stats = translate_pictures(pictures)

    details_stats = write_details(pictures, details_dir)
    manifest["pictures"] = [{"date": picture["date"]} for picture in pictures]
    try:
        _save_manifest(manifest_path, manifest)
    except OSError as exc:
        LOG.error("写入 manifest.json 失败: %s", exc)
        return 1

    added = len(valid_dates - existing_dates)
    updated = len(valid_dates & existing_dates)
    removed = len(removed_dates)
    if missing_image_dates:
        LOG.info(
            "跳过本地原图不存在、无法读取或为占位图的日期 %d 条: %s",
            len(missing_image_dates),
            ", ".join(missing_image_dates),
        )
    if removed_dates:
        LOG.info("从 manifest 移除条目 %d 条: %s", removed, ", ".join(removed_dates))
    LOG.info(
        "完成：扫描 JSON %d 个，pictures 共 %d 条（新增 %d / 更新 %d / 移除 %d），翻译成功 %d / 失败 %d，跳过 %d 条 -> %s",
        len(json_files),
        len(pictures),
        added,
        updated,
        removed,
        translate_stats["translated"],
        translate_stats["failed"],
        skipped,
        manifest_path,
    )
    LOG.info(
        "详情：写入 %d 条 / 清理旧文件 %d 个 -> %s",
        details_stats["written"],
        details_stats["removed"],
        details_dir,
    )

    thumb_specs = [
        ("缩略图", thumb_dir, THUMBNAIL_LONG_EDGE, THUMBNAIL_QUALITY),
        ("小缩略图", small_thumb_dir, SMALL_THUMBNAIL_LONG_EDGE, SMALL_THUMBNAIL_QUALITY),
    ]
    for label, target_dir, long_edge, quality in thumb_specs:
        thumb_stats = generate_thumbnails(
            source_dir, target_dir, sorted_dates, long_edge, quality
        )
        LOG.info(
            "%s：新生成 %d / 已存在跳过 %d / 无本地原图 %d / 失败 %d -> %s",
            label,
            thumb_stats["generated"],
            thumb_stats["exists"],
            thumb_stats["no_source"],
            thumb_stats["failed"],
            target_dir,
        )
    return 0


def _parse_args(argv: list) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="扫描 NASA APOD JSON，生成轻量 manifest、详情 JSON 与大小缩略图"
    )
    parser.add_argument(
        "-s",
        "--source",
        default=DEFAULT_SOURCE_DIR,
        help=f"APOD JSON 源目录，默认 {DEFAULT_SOURCE_DIR}",
    )
    parser.add_argument(
        "-m",
        "--manifest",
        default=DEFAULT_MANIFEST_PATH,
        help=f"输出 manifest.json 路径，默认 {DEFAULT_MANIFEST_PATH}",
    )
    parser.add_argument(
        "-t",
        "--thumbnails",
        default=DEFAULT_THUMBNAIL_DIR,
        help=f"缩略图输出目录，默认 {DEFAULT_THUMBNAIL_DIR}",
    )
    parser.add_argument(
        "--small-thumbnails",
        default=DEFAULT_SMALL_THUMBNAIL_DIR,
        help=f"192px 小缩略图输出目录，默认 {DEFAULT_SMALL_THUMBNAIL_DIR}",
    )
    parser.add_argument(
        "-d",
        "--details",
        default=DEFAULT_DETAILS_DIR,
        help=f"详情输出目录，默认 {DEFAULT_DETAILS_DIR}",
    )
    parser.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="开启调试日志输出",
    )
    return parser.parse_args(argv)


def main(argv: list = None) -> int:
    args = _parse_args(argv if argv is not None else sys.argv[1:])
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
    )
    return transform(
        args.source,
        args.manifest,
        args.thumbnails,
        args.small_thumbnails,
        args.details,
    )


if __name__ == "__main__":
    sys.exit(main())

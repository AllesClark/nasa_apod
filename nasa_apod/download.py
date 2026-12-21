import argparse
import glob
import json
import logging
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Optional
from urllib.parse import urlparse

import requests

APOD_API_BASE = "https://science.nasa.gov/wp-json/wp/v2/apod-basic"
DEFAULT_DIRECTORY = "."
DEFAULT_DAYS = 7
DEFAULT_MAX_PARALLEL = 8
REQUEST_TIMEOUT = 30
APOD_START_DATE = date(1995, 6, 16)
REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; NASA-APOD-Downloader/2.0)"
}

LOG = logging.getLogger(__name__)


@dataclass
class DayResult:
    target_date: date
    json_status: str
    image_status: str


def _api_date(d: date) -> str:
    return d.strftime("%y%m%d")


def _parse_date_arg(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"日期格式错误（应为 YYYY-MM-DD）：{value}"
        ) from exc


def _fetch_apod_json(d: date) -> Optional[dict]:
    url = f"{APOD_API_BASE}/{_api_date(d)}"
    LOG.debug("请求接口: %s", url)
    response = requests.get(url, timeout=REQUEST_TIMEOUT, headers=REQUEST_HEADERS)
    if response.status_code == 404:
        return None
    response.raise_for_status()
    data = response.json()
    return data if isinstance(data, dict) else None


def _json_path(d: date, directory: str) -> str:
    return os.path.join(directory, str(d.year), f"{d.strftime('%Y-%m-%d')}.json")


def _load_local_json(path: str) -> Optional[dict]:
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _save_json(path: str, data: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = path + ".part"
    with open(tmp_path, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    os.replace(tmp_path, path)


def _get_apod_json(d: date, directory: str):
    json_path = _json_path(d, directory)
    data = _load_local_json(json_path)
    if data is not None:
        LOG.info("[%s] JSON 已存在，跳过下载: %s", d, json_path)
        return data, "exists"

    try:
        data = _fetch_apod_json(d)
    except (requests.RequestException, ValueError) as exc:
        LOG.error("[%s] 接口请求失败: %s", d, exc)
        return None, "failed"

    if not data or not data.get("date"):
        LOG.info("[%s] 接口无数据，跳过", d)
        return None, "skipped"

    try:
        _save_json(json_path, data)
    except OSError as exc:
        LOG.error("[%s] 保存 JSON 失败: %s", d, exc)
    else:
        LOG.info("[%s] JSON 已保存: %s", d, json_path)
    return data, "downloaded"


def _extract_filename_from_url(image_url: str) -> str:
    parsed = urlparse(image_url)
    filename = os.path.basename(parsed.path)
    return filename or "apod.jpg"


def _build_save_path(d: date, image_url: str, directory: str) -> str:
    year_dir = os.path.join(directory, str(d.year))
    original_name = _extract_filename_from_url(image_url)
    return os.path.join(year_dir, f"{d.strftime('%Y-%m-%d')}_{original_name}")


def _find_existing_file(d: date, save_path: str, directory: str) -> Optional[str]:
    if os.path.isfile(save_path):
        return save_path
    year_dir = os.path.join(directory, str(d.year))
    pattern = os.path.join(year_dir, f"{d.strftime('%Y-%m-%d')}_*")
    for candidate in sorted(glob.glob(pattern)):
        if os.path.isfile(candidate) and not candidate.endswith(".part"):
            return candidate
    return None


def _download_file(url: str, save_path: str) -> None:
    os.makedirs(os.path.dirname(save_path), exist_ok=True)
    LOG.info("开始下载: %s -> %s", url, save_path)
    tmp_path = save_path + ".part"
    with requests.get(
        url, stream=True, timeout=REQUEST_TIMEOUT, headers=REQUEST_HEADERS
    ) as resp:
        resp.raise_for_status()
        with open(tmp_path, "wb") as fp:
            for chunk in resp.iter_content(chunk_size=1024 * 64):
                if chunk:
                    fp.write(chunk)
    os.replace(tmp_path, save_path)


def process_one_day(d: date, directory: str) -> DayResult:
    data, json_status = _get_apod_json(d, directory)
    if data is None:
        image_status = "skipped" if json_status == "skipped" else "failed"
        return DayResult(d, json_status, image_status)

    media_type = data.get("media_type")
    if media_type and str(media_type).lower() != "image":
        LOG.warning("[%s] 非图片内容（media_type=%s），跳过", d, media_type)
        return DayResult(d, json_status, "skipped")

    image_url = data.get("hdurl") or data.get("url")
    if not image_url:
        LOG.warning("[%s] 未找到 hdurl/url，跳过", d)
        return DayResult(d, json_status, "skipped")

    save_path = _build_save_path(d, image_url, directory)
    existing_path = _find_existing_file(d, save_path, directory)
    if existing_path:
        LOG.info("[%s] 图片已存在，跳过下载: %s", d, existing_path)
        return DayResult(d, json_status, "exists")

    try:
        _download_file(image_url, save_path)
    except (requests.RequestException, OSError) as exc:
        LOG.error("[%s] 下载失败: %s", d, exc)
        tmp_path = save_path + ".part"
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        return DayResult(d, json_status, "failed")

    LOG.info("[%s] 图片下载完成: %s", d, save_path)
    return DayResult(d, json_status, "downloaded")


def resolve_target_dates(
    start_date: Optional[date], end_date: Optional[date]
) -> list:
    end = end_date or date.today()
    start = start_date or (end - timedelta(days=DEFAULT_DAYS))
    if start > end:
        raise ValueError("起始日期不能晚于结束日期")

    dates = []
    cursor = start
    while cursor <= end:
        if cursor < APOD_START_DATE:
            LOG.warning("日期 %s 早于 APOD 起始日期，跳过", cursor)
        elif cursor > date.today():
            LOG.warning("日期 %s 晚于今天，跳过", cursor)
        else:
            dates.append(cursor)
        cursor += timedelta(days=1)
    return dates


def _parse_args(argv: list) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="下载 NASA APOD 每日 JSON 与高清图到指定目录"
    )
    parser.add_argument(
        "-s",
        "--start",
        type=_parse_date_arg,
        default=None,
        help="起始日期（YYYY-MM-DD），默认 end-7 天",
    )
    parser.add_argument(
        "-e",
        "--end",
        type=_parse_date_arg,
        default=None,
        help="结束日期（YYYY-MM-DD），默认今天",
    )
    parser.add_argument(
        "-p",
        "--parallel",
        dest="parallel",
        type=int,
        default=None,
        help=f"并行数（线程数），默认 min({DEFAULT_MAX_PARALLEL}, 天数)",
    )
    parser.add_argument(
        "-d",
        "--directory",
        default=DEFAULT_DIRECTORY,
        help=f"输出根目录，默认 {DEFAULT_DIRECTORY}",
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

    try:
        target_dates = resolve_target_dates(args.start, args.end)
    except ValueError as exc:
        LOG.error("参数错误: %s", exc)
        return 2

    if args.parallel is not None and args.parallel <= 0:
        LOG.error("参数错误: 并行数必须为正整数")
        return 2

    if not target_dates:
        LOG.info("没有可处理的日期，任务结束")
        return 0

    parallel = args.parallel or min(DEFAULT_MAX_PARALLEL, len(target_dates))
    workers = min(parallel, len(target_dates))
    LOG.info(
        "开始并行处理：日期 %s ~ %s，任务数=%d，并行度=%d",
        target_dates[0],
        target_dates[-1],
        len(target_dates),
        workers,
    )

    results = []
    with ThreadPoolExecutor(max_workers=workers) as executor:
        future_to_date = {
            executor.submit(process_one_day, d, args.directory): d
            for d in target_dates
        }
        for future in as_completed(future_to_date):
            target_date = future_to_date[future]
            try:
                results.append(future.result())
            except Exception as exc:
                LOG.error("[%s] 任务异常: %s", target_date, exc)
                results.append(DayResult(target_date, "failed", "failed"))

    json_counts = {}
    image_counts = {}
    for result in results:
        json_counts[result.json_status] = json_counts.get(result.json_status, 0) + 1
        image_counts[result.image_status] = image_counts.get(result.image_status, 0) + 1

    LOG.info(
        "任务结束：JSON 新下载 %d / 已存在 %d / 无数据 %d；"
        "图片新下载 %d / 已存在 %d / 跳过 %d；接口失败 %d / 图片失败 %d",
        json_counts.get("downloaded", 0),
        json_counts.get("exists", 0),
        json_counts.get("skipped", 0),
        image_counts.get("downloaded", 0),
        image_counts.get("exists", 0),
        image_counts.get("skipped", 0),
        json_counts.get("failed", 0),
        image_counts.get("failed", 0),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

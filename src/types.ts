/** Site title and copy keyed by locale; zh is the default language. */
export interface LocalizedText {
  zh: string;
  en: string;
}

export interface SiteInfo {
  title: LocalizedText;
  author: string;
}

/** Lightweight manifest entry; full copy lives in details/<year>/<date>.json. */
export interface PictureIndex {
  date: string;
}

export interface Picture {
  /** Calendar date in YYYY-MM-DD form; also the unique key and URL hash value. */
  date: string;
  title: LocalizedText;
  explanation: LocalizedText;
  /** Remote original image, opened directly by the viewer. */
  url: string;
  /** NASA APOD article page. */
  permalink: string;
  credit: string;
  authors: string[];
}

export interface GalleryManifest {
  site: SiteInfo;
  pictures: PictureIndex[];
}

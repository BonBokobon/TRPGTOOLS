/** 画像ID→Object URL。使い終わった URL は必ず解放する。 */
export function createUrlCache(fetchBlob: (id: string) => Promise<Blob>) {
  const urls = new Map<string, Promise<string>>();
  const revoke = (url: Promise<string>) => void url.then((value) => URL.revokeObjectURL(value), () => {});
  return {
    get(id: string): Promise<string> {
      let url = urls.get(id);
      if (!url) {
        const created = url = fetchBlob(id).then((blob) => URL.createObjectURL(blob));
        urls.set(id, created);
        created.catch(() => { if (urls.get(id) === created) urls.delete(id); });
      }
      return url;
    },
    release(id: string) {
      const url = urls.get(id);
      if (url) { urls.delete(id); revoke(url); }
    },
    clear() { urls.forEach(revoke); urls.clear(); },
  };
}
export type UrlCache = ReturnType<typeof createUrlCache>;

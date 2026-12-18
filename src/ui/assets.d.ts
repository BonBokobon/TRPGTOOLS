// esbuild の file ローダーで読み込む音（ビルド後のファイルの URL になる）。
declare module "*.mp3" {
  const url: string;
  export default url;
}

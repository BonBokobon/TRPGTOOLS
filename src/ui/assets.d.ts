// esbuild の file ローダーで読み込む音（ビルド後のファイルの URL になる）。
declare module "*.mp3" {
  const url: string;
  export default url;
}

// esbuild の dataurl ローダーで読み込む絵（ダイスのボタンなど）。
declare module "*.svg" {
  const url: string;
  export default url;
}

// 盤面が空のときの絵など（本番は file ローダーで URL、確認ページは dataurl）。
declare module "*.png" {
  const url: string;
  export default url;
}

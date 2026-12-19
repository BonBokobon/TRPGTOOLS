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

// キャラクター管理画面の絵（絞り込みで誰もいないときなど）。本番は file ローダーで URL。
declare module "*.webp" {
  const url: string;
  export default url;
}

# Googleで再入室する

## 利用方法

- 初代KPは、管理者が設定した確認済みGmailで「Googleでログイン」を選ぶ。初回に既存の初代KPに紐付く。管理者の復旧リンクも引き続き使える。
- PLは初回に本人用の招待で入室する。盤面の「Googleと連携」から自分のアカウントを選ぶ。以後は盤面・キャラクター管理画面・画像ライブラリの入室画面からGoogleでログインできる。
- 招待だけでも従来どおり参加できる。最初に連携した人がそのPLのGoogleログインを使えるので、未連携の招待は本人にだけ渡す。漏れた場合は連携前に無効化する。
- **招待の再発行・無効化・期限切れではGoogle連携は消えない。** 招待によるセッションとGoogleによるセッションは別々に扱う。入室、認証付きAPI、接続券の使用時に連携・所属・役割・部屋が有効か照合する。既存のWebSocketをGoogle側から遠隔切断する機能はない。
- 当面は一つのGoogleアカウントにつき一人、プレイヤー一人につき一つの連携とする。連携した部屋に入室する。画面で上書きや付け替えはできない。誤って連携した場合は管理者に相談する。退出後は再度Googleでログインする。

## 導入

1. [Googleの設定手順](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) に従い、ウェブアプリ用OAuthクライアントを作る。承認済みのJavaScript生成元にPagesの正確なオリジンを設定する。テスト公開時は利用予定者をテストユーザーに含める。クライアントシークレットは使用しない。
2. D1の退避と適用履歴の確認後、0021に続いて0022を適用する。既存のプレイヤー・部屋は作り直さない。本番への適用とデプロイは別承認。
3. Workerの GOOGLE_CLIENT_ID にクライアントID、GOOGLE_KP_EMAIL に初代KPのGmailを設定する。アドレスはWorkerのSecretとして本人が入力する。Git、Pages、チャットに残さない。APP_ORIGIN は上記の生成元に一致させる。未設定時はGoogle経由の入室・連携を受け付けない。
4. Worker更新後、Pagesを同じ GOOGLE_CLIENT_ID と TRPGTOOLS_API_URL（固定のHTTPS APIオリジン）でビルドする。どちらかがなければGoogleボタンは表示されない。招待や端末設定で変えられるAPIにはGoogleの認証情報を渡さない。
5. 本人が実際のGoogle選択画面でKP初回ログインと別タブでの再入室を確認する。テスト用PLで招待、連携、退出、3画面からの再入室を確認する。意図したプレイヤーかを確認し、個人情報やトークンを記録しない。切り戻しはPages、Workerの順に旧版に戻す。連携テーブルは保持する。

## API

- POST /api/google/login と POST /api/google/link は APP_ORIGIN からのJSONのみ。後者には有効なPL招待セッションのBearerが必要。GET /api/session の canLinkGoogle が true の場合だけ盤面に連携ボタンを出す。
- 最初に同じエンドポイントへ `{"challenge":true}` を送る。返された data.nonce をGoogle Identity Servicesの初期化に使い、ボタンのコールバックから `{credential}` をPOSTする。nonce は操作別かつ連携時はセッション別。期限は1時間で、検証後の使用は1回限り。
- [Googleの検証手順](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) に基づき、公開鍵、署名、発行元、クライアントID、有効期限、発行から5分以内であることを確認する。初代KPの初回紐付けに限り確認済みGmailを照合する。連携先の特定には Google の sub のハッシュを使用する。メールアドレス・GoogleのIDトークンはD1に保存しない。
- ログイン成功時は招待と同じ sessionToken と identity、連携時は linked が true。未連携は403 NOT_LINKED、割り当ての競合は409 LINK_CONFLICT。Googleセッションは30日間有効でタブ内にのみ保存する。

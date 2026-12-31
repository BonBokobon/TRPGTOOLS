// Production operator only. Never pass the link or token to a subprocess.
import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

if (process.argv.length !== 3 || process.argv[2] !== "--issue-production") {
  console.error("本番の初代KP用。承認後に --issue-production を指定してください。");
  process.exit(1);
}
process.umask(0o077);
const directory = mkdtempSync(join(homedir(), ".trpgtools-recovery-"));
const token = "kp1." + randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");
const sql = readFileSync(new URL("./kp-recovery.sql", import.meta.url), "utf8").replace("__HASH__", hash);
try {
  const output = execFileSync("wrangler", [
    "d1", "execute", "trpgtools", "--remote", "--json", "--command", sql,
  ], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: join(directory, "wrangler.log") },
    stdio: ["ignore","pipe","pipe"], encoding: "utf8",
  });
  const [result] = JSON.parse(output);
  const expires = result?.results?.[0]?.expires_at;
  if (!result?.success || result.results.length !== 1 || !Number.isSafeInteger(expires)) throw Error();
  const link = new URL("https://trpgtools-a5j.pages.dev/images/board.html");
  link.hash = new URLSearchParams({invite: token, api: "https://trpgtools-api.patapon2nd.workers.dev"}).toString();
  const file = join(directory, "open.html");
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<title>KPの入室</title><p>有効期限（日本時間） ${new Date(expires*1000).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})}</p>
<a href="${link.href.replaceAll("&","&amp;")}">盤面を開く</a> → 「入室」を押してください。入室後はこのファイルを削除してください。`,
    { flag: "wx", mode: 0o600 });
  console.log("本人専用のファイルを作成しました。", file);
} catch {
  console.error("発行結果を確認できません。再発行すると前の未使用リンクは無効になります。");
  process.exitCode = 1;
}

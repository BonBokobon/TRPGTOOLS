// チャットの成長チェック（夏目 2026-12-18）。チャットを遡り、成功した技能判定を発言者ごとに集める。DOM を使わない部分だけをここに置き、テストする。
// 数えるのは技能判定（CCB<= / CC<=）の成功（決定的成功も含む）だけ。1D100 などのふつうのダイスは数えない。
// 能力値・SAN などの判定は「対象外の技能」で外す（既定は夏目さんの画像の通り）。
import type { BoardCharacter, Log } from "../../shared/models";
import { readDiceLog } from "./dice";
import { ANONYMOUS_NAME } from "./state";
import { skillName } from "./values";

export const DEFAULT_GROWTH_EXCLUDED = "SAN, 正気度, アイデア, 幸運, 知識, クトゥルフ神話, STR, CON, POW, DEX, APP, SIZ, INT, EDU";

/** 比べるときの形: 全角英数を半角に、空白を除き、英字は大文字に。 */
const fold = (text: string) => text.normalize("NFKC").replace(/\s+/g, "").toUpperCase();

/**
 * 技能名をそろえる。「STR×5」「POW × 5」「STR*5」は STR、「SANチェック」は SAN、「正気度判定」「正気度ロール」は 正気度 として扱う。
 * かっこ（【】「」『』［］[]）は外す。
 */
export function normalizeSkill(label: string): string {
  let name = label.trim().replace(/^[【「『［\[]+|[】」』］\]]+$/g, "").trim();
  name = name.replace(/\s*[×xX*＊✕]\s*\d+$/u, "");
  name = name.replace(/チェック$/u, "").replace(/ロール$/u, "").replace(/判定(・出目のみ)?$/u, "");
  return name.trim();
}

/** 「対象外の技能」の入力（読点かカンマ区切り）を、比べる形の集合にする。 */
export function parseExcluded(text: string): Set<string> {
  return new Set(text.split(/[、,，\n]/).map((part) => fold(normalizeSkill(part))).filter(Boolean));
}

/** ダイスの入力の行から技能名を取り出す（「CCB<=65 目星」「CCB<=70 【目星】」）。名前が無ければ null。 */
export function skillLabel(command: string): string | null {
  const rest = command.trim().split(/\s+/).slice(1).join(" ");
  if (!rest) return null;
  const bracket = rest.match(/【([^】]+)】/);
  const name = normalizeSkill(bracket ? bracket[1]! : rest.split(/\s+/)[0]!);
  return name || null;
}

const isCheck = (command: string) => /^(CCB|CC)<=/i.test(command.trim().normalize("NFKC"));

export interface GrowthSkill { name: string; count: number }
export interface GrowthGroup {
  /** 発言者のまとまりの鍵（盤面のキャラなら id、無ければ表示名）。 */
  key: string;
  name: string;
  /** 盤面のキャラの発言なら、その id（匿名の発言では消えているので null）。 */
  boardCharacterId: string | null;
  skills: GrowthSkill[];
}

/** チャットのログから、発言者ごとに成功した技能を集める。並びは出てきた順。 */
export function collectGrowth(logs: Log[], excluded: Set<string>): GrowthGroup[] {
  const groups = new Map<string, GrowthGroup>();
  for (const log of logs) {
    if (log.type !== "dice") continue;
    const d = readDiceLog(log.content, log.payload);
    if (d.outcome !== "success" && d.outcome !== "critical") continue;
    if (!isCheck(d.command)) continue;
    const name = skillLabel(d.command);
    if (!name || excluded.has(fold(name))) continue;
    const speaker = log.isAnonymous ? ANONYMOUS_NAME : log.speakerDisplayName || "？";
    const key = log.isAnonymous ? "anonymous" : log.boardCharacterId ?? `name:${speaker}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, name: speaker, boardCharacterId: log.isAnonymous ? null : log.boardCharacterId, skills: [] };
      groups.set(key, group);
    }
    const found = group.skills.find((s) => fold(s.name) === fold(name));
    if (found) found.count += 1;
    else group.skills.push({ name, count: 1 });
  }
  return [...groups.values()];
}

/**
 * 集めた技能名を、そのキャラの技能に合わせる。「母国語（日本語）」「運転（自動車）」のような名前でも、かっこの前だけでも合う。
 * 合わない名前は unmatched に残す（キャラに無い技能・書き間違い）。
 */
export function matchGrowthSkills(c: BoardCharacter, names: string[]): { ids: string[]; unmatched: string[] } {
  const skills = c.snapshot.skills ?? [];
  const ids: string[] = [];
  const unmatched: string[] = [];
  for (const name of names) {
    const want = fold(name);
    const skill = skills.find((s) => fold(skillName(s, c.snapshot.nativeLanguageName)) === want)
      ?? skills.find((s) => fold(s.name) === want);
    if (skill) { if (!ids.includes(skill.id)) ids.push(skill.id); } else unmatched.push(name);
  }
  return { ids, unmatched };
}
